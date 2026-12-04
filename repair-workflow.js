/* ══════════════════════════════════════════════════════════════════════
   VesselTrack — Repair Request Workflow (shared state machine)

   Loaded by BOTH the office app (index.html) and the vessel portal
   (vesselrepair.html) so the two sides can never disagree about which
   status moves are legal or what gets written to the audit trail.

   This file has no DOM or Firebase dependencies, so it can be unit-tested
   in Node (see tests/repair-workflow.test.js).

   Firebase layout written by these helpers (fleet_repairs/{id}):
     status, statusChangedAt, statusChangedBy
     approvedAt | startedAt | holdAt | completedAt | closedAt | cancelledAt
     holdCategory, holdReason          (only while on hold)
     assignee { name, email, type, company }
     dueDate 'YYYY-MM-DD', partsRequired, archived
     history/{pushKey} { ts, uid, actor, type, from?, to?, reason?, changes? }
       ↑ append-only — enforced by database.rules.json
   ══════════════════════════════════════════════════════════════════════ */
(function (root) {
  'use strict';

  const STATUSES = ['pending', 'approved', 'in_progress', 'hold', 'completed', 'closed', 'cancelled'];

  const STATUS_META = {
    pending:     { label: 'Pending Review', short: 'Pending',     open: true,  icon: '⏳' },
    approved:    { label: 'Approved',       short: 'Approved',    open: true,  icon: '✅' },
    in_progress: { label: 'In Progress',    short: 'In Progress', open: true,  icon: '🔧' },
    hold:        { label: 'On Hold',        short: 'On Hold',     open: true,  icon: '⏸' },
    completed:   { label: 'Completed — Awaiting Verification', short: 'Completed', open: true, icon: '☑️' },
    closed:      { label: 'Closed (Verified)', short: 'Closed',   open: false, icon: '🔒' },
    cancelled:   { label: 'Cancelled',      short: 'Cancelled',   open: false, icon: '✖' }
  };

  const HOLD_CATEGORIES = {
    parts:  'Awaiting parts',
    ops:    'Operational schedule',
    vendor: 'Awaiting vendor / contractor',
    budget: 'Budget / approval',
    class:  'Class / flag / port-state',
    other:  'Other'
  };

  const ASSIGNEE_TYPES = {
    crew:           'Crew member',
    superintendent: 'Superintendent',
    contractor:     'Shore contractor / vendor'
  };

  // Allowed moves. reason:true → a comment is mandatory and is written to history.
  // primary:true → shown as a button; everything else goes in the "More…" menu.
  const TRANSITIONS = {
    pending: {
      approved:    { label: 'Approve', primary: true },
      hold:        { label: 'Put on Hold', reason: true },
      completed:   { label: 'Mark Completed' },
      cancelled:   { label: 'Cancel Request', reason: true }
    },
    approved: {
      in_progress: { label: 'Start Work', primary: true },
      completed:   { label: 'Mark Completed' },
      hold:        { label: 'Put on Hold', reason: true },
      pending:     { label: 'Revert to Pending', reason: true },
      cancelled:   { label: 'Cancel Request', reason: true }
    },
    in_progress: {
      completed:   { label: 'Mark Completed', primary: true },
      hold:        { label: 'Put on Hold', reason: true },
      approved:    { label: 'Revert to Approved', reason: true },
      pending:     { label: 'Revert to Pending', reason: true },
      cancelled:   { label: 'Cancel Request', reason: true }
    },
    hold: {
      in_progress: { label: 'Resume Work', primary: true },
      approved:    { label: 'Release Hold (Approved)' },
      completed:   { label: 'Mark Completed' },
      pending:     { label: 'Revert to Pending', reason: true },
      cancelled:   { label: 'Cancel Request', reason: true }
    },
    completed: {
      closed:      { label: 'Verify & Close', primary: true, ticket: true },
      in_progress: { label: 'Reopen for Rework', reason: true }
    },
    closed: {
      in_progress: { label: 'Reopen', reason: true }
    },
    cancelled: {
      pending:     { label: 'Reinstate', reason: true }
    }
  };

  // Timestamp field set when entering a status, and cleared when the item
  // later moves backwards out of it (the history keeps the original value).
  const ENTER_TS_FIELD = {
    approved: 'approvedAt', in_progress: 'startedAt', hold: 'holdAt',
    completed: 'completedAt', closed: 'closedAt', cancelled: 'cancelledAt'
  };
  const CLEAR_ON_EXIT = { completed: ['completedAt'], closed: ['closedAt'], cancelled: ['cancelledAt'] };

  // Fields an office user may change through "Edit / Reassign".
  const EDITABLE_FIELDS = ['item', 'department', 'description', 'priority', 'safetyRisk',
                           'dueDate', 'assignee', 'partsRequired'];

  // ── Status helpers ───────────────────────────────────────────────────
  function normalizeStatus(r) {
    const s = r && r.status;
    if (s === 'archived') return r.closedAt ? 'closed' : 'cancelled'; // legacy v1 value
    return STATUSES.indexOf(s) >= 0 ? s : 'pending';
  }
  function isOpen(status) { return !!(STATUS_META[status] && STATUS_META[status].open); }
  function label(status) { return (STATUS_META[status] && STATUS_META[status].label) || status; }
  function shortLabel(status) { return (STATUS_META[status] && STATUS_META[status].short) || status; }
  function getTransition(from, to) { return (TRANSITIONS[from] && TRANSITIONS[from][to]) || null; }
  function canTransition(from, to) { return !!getTransition(from, to); }
  function needsReason(from, to) { const t = getTransition(from, to); return !!(t && t.reason); }
  function allowedTargets(from) {
    const t = TRANSITIONS[from] || {};
    return Object.keys(t).map(to => Object.assign({ to: to }, t[to]));
  }

  // ── Fleet View task ↔ repair status mapping ──────────────────────────
  const TASK_FOR_REPAIR = {
    pending: 'notstarted', approved: 'notstarted', in_progress: 'inprogress',
    hold: 'onhold', completed: 'complete', closed: 'complete', cancelled: 'onhold'
  };
  function taskStatusForRepair(repairStatus) { return TASK_FOR_REPAIR[repairStatus] || null; }

  // Returns the repair status a task change implies, or null for "no change".
  function repairStatusForTask(taskStatus, currentRepairStatus) {
    switch (taskStatus) {
      case 'inprogress': return currentRepairStatus === 'in_progress' ? null : 'in_progress';
      case 'onhold':     return currentRepairStatus === 'hold' ? null : 'hold';
      case 'complete':
        return (currentRepairStatus === 'completed' || currentRepairStatus === 'closed') ? null : 'completed';
      case 'notstarted':
        return (currentRepairStatus === 'pending' || currentRepairStatus === 'approved') ? null : 'approved';
      default: return null; // 'atrisk' and unknown values don't move the repair
    }
  }

  // ── Misc helpers ─────────────────────────────────────────────────────
  function newTrackingId(nowMs) {
    const d = new Date(nowMs || Date.now());
    const yymm = String(d.getUTCFullYear()).slice(2) + String(d.getUTCMonth() + 1).padStart(2, '0');
    let rnd = '';
    for (let i = 0; i < 5; i++) rnd += '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'[Math.floor(Math.random() * 32)];
    return 'REP-' + yymm + '-' + rnd;
  }

  // statusUpdates used to be a JS array; v2 stores push-keyed children.
  // Returns [{key, ...entry}] sorted oldest → newest.
  function listUpdates(statusUpdates) {
    if (!statusUpdates) return [];
    return Object.keys(statusUpdates)
      .filter(k => statusUpdates[k])
      .map(k => Object.assign({ key: k }, statusUpdates[k]))
      .sort((a, b) => (a.ts || 0) - (b.ts || 0));
  }

  // ── Initial troubleshooting (filled in by the vessel when submitting) ──
  // fleet_repairs/{id}/troubleshooting = { status, workaround, checks:[keys],
  //   checksOther, findings, alarmCode, spares, spareParts }   — all optional
  const EQUIP_STATUS = {
    operational: { label: 'Operational',                    short: 'Operational', icon: '✅' },
    limited:     { label: 'Operational with limitations',   short: 'Limited',     icon: '⚠️' },
    down:        { label: 'Out of service',                 short: 'Out of service', icon: '⛔' }
  };
  const SPARES = { yes: 'Yes — on board', no: 'No', unknown: 'Not sure' };
  // Edit these lists to suit your fleet. Keys are stored; labels are shown.
  const TROUBLESHOOT_CHECKS = {
    Engine: {
      power: 'Power supply / breakers checked', levels: 'Fluid levels checked (oil, coolant, fuel)',
      leaks: 'Inspected for leaks', temps: 'Temperatures / pressures checked against normal',
      filters: 'Filters / strainers checked', alarms: 'Alarm panel / error codes checked',
      restart: 'Restart attempted', manual: 'Manual / troubleshooting guide consulted'
    },
    Electrical: {
      breakers: 'Breakers / fuses checked', voltage: 'Supply voltage measured',
      connections: 'Connections / terminals inspected', insulation: 'Insulation / earth fault test done',
      reset: 'Reset / restart attempted', drawings: 'Wiring diagram consulted'
    },
    Deck: {
      visual: 'Visual inspection done', hydraulics: 'Hydraulic oil level / pressure checked',
      lube: 'Lubrication checked', power: 'Power / controls checked',
      wear: 'Wear / corrosion assessed', manual: 'Manual consulted'
    },
    Safety: {
      visual: 'Visual inspection done', test: 'Function test carried out',
      service: 'Service / expiry dates checked', spare: 'Spare / replacement unit available checked',
      log: 'Recorded in safety log'
    },
    Navigation: {
      power: 'Power / breakers checked', connections: 'Antenna / cable connections checked',
      reboot: 'Unit rebooted', settings: 'Settings / configuration checked',
      alarms: 'Error messages noted', backup: 'Backup equipment confirmed working'
    },
    Accommodation: {
      power: 'Power / breakers checked', water: 'Water supply / drainage checked',
      visual: 'Visual inspection done', reset: 'Reset attempted'
    },
    Cargo: {
      visual: 'Visual inspection done', hydraulics: 'Hydraulics checked', power: 'Power / controls checked',
      sensors: 'Sensors / gauges checked', manual: 'Manual consulted'
    },
    Hull: {
      visual: 'Visual inspection done', measure: 'Extent measured / photographed',
      ingress: 'Checked for water ingress', coating: 'Coating / corrosion assessed'
    },
    _default: {
      visual: 'Visual inspection done', power: 'Power / supply checked',
      reset: 'Reset / restart attempted', manual: 'Manual consulted'
    }
  };
  function checksFor(department) { return TROUBLESHOOT_CHECKS[department] || TROUBLESHOOT_CHECKS._default; }
  function checkLabel(department, key) {
    return checksFor(department)[key] || TROUBLESHOOT_CHECKS._default[key] ||
      Object.keys(TROUBLESHOOT_CHECKS).map(d => TROUBLESHOOT_CHECKS[d][key]).find(Boolean) || key;
  }
  // Removes empty fields; returns null when nothing was filled in.
  function cleanTroubleshooting(t) {
    if (!t) return null;
    const out = {};
    ['status', 'workaround', 'checksOther', 'findings', 'alarmCode', 'spares', 'spareParts'].forEach(k => {
      const v = typeof t[k] === 'string' ? t[k].trim() : t[k];
      if (v) out[k] = v;
    });
    if (t.checks && t.checks.length) out.checks = t.checks.slice();
    if (out.spares !== 'yes') delete out.spareParts;
    return Object.keys(out).length ? out : null;
  }
  // Plain-text lines for reports / tickets.
  function troubleshootingLines(t, department) {
    if (!t) return [];
    const L = [];
    if (t.status) L.push('Equipment status: ' + (EQUIP_STATUS[t.status] ? EQUIP_STATUS[t.status].label : t.status));
    if (t.workaround) L.push('Backup / workaround: ' + t.workaround);
    const checks = (t.checks || []).map(k => checkLabel(department, k));
    if (t.checksOther) checks.push(t.checksOther);
    if (checks.length) L.push('Checks done: ' + checks.join('; '));
    if (t.alarmCode) L.push('Alarm / error code: ' + t.alarmCode);
    if (t.findings) L.push('Findings: ' + t.findings);
    if (t.spares) L.push('Spares on board: ' + (SPARES[t.spares] || t.spares) + (t.spareParts ? ' — ' + t.spareParts : ''));
    return L;
  }

  // Two-way messages between vessel and office: notes/{pushKey}
  //   { ts, from: 'office'|'vessel', author, uid?, text }   (append-only)
  const NOTE_MAX = 2000;
  function listNotes(notes) {
    if (!notes) return [];
    return Object.keys(notes)
      .filter(k => notes[k] && notes[k].text)
      .map(k => Object.assign({ key: k }, notes[k]))
      .sort((a, b) => (a.ts || 0) - (b.ts || 0));
  }
  function buildNote(from, author, uid, text, serverTs) {
    const n = { ts: serverTs, from: from, author: author || (from === 'office' ? 'Office' : 'Vessel'), text: String(text || '').trim().slice(0, NOTE_MAX) };
    if (uid) n.uid = uid;
    return n;
  }

  function listHistory(history) {
    if (!history) return [];
    return Object.keys(history)
      .map(k => Object.assign({ key: k }, history[k]))
      .sort((a, b) => (a.ts || 0) - (b.ts || 0));
  }

  function sameValue(a, b) {
    const norm = v => (v === undefined || v === '' ? null : v);
    a = norm(a); b = norm(b);
    if (a && typeof a === 'object' || b && typeof b === 'object') {
      return JSON.stringify(cleanObj(a)) === JSON.stringify(cleanObj(b));
    }
    return a === b;
  }
  function cleanObj(o) {
    if (!o || typeof o !== 'object') return o || null;
    const out = {};
    Object.keys(o).sort().forEach(k => { if (o[k] !== '' && o[k] != null) out[k] = o[k]; });
    return Object.keys(out).length ? out : null;
  }

  function historyEntry(actor, type, extra, serverTs) {
    return Object.assign({
      ts: serverTs,
      uid: (actor && actor.uid) || null,
      actor: (actor && actor.name) || 'Unknown',
      type: type
    }, extra || {});
  }

  /**
   * Build a status transition.
   * @param req      current repair record
   * @param to       target status
   * @param opts     { reason, holdCategory, extra:{field:value}, changes:{field:{from,to}}, source }
   * @param actor    { uid, name }
   * @param serverTs value to store for server timestamps (Firebase ServerValue.TIMESTAMP)
   * @param histKey  push key for the history entry
   * @returns { ok, error?, updates, patch }  — updates are paths relative to fleet_repairs/{id}
   */
  function buildTransition(req, to, opts, actor, serverTs, histKey, nowMs) {
    opts = opts || {};
    const from = normalizeStatus(req);
    const rule = getTransition(from, to);
    if (!rule) return { ok: false, error: 'Cannot move from ' + label(from) + ' to ' + label(to) + '.' };
    const reason = (opts.reason || '').trim();
    if (rule.reason && !reason) return { ok: false, error: 'A reason is required to move to ' + label(to) + '.' };
    if (to === 'hold' && opts.holdCategory && !HOLD_CATEGORIES[opts.holdCategory]) {
      return { ok: false, error: 'Unknown hold category.' };
    }
    const now = nowMs || Date.now();
    const updates = {};
    updates.status = to;
    updates.statusChangedAt = serverTs;
    updates.statusChangedBy = (actor && actor.name) || 'Unknown';
    if (ENTER_TS_FIELD[to]) updates[ENTER_TS_FIELD[to]] = serverTs;
    (CLEAR_ON_EXIT[from] || []).forEach(f => { if (f !== ENTER_TS_FIELD[to]) updates[f] = null; });
    if (to === 'hold') {
      updates.holdCategory = opts.holdCategory || 'other';
      updates.holdReason = reason || null;
    } else if (from === 'hold') {
      updates.holdCategory = null;
      updates.holdReason = null;
    }
    if (to === 'cancelled') updates.cancelReason = reason;
    if (from === 'cancelled') updates.cancelReason = null;
    Object.keys(opts.extra || {}).forEach(k => { updates[k] = opts.extra[k]; });

    const entry = { from: from, to: to };
    if (reason) entry.reason = reason;
    if (to === 'hold') entry.holdCategory = updates.holdCategory;
    if (opts.source) entry.source = opts.source;
    if (opts.changes && Object.keys(opts.changes).length) entry.changes = opts.changes;
    updates['history/' + histKey] = historyEntry(actor, 'status', entry, serverTs);

    // Local optimistic copy: replace server timestamps with "now".
    const patch = {};
    Object.keys(updates).forEach(k => {
      if (k.indexOf('history/') === 0) return;
      patch[k] = updates[k] === serverTs ? now : updates[k];
    });
    const localEntry = Object.assign({}, updates['history/' + histKey], { ts: now });
    return { ok: true, updates: updates, patch: patch, histKey: histKey, historyEntry: localEntry };
  }

  /**
   * Build an edit / reassignment. Only changed fields are written, and every
   * change is recorded as { from, to } in one history entry.
   */
  function buildEdit(req, changesIn, opts, actor, serverTs, histKey, nowMs) {
    opts = opts || {};
    const updates = {};
    const changes = {};
    Object.keys(changesIn || {}).forEach(field => {
      if (EDITABLE_FIELDS.indexOf(field) < 0 && !opts.allowAnyField) return;
      let next = changesIn[field];
      if (field === 'assignee') next = cleanObj(next);
      if (typeof next === 'string') next = next.trim();
      if (next === '') next = null;
      if (sameValue(req[field], next)) return;
      updates[field] = next === undefined ? null : next;
      changes[field] = { from: req[field] == null ? null : req[field], to: updates[field] };
    });
    if (!Object.keys(changes).length) return { ok: true, empty: true, updates: {}, patch: {} };
    const entry = { changes: changes };
    const reason = (opts.reason || '').trim();
    if (reason) entry.reason = reason;
    if (opts.source) entry.source = opts.source;
    updates['history/' + histKey] = historyEntry(actor, opts.type || 'edit', entry, serverTs);
    const patch = {};
    Object.keys(updates).forEach(k => { if (k.indexOf('history/') !== 0) patch[k] = updates[k]; });
    const localEntry = Object.assign({}, updates['history/' + histKey], { ts: nowMs || Date.now() });
    return { ok: true, updates: updates, patch: patch, changes: changes, histKey: histKey, historyEntry: localEntry };
  }

  // Human-readable one-liner for an audit-trail entry.
  const FIELD_LABELS = {
    item: 'Item', department: 'Department', description: 'Description', priority: 'Priority',
    safetyRisk: 'Safety risk', dueDate: 'Due date', assignee: 'Assigned to',
    partsRequired: 'Parts required', convertedTaskId: 'Fleet View task', archived: 'Archived'
  };
  function fmtVal(field, v) {
    if (v == null || v === '') return '—';
    if (field === 'assignee' && typeof v === 'object') {
      return [v.name, v.company ? '(' + v.company + ')' : '', v.type ? '· ' + (ASSIGNEE_TYPES[v.type] || v.type) : '']
        .filter(Boolean).join(' ');
    }
    if (field === 'safetyRisk') return v ? 'Yes' : 'No';
    if (field === 'description' || field === 'partsRequired') {
      const s = String(v); return s.length > 60 ? '"' + s.slice(0, 57) + '…"' : '"' + s + '"';
    }
    return String(v);
  }
  function describeHistory(h) {
    const parts = [];
    switch (h.type) {
      case 'create': parts.push('Request submitted' + (h.officer ? ' by ' + h.officer : '')); break;
      case 'status': {
        let s = 'Status: ' + shortLabel(h.from) + ' → ' + shortLabel(h.to);
        if (h.holdCategory) s += ' (' + (HOLD_CATEGORIES[h.holdCategory] || h.holdCategory) + ')';
        if (h.source === 'task') s += ' [via Fleet View task]';
        if (h.source === 'vessel') s += ' [from vessel]';
        parts.push(s);
        break;
      }
      case 'edit': case 'assign': case 'link': case 'unlink': case 'migrate': {
        const title = { edit: 'Edited', assign: 'Reassigned', link: 'Linked', unlink: 'Unlinked', migrate: 'Migrated' }[h.type];
        const ch = h.changes ? Object.keys(h.changes).filter(f => f !== 'convertedVesselId').map(f =>
          (FIELD_LABELS[f] || f) + ': ' + fmtVal(f, h.changes[f].from) + ' → ' + fmtVal(f, h.changes[f].to)) : [];
        parts.push(title + (ch.length ? ' — ' + ch.join('; ') : ''));
        if (h.note) parts.push(h.note);
        break;
      }
      case 'progress': parts.push('Progress note added: "' + (h.text || '') + '"'); break;
      case 'photos_removed': parts.push('Full-size copies of ' + (h.count || '') + ' photo(s) removed (thumbnails kept)'); break;
      case 'progress_retract': parts.push('Progress note retracted: "' + (h.text || '') + '"'); break;
      default: parts.push(h.type || 'Change');
    }
    if (h.reason) parts.push('Reason: ' + h.reason);
    return parts.join(' — ');
  }

  const api = {
    STATUSES, STATUS_META, HOLD_CATEGORIES, ASSIGNEE_TYPES, TRANSITIONS, EDITABLE_FIELDS, FIELD_LABELS,
    normalizeStatus, isOpen, label, shortLabel, getTransition, canTransition, needsReason, allowedTargets,
    taskStatusForRepair, repairStatusForTask, newTrackingId, listUpdates, listHistory, listNotes, buildNote, NOTE_MAX,
    EQUIP_STATUS, SPARES, TROUBLESHOOT_CHECKS, checksFor, checkLabel, cleanTroubleshooting, troubleshootingLines, sameValue, cleanObj,
    historyEntry, buildTransition, buildEdit, describeHistory, fmtVal
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.RepairWorkflow = api;
})(typeof window !== 'undefined' ? window : globalThis);
