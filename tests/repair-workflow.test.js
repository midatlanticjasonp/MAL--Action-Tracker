// Run: node --test tests/repair-workflow.test.js
const test = require('node:test');
const assert = require('node:assert');
const RW = require('../repair-workflow.js');
const SV = { '.sv': 'timestamp' };
const actor = { uid: 'u1', name: 'Jason P' };

test('approved items can go back to pending / on hold / in progress', () => {
  ['pending', 'hold', 'in_progress', 'cancelled', 'completed'].forEach(to =>
    assert.ok(RW.canTransition('approved', to), 'approved → ' + to));
});

test('every non-forward move from an approved item needs a reason', () => {
  assert.ok(RW.needsReason('approved', 'pending'));
  assert.ok(RW.needsReason('approved', 'hold'));
  assert.ok(RW.needsReason('approved', 'cancelled'));
  assert.ok(!RW.needsReason('approved', 'in_progress'));
  assert.ok(RW.needsReason('closed', 'in_progress'));
  assert.ok(RW.needsReason('cancelled', 'pending'));
});

test('closed is only reachable from completed (two-step verify)', () => {
  RW.STATUSES.forEach(from => assert.strictEqual(RW.canTransition(from, 'closed'), from === 'completed', from));
});

test('every status has a way out except none (no dead ends)', () => {
  RW.STATUSES.forEach(s => assert.ok(RW.allowedTargets(s).length > 0, s));
});

test('buildTransition refuses missing reason and illegal moves', () => {
  const r = { status: 'approved' };
  assert.strictEqual(RW.buildTransition(r, 'pending', {}, actor, SV, 'k').ok, false);
  assert.strictEqual(RW.buildTransition(r, 'closed', { reason: 'x' }, actor, SV, 'k').ok, false);
});

test('hold writes category + reason + audit entry atomically', () => {
  const b = RW.buildTransition({ status: 'approved' }, 'hold', { reason: 'Pump on backorder', holdCategory: 'parts' }, actor, SV, 'h1', 1000);
  assert.ok(b.ok);
  assert.strictEqual(b.updates.status, 'hold');
  assert.strictEqual(b.updates.holdCategory, 'parts');
  assert.strictEqual(b.updates.holdReason, 'Pump on backorder');
  assert.strictEqual(b.updates.holdAt, SV);
  const h = b.updates['history/h1'];
  assert.deepStrictEqual([h.from, h.to, h.reason, h.uid, h.actor, h.type], ['approved', 'hold', 'Pump on backorder', 'u1', 'Jason P', 'status']);
  assert.strictEqual(b.patch.holdAt, 1000); // local copy uses real time
});

test('leaving hold clears hold fields; reopening closed clears closedAt', () => {
  const b = RW.buildTransition({ status: 'hold', holdCategory: 'parts' }, 'in_progress', {}, actor, SV, 'k');
  assert.strictEqual(b.updates.holdCategory, null);
  assert.strictEqual(b.updates.holdReason, null);
  const c = RW.buildTransition({ status: 'closed', closedAt: 5 }, 'in_progress', { reason: 'Leak returned' }, actor, SV, 'k');
  assert.strictEqual(c.updates.closedAt, null);
  assert.strictEqual(c.updates.startedAt, SV);
});

test('legacy "archived" status normalises', () => {
  assert.strictEqual(RW.normalizeStatus({ status: 'archived', closedAt: 1 }), 'closed');
  assert.strictEqual(RW.normalizeStatus({ status: 'archived' }), 'cancelled');
});

test('buildEdit only writes changed fields and logs from → to', () => {
  const req = { priority: 'medium', item: 'Pump', assignee: { name: 'A', type: 'crew' } };
  const b = RW.buildEdit(req, { priority: 'high', item: 'Pump', assignee: { name: 'B', type: 'contractor', company: 'Acme' } },
    { reason: 'C/E on leave' }, actor, SV, 'e1');
  assert.deepStrictEqual(Object.keys(b.changes).sort(), ['assignee', 'priority']);
  assert.strictEqual(b.updates['history/e1'].reason, 'C/E on leave');
  assert.ok(RW.buildEdit(req, { priority: 'medium' }, {}, actor, SV, 'e2').empty);
  assert.ok(RW.buildEdit(req, { status: 'closed' }, {}, actor, SV, 'e3').empty, 'status cannot be edited directly');
});

test('task ↔ repair status mapping', () => {
  assert.strictEqual(RW.repairStatusForTask('onhold', 'approved'), 'hold');
  assert.strictEqual(RW.repairStatusForTask('inprogress', 'hold'), 'in_progress');
  assert.strictEqual(RW.repairStatusForTask('complete', 'in_progress'), 'completed');
  assert.strictEqual(RW.repairStatusForTask('complete', 'closed'), null);
  assert.strictEqual(RW.repairStatusForTask('notstarted', 'in_progress'), 'approved');
  assert.strictEqual(RW.repairStatusForTask('atrisk', 'in_progress'), null);
  assert.strictEqual(RW.taskStatusForRepair('hold'), 'onhold');
});

test('tracking IDs are well-formed and effectively unique', () => {
  const ids = new Set();
  for (let i = 0; i < 20000; i++) ids.add(RW.newTrackingId(Date.UTC(2026, 10, 30)));
  assert.ok([...ids][0].startsWith('REP-2611-'));
  assert.ok(ids.size > 19990);
});

test('listUpdates handles legacy arrays and push-keyed objects', () => {
  assert.strictEqual(RW.listUpdates([{ ts: 2, text: 'b' }, { ts: 1, text: 'a' }])[0].text, 'a');
  assert.strictEqual(RW.listUpdates({ x: { ts: 1, text: 'a' } })[0].key, 'x');
});

test('describeHistory is readable', () => {
  const s = RW.describeHistory({ type: 'status', from: 'approved', to: 'hold', holdCategory: 'parts', reason: 'Backorder' });
  assert.match(s, /Approved → On Hold \(Awaiting parts\).*Reason: Backorder/);
});

test('troubleshooting: empty form stores nothing; spare parts only kept when spares = yes', () => {
  assert.strictEqual(RW.cleanTroubleshooting({ status: '', checks: [], findings: '  ' }), null);
  const t = RW.cleanTroubleshooting({ status: 'down', checks: ['power'], spares: 'no', spareParts: 'x', findings: ' trips ' });
  assert.deepStrictEqual(t, { status: 'down', checks: ['power'], spares: 'no', findings: 'trips' });
});

test('troubleshooting: department checklists and readable lines', () => {
  assert.ok(RW.checksFor('Engine').restart);
  assert.ok(RW.checksFor('Unknown dept').visual, 'falls back to a general list');
  const lines = RW.troubleshootingLines({ status: 'limited', workaround: 'No.2 pump', checks: ['breakers'], alarmCode: 'E-104', spares: 'yes', spareParts: 'Seal kit' }, 'Electrical');
  assert.deepStrictEqual(lines, ['Equipment status: Operational with limitations', 'Backup / workaround: No.2 pump',
    'Checks done: Breakers / fuses checked', 'Alarm / error code: E-104', 'Spares on board: Yes — on board — Seal kit']);
});
