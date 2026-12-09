// ══════════════════════════════════════════════════════
//  SAFE STORAGE (iOS Private Browsing guard)
// ══════════════════════════════════════════════════════
const _store = (()=>{
  const mem = {};
  let ls = null;
  try { localStorage.setItem('_t','1'); localStorage.removeItem('_t'); ls = localStorage; } catch(e) {}
  return {
    get(k)    { try { return ls ? ls.getItem(k) : (mem[k]??null); } catch(e) { return mem[k]??null; } },
    set(k,v)  { try { if(ls) ls.setItem(k,v); else mem[k]=v; } catch(e) { mem[k]=v; } },
    remove(k) { try { if(ls) ls.removeItem(k); else delete mem[k]; } catch(e) { delete mem[k]; } }
  };
})();

// ══════════════════════════════════════════════════════
//  CLIENT ID
// ══════════════════════════════════════════════════════
const clientId = (_store.get('vt_cid') || (()=>{
  const id = Date.now().toString(36)+Math.random().toString(36).slice(2,6);
  _store.set('vt_cid', id); return id;
})());

// ══════════════════════════════════════════════════════
//  STATE
// ══════════════════════════════════════════════════════
let state = { vessels: [], activeVesselId: null };
let currentView = 'dashboard';

function loadState() {
  try { const s = _store.get('vesseltrack_v2'); if (s) state = JSON.parse(s); } catch(e) {}
}
function saveState() {
  state._cid = clientId; state._ts = Date.now();
  
  // 1. Save everything to local storage
  _store.set('vesseltrack_v2', JSON.stringify(state));
  
  // 2. Sync to Firebase, but strip out the local UI state first
  if (syncRef && syncConfig.enabled && currentUser) {
    const syncPayload = Object.assign({}, state);
    delete syncPayload.activeVesselId; // Prevent hijacking other users' screens
    // Repair requests live ONLY in fleet_repairs/ (single source of truth).
    // The copy in state.repairRequests is a local read-cache for offline use.
    delete syncPayload.repairRequests;
    syncRef.set(syncPayload).catch(e=>console.warn(e));
  }
}
// Persist to this device only (no Firebase write, no _ts bump). Used when
// refreshing the local repair cache from fleet_repairs/ so we don't
// overwrite colleagues' Fleet View changes with an older copy.
function saveLocal() {
  try { _store.set('vesseltrack_v2', JSON.stringify(state)); } catch(e) {}
}
// Signed-in office user ({uid,email,name,role}) — set by VTAuth on sign-in.
let currentUser = null;
function currentActor() {
  return currentUser ? { uid: currentUser.uid, name: currentUser.name } : { uid: null, name: 'Unknown' };
}
function uid() { return Date.now().toString(36)+Math.random().toString(36).slice(2,7); }
function getActiveVessel() { return state.vessels.find(v=>v.id===state.activeVesselId); }

// ══════════════════════════════════════════════════════
//  VIEW SWITCHING
// ══════════════════════════════════════════════════════
function switchView(view) {
  currentView = view;
  document.getElementById('navDash').className    = 'view-tab' + (view==='dashboard'    ? ' active' : '');
  document.getElementById('navFleet').className   = 'view-tab' + (view==='fleet'        ? ' active' : '');
  document.getElementById('navCerts').className   = 'view-tab' + (view==='certificates' ? ' active' : '');
  document.getElementById('navAudit').className   = 'view-tab' + (view==='audit'        ? ' active' : '');
  document.getElementById('navRepairs').className = 'view-tab' + (view==='repairs'      ? ' active' : '');
  const navCompleted = document.getElementById('navCompleted');
  if (navCompleted) navCompleted.className = 'view-tab' + (view==='completed' ? ' active' : '');
  document.getElementById('dashboardView').style.display = view==='dashboard'    ? 'block' : 'none';
  document.getElementById('vesselTabs').style.display    = 'none';
  document.getElementById('mainContent').style.display   = view==='fleet'        ? 'flex'  : 'none';
  document.getElementById('certView').style.display      = view==='certificates' ? 'flex'  : 'none';
  document.getElementById('auditView').style.display     = view==='audit'        ? 'flex'  : 'none';
  document.getElementById('repairView').style.display    = view==='repairs'      ? 'flex'  : 'none';
  const completedViewEl = document.getElementById('completedView');
  if (completedViewEl) completedViewEl.style.display = view==='completed' ? 'flex' : 'none';
  if (view==='dashboard')    renderDashboard();
  else if (view==='fleet')   { renderSidebar(); renderContent(); }
  else if (view==='certificates') renderCertView();
  else if (view==='audit')   renderAuditView();
  else if (view==='repairs') renderRepairView();
  else if (view==='completed') renderCompletedView();
}

// ══════════════════════════════════════════════════════
//  PARENT PROGRESS AUTO-CALC
// ══════════════════════════════════════════════════════
function updateParentFromSubtasks(parentId) {
  if (!parentId) return;
  const vessel = getActiveVessel(); if (!vessel) return;
  const parent = vessel.tasks.find(t=>t.id===parentId); if (!parent) return;
  const subs = vessel.tasks.filter(t=>t.parentId===parentId);
  if (!subs.length) return;
  const avgPct = Math.round(subs.reduce((s,t)=>s+(+t.pct||0),0)/subs.length);
  parent.pct = avgPct;
  const allDone = subs.every(t=>t.status==='complete');
  const anyInProgress = subs.some(t=>t.status==='inprogress'||t.pct>0);
  const anyAtRisk = subs.some(t=>t.status==='atrisk');
  if (allDone && avgPct===100) parent.status='complete';
  else if (anyAtRisk) parent.status='atrisk';
  else if (anyInProgress && parent.status==='notstarted') parent.status='inprogress';
  else if (avgPct===0 && parent.status==='complete') parent.status='notstarted';
}

// ══════════════════════════════════════════════════════
//  FIREBASE
// ══════════════════════════════════════════════════════
const DEFAULT_FIREBASE_CONFIG = {
  apiKey:"AIzaSyCpnVNMocz54tuDTM2pqaYBFZPsQE4OLA8",
  authDomain:"database-e6851.firebaseapp.com",
  databaseURL:"https://database-e6851-default-rtdb.firebaseio.com",
  projectId:"database-e6851",
  storageBucket:"database-e6851.firebasestorage.app",
  messagingSenderId:"738312398642",
  appId:"1:738312398642:web:546219e72be4787594192b",
  measurementId:"G-9DEKZMQEHD"
};
const DEFAULT_ROOM_ID = "MAL-Fleet-Tracker";

let db=null, syncRef=null, repairsRef=null, fbApp=null;
let syncConfig = { enabled:false, roomId:'', firebaseConfigStr:'' };

function loadSyncConfig() {
  try {
    const s = _store.get('vt_sync');
    if (s) syncConfig = JSON.parse(s);
    if (syncConfig.enabled && syncConfig.roomId && syncConfig.firebaseConfigStr)
      _initFirebase(syncConfig.firebaseConfigStr, syncConfig.roomId, false);
    else
      _initFirebase(JSON.stringify(DEFAULT_FIREBASE_CONFIG), DEFAULT_ROOM_ID, false);
  } catch(e) {
    _initFirebase(JSON.stringify(DEFAULT_FIREBASE_CONFIG), DEFAULT_ROOM_ID, false);
  }
}
function saveSyncConfig() { _store.set('vt_sync', JSON.stringify(syncConfig)); }

function openSyncModal() {
  document.getElementById('syncRoomId').value    = syncConfig.roomId || DEFAULT_ROOM_ID;
  document.getElementById('syncConfigJson').value= syncConfig.firebaseConfigStr || JSON.stringify(DEFAULT_FIREBASE_CONFIG, null, 2);
  document.getElementById('syncDisconnectBtn').style.display = syncConfig.enabled ? 'inline-flex' : 'none';
  document.getElementById('syncStatusMsg').textContent = syncConfig.enabled
    ? '✅ Connected — Room: '+syncConfig.roomId : '⚡ Default config pre-loaded.';
  openModal('syncModal');
}

function connectSync() {
  const roomId = document.getElementById('syncRoomId').value.trim().replace(/[^a-zA-Z0-9_-]/g,'-');
  const cfgStr = document.getElementById('syncConfigJson').value.trim();
  if (!roomId || !cfgStr) return;
  _initFirebase(cfgStr, roomId, true);
}

function _initFirebase(cfgStr, roomId, showToastMsg) {
  try {
    let cfg; try { cfg=JSON.parse(cfgStr); } catch(e) {
      let c=cfgStr.trim().replace(/^const\s+\w+\s*=\s*/,'').replace(/;$/,'').replace(/'/g,'"');
      c=c.replace(/([{,]\s*)([a-zA-Z0-9]+)\s*:/g,'$1"$2":'); cfg=JSON.parse(c);
    }
    if (!cfg.databaseURL) { alert('Firebase config must include databaseURL'); return; }
    // The Firebase app instance is created once per page load under a FIXED
    // name ('vt_main') so the sign-in session persists across reloads.
    // Switching project/room therefore saves the new config and reloads.
    if (fbApp) {
      syncConfig = { enabled:true, roomId, firebaseConfigStr:cfgStr };
      saveSyncConfig();
      location.reload();
      return;
    }
    fbApp = firebase.initializeApp(cfg,'vt_main');
    db=firebase.database(fbApp); syncRef=db.ref('vesseltrack/'+roomId);
    RepairPhotos.init(db, id => (getRepair(id) || {}).photos);
    syncConfig = { enabled:true, roomId, firebaseConfigStr:cfgStr };
    saveSyncConfig();
    // Nothing is read from or written to Firebase until the user signs in.
    VTAuth.mount({
      app: fbApp, db, role: 'office', appName: 'VesselTrack — Fleet Project Management',
      onReady: profile => {
        currentUser = profile;
        renderUserChip();
        _startOfficeSync();
        if (showToastMsg) { closeModal('syncModal'); showToast('🟢 Live sync connected — Room: '+roomId); }
      },
      onSignedOut: () => { _stopOfficeSync(); currentUser = null; renderUserChip(); }
    });
  } catch(err) { alert('Connection failed: '+err.message); }
}

function _onBlobSnapshot(snap) {
  const d=snap.val();
  if (d && d._ts>(state._ts||0)) {
    // 1. Capture the user's current local tab selection + repair cache
    const localActiveId = state.activeVesselId;
    const localRepairs  = state.repairRequests;
    // 2. Accept the incoming data (repairs come from fleet_repairs/, never the blob)
    state = d;
    state.repairRequests = localRepairs || [];
    // 3. Re-apply the local tab selection
    state.activeVesselId = localActiveId;
    // Fallback: If no tab is active, select the first one
    if (!state.activeVesselId && state.vessels && state.vessels.length > 0) {
      state.activeVesselId = state.vessels[0].id;
    }
    saveLocal();
    renderCurrentView();
  }
}

function _startOfficeSync() {
  if (!syncRef) return;
  syncRef.off('value', _onBlobSnapshot);
  syncRef.on('value', _onBlobSnapshot, err => console.warn('Fleet sync listener failed:', err));
  initRepairsListener();
  setSyncUI(true);
}

function _stopOfficeSync() {
  if (syncRef) { try { syncRef.off('value', _onBlobSnapshot); } catch(e){} }
  if (repairsRef) { try { repairsRef.off(); } catch(e){} }
  setSyncUI(false);
}

function signOutUser() {
  if (!confirm('Sign out of VesselTrack on this device?')) return;
  _stopOfficeSync();
  // Remove this device's cached copy so the next person can't read it.
  _store.remove('vesseltrack_v2');
  VTAuth.signOut().then(() => location.reload());
}

function renderUserChip() {
  const chip = document.getElementById('userChip');
  if (!chip) return;
  if (!currentUser) { chip.style.display = 'none'; return; }
  chip.style.display = 'inline-flex';
  const nm = document.getElementById('userChipName');
  if (nm) nm.textContent = currentUser.name;
  chip.title = 'Signed in as ' + currentUser.name + (currentUser.email ? ' <' + currentUser.email + '>' : '') + ' — click to sign out';
}

function disconnectSync() {
  _stopOfficeSync();
  syncRef = null; repairsRef = null;
  db=null; syncConfig={enabled:false,roomId:'',firebaseConfigStr:''};
  saveSyncConfig(); setSyncUI(false); closeModal('syncModal');
  showToast('Sync disconnected — reload to reconnect');
}

function setSyncUI(connected) {
  const dot=document.getElementById('syncDot'), lbl=document.getElementById('syncLabel');
  const btn=document.getElementById('syncDisconnectBtn');
  if (dot) dot.className='sync-dot'+(connected?' live':'');
  if (lbl) lbl.textContent=connected?'Live':'Local';
  if (btn) btn.style.display=connected?'inline-flex':'none';
  const msg=document.getElementById('syncStatusMsg');
  if (msg&&connected) msg.textContent='✅ Connected. Room: '+syncConfig.roomId;
}

// ══════════════════════════════════════════════════════
//  EMAIL ALERTS (EmailJS)
// ══════════════════════════════════════════════════════
let emailConfig = { enabled:false, serviceId:'', templateId:'', publicKey:'', fromName:'VesselTrack', alertAssign:true, alertStatus:true, alertOverdue:true };
let emailLog = {};

function loadEmailConfig() {
  try {
    const s=_store.get('vt_email'); if(s) emailConfig=JSON.parse(s);
    const l=_store.get('vt_emaillog'); if(l) emailLog=JSON.parse(l);
    setEmailUI();
    if (emailConfig.enabled) {
      emailjs.init({ publicKey: emailConfig.publicKey });
      checkOverdueAlerts();
    }
  } catch(e) {}
}

function saveEmailConfigStore() { _store.set('vt_email', JSON.stringify(emailConfig)); }
function logEmail(key) { emailLog[key]=Date.now(); _store.set('vt_emaillog',JSON.stringify(emailLog)); }
function emailAlreadySent(key) { const ts=emailLog[key]; return ts && (Date.now()-ts)<23*60*60*1000; }

function openEmailModal() {
  document.getElementById('ejServiceId').value  = emailConfig.serviceId  || '';
  document.getElementById('ejTemplateId').value = emailConfig.templateId || '';
  document.getElementById('ejPublicKey').value  = emailConfig.publicKey  || '';
  document.getElementById('ejFromName').value   = emailConfig.fromName   || 'VesselTrack';
  document.getElementById('ejAlertAssign').checked  = emailConfig.alertAssign  !== false;
  document.getElementById('ejAlertStatus').checked  = emailConfig.alertStatus  !== false;
  document.getElementById('ejAlertOverdue').checked = emailConfig.alertOverdue !== false;
  document.getElementById('emailTestMsg').textContent = emailConfig.enabled ? '✅ Email alerts are active' : '';
  document.getElementById('emailDisableBtn').style.display = emailConfig.enabled ? 'inline-flex' : 'none';
  openModal('emailModal');
}

function saveEmailConfig() {
  const svc  = document.getElementById('ejServiceId').value.trim();
  const tmpl = document.getElementById('ejTemplateId').value.trim();
  const key  = document.getElementById('ejPublicKey').value.trim();
  if (!svc||!tmpl||!key) { alert('Please fill in Service ID, Template ID, and Public Key'); return; }
  emailConfig = {
    enabled: true, serviceId:svc, templateId:tmpl, publicKey:key,
    fromName: document.getElementById('ejFromName').value.trim() || 'VesselTrack',
    alertAssign:  document.getElementById('ejAlertAssign').checked,
    alertStatus:  document.getElementById('ejAlertStatus').checked,
    alertOverdue: document.getElementById('ejAlertOverdue').checked
  };
  emailjs.init({ publicKey: key });
  saveEmailConfigStore(); setEmailUI(); closeModal('emailModal');
  showToast('📧 Email alerts enabled ✓');
  checkOverdueAlerts();
}

function disableEmail() {
  emailConfig.enabled = false; saveEmailConfigStore(); setEmailUI();
  closeModal('emailModal'); showToast('Email alerts disabled');
}

function setEmailUI() {
  const dot=document.getElementById('emailDot'), lbl=document.getElementById('emailLabel');
  if (dot) dot.className='email-dot'+(emailConfig.enabled?' active':'');
  if (lbl) lbl.textContent=emailConfig.enabled?'Alerts On':'Alerts Off';
}

async function testEmail() {
  if (!emailConfig.serviceId) { alert('Please fill in and save your EmailJS credentials first'); return; }
  const msg = document.getElementById('emailTestMsg');
  msg.textContent = 'Sending test…';
  try {
    await emailjs.send(emailConfig.serviceId, emailConfig.templateId, {
      to_name:     'VesselTrack User',
      to_email:    'test@example.com',
      from_name:   emailConfig.fromName,
      vessel_name: 'MV Test Vessel',
      task_name:   'Test Task',
      status:      'In Progress',
      priority:    'Medium',
      due_date:    new Date().toLocaleDateString(),
      alert_type:  'Test Alert',
      message:     'This is a test alert from VesselTrack. If you see this, email alerts are working!'
    }, emailConfig.publicKey);
    msg.textContent = '✅ Test email sent! Check your inbox.';
    msg.style.color = 'var(--green)';
  } catch(e) {
    msg.textContent = '❌ Failed: '+e.text;
    msg.style.color = 'var(--red)';
  }
}

async function sendTaskEmail(alertType, task, vessel) {
  if (!emailConfig.enabled || !task.assigneeEmail) return;
  const statusMap = { notstarted:'Not Started', inprogress:'In Progress', complete:'Complete', onhold:'On Hold', atrisk:'At Risk' };
  try {
    await emailjs.send(emailConfig.serviceId, emailConfig.templateId, {
      to_name:     task.assignee || 'Team Member',
      to_email:    task.assigneeEmail,
      from_name:   emailConfig.fromName,
      vessel_name: vessel ? vessel.name : 'Fleet',
      task_name:   task.name,
      status:      statusMap[task.status] || task.status,
      priority:    (task.priority||'').charAt(0).toUpperCase()+(task.priority||'').slice(1),
      due_date:    task.endDate || 'Not set',
      alert_type:  alertType,
      message:     task.notes || ''
    }, emailConfig.publicKey);
    showToast('📧 Alert sent to '+task.assigneeEmail);
  } catch(e) {
    console.warn('Email send failed:', e);
  }
}

function checkOverdueAlerts() {
  if (!emailConfig.enabled || !emailConfig.alertOverdue) return;
  const today = new Date().toDateString();
  state.vessels.forEach(vessel => {
    (vessel.tasks||[]).forEach(task => {
      if (!task.assigneeEmail || !isOverdue(task)) return;
      const key = `overdue:${task.id}:${today}`;
      if (!emailAlreadySent(key)) {
        logEmail(key);
        sendTaskEmail('Overdue Alert', task, vessel);
      }
    });
  });
}

// ══════════════════════════════════════════════════════
//  DASHBOARD
// ══════════════════════════════════════════════════════
function renderDashboard() {
  const dv = document.getElementById('dashboardView');
  if (!dv) return;

  const vessels   = state.vessels;
  const allTasks  = vessels.flatMap(v=>(v.tasks||[]));
  const today     = new Date();
  const dateStr   = today.toLocaleDateString('en-GB',{weekday:'long',day:'numeric',month:'long',year:'numeric'});

  const totalTasks    = allTasks.length;
  const completedT    = allTasks.filter(t=>t.status==='complete').length;
  const inProgressT   = allTasks.filter(t=>t.status==='inprogress').length;
  const onHoldT       = allTasks.filter(t=>t.status==='onhold').length;
  const atRiskT       = allTasks.filter(t=>t.status==='atrisk').length;
  const notStartedT   = allTasks.filter(t=>t.status==='notstarted'||!t.status).length;
  const overdueArr    = allTasks.filter(t=>isOverdue(t));
  const overallPct    = totalTasks ? Math.round(completedT/totalTasks*100) : 0;
  const activeVessels = vessels.filter(v=>v.status==='active').length;

  const statusCounts = {
    complete:   completedT,
    inprogress: inProgressT,
    notstarted: notStartedT,
    onhold:     onHoldT,
    atrisk:     atRiskT
  };

  const donut = buildDonutSVG(statusCounts, totalTasks);

  // Vessel cards HTML
  const vcards = vessels.length ? vessels.map(v=>{
    const vt = v.tasks||[];
    const pt = vt.filter(t=>!t.parentId);
    const vpct = pt.length ? Math.round(pt.reduce((s,t)=>s+(+t.pct||0),0)/pt.length) : 0;
    const vdone = vt.filter(t=>t.status==='complete').length;
    const vrisk = vt.filter(t=>t.status==='atrisk').length;
    const vover = vt.filter(t=>isOverdue(t)).length;
    const fillColor = vpct===100?'var(--green)':vrisk>0?'var(--red)':vover>0?'var(--amber)':'var(--teal)';
    const statusBadge = {active:`<span class="badge badge-complete" style="font-size:10px;padding:2px 8px;">Active</span>`,hold:`<span class="badge badge-onhold" style="font-size:10px;padding:2px 8px;">On Hold</span>`,done:`<span class="badge badge-notstarted" style="font-size:10px;padding:2px 8px;">Done</span>`}[v.status]||'';
    return `<div class="v-card" onclick="goToVessel('${v.id}')">
      <div class="v-card-header">
        <div>
          <div class="v-card-name">${escHtml(v.name)}</div>
          <div class="v-card-meta">${escHtml(v.type)} · ${escHtml(v.imo||'No IMO')} · PM: ${escHtml(v.pm||'—')}</div>
        </div>
        ${statusBadge}
      </div>
      <div class="v-card-progress">
        <div class="v-card-bar"><div class="v-card-fill" style="width:${vpct}%;background:${fillColor};"></div></div>
        <div class="v-card-pct">${vpct}% complete</div>
      </div>
      <div class="v-card-stats">
        <div class="v-card-stat"><span style="color:var(--text-pri)">${vt.length}</span> tasks</div>
        <div class="v-card-stat"><span style="color:var(--green)">${vdone}</span> done</div>
        ${vrisk?`<div class="v-card-stat"><span style="color:var(--red)">${vrisk}</span> at risk</div>`:''}
        ${vover?`<div class="v-card-stat"><span style="color:var(--amber)">${vover}</span> overdue</div>`:''}
      </div>
    </div>`;
  }).join('') : `<div style="grid-column:1/-1;padding:40px;text-align:center;color:var(--text-dim);">
      <div style="font-size:40px;margin-bottom:8px;">🚢</div>
      <div style="font-weight:600;color:var(--text-sec);">No vessels yet</div>
      <div style="margin-top:8px;"><button class="btn btn-primary" onclick="openVesselModal()">Add First Vessel</button></div>
    </div>`;

  // Overdue table
  const overdueRows = overdueArr.length ? overdueArr.map(t=>{
    const v = vessels.find(v=>v.tasks&&v.tasks.some(x=>x.id===t.id));
    const daysOver = Math.floor((new Date()-new Date(t.endDate))/(1000*60*60*24));
    return `<tr>
      <td><span onclick="goToVessel('${v?.id}')" style="cursor:pointer;color:var(--teal);font-weight:500;">${escHtml(v?.name||'—')}</span></td>
      <td style="font-weight:500;">${escHtml(t.name)}</td>
      <td>${escHtml(t.assignee||'—')}</td>
      <td style="font-family:var(--font-mono,'DM Mono',monospace);font-size:11px;">${t.endDate}</td>
      <td><span class="overdue-days">+${daysOver}d</span></td>
      <td><span class="badge badge-${t.status||'notstarted'}" style="font-size:10px;">${{notstarted:'Not Started',inprogress:'In Progress',complete:'Complete',onhold:'On Hold',atrisk:'At Risk'}[t.status||'notstarted']}</span></td>
    </tr>`;
  }).join('') : '';

  // At risk table
  const atRiskArr = allTasks.filter(t=>t.status==='atrisk');
  const atRiskRows = atRiskArr.length ? atRiskArr.map(t=>{
    const v = vessels.find(v=>v.tasks&&v.tasks.some(x=>x.id===t.id));
    return `<tr>
      <td><span onclick="goToVessel('${v?.id}')" style="cursor:pointer;color:var(--teal);font-weight:500;">${escHtml(v?.name||'—')}</span></td>
      <td style="font-weight:500;">${escHtml(t.name)}</td>
      <td>${escHtml(t.assignee||'—')}</td>
      <td style="font-family:var(--font-mono,'DM Mono',monospace);font-size:11px;">${t.endDate||'—'}</td>
      <td><span class="badge badge-${t.priority||'low'}" style="font-size:10px;">${(t.priority||'low').charAt(0).toUpperCase()+(t.priority||'low').slice(1)}</span></td>
    </tr>`;
  }).join('') : '';

  dv.innerHTML = `
  <div class="dash-header">
    <h1>Fleet Dashboard</h1>
    <p>${dateStr} &nbsp;·&nbsp; ${vessels.length} vessels · ${totalTasks} tasks tracked</p>
  </div>

  <div class="kpi-grid">
    <div class="kpi-card kpi-teal">
      <div class="kpi-icon"><svg viewBox="0 0 24 24"><path d="M3 17l5-10 4 7 3-5 6 8H3zm0 2h18v2H3v-2z"/></svg></div>
      <div class="kpi-value">${vessels.length}</div>
      <div class="kpi-label">Vessels</div>
      <div class="kpi-sub" style="color:var(--green);">${activeVessels} active</div>
    </div>
    <div class="kpi-card kpi-gray">
      <div class="kpi-icon"><svg viewBox="0 0 24 24"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-5 14H7v-2h7v2zm3-4H7v-2h10v2zm0-4H7V7h10v2z"/></svg></div>
      <div class="kpi-value">${totalTasks}</div>
      <div class="kpi-label">Total Tasks</div>
      <div class="kpi-sub" style="color:var(--text-dim);">${overallPct}% complete</div>
    </div>
    <div class="kpi-card kpi-green">
      <div class="kpi-icon"><svg viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg></div>
      <div class="kpi-value">${completedT}</div>
      <div class="kpi-label">Completed</div>
      <div class="kpi-sub" style="color:var(--green);">${overallPct}%</div>
    </div>
    <div class="kpi-card kpi-blue">
      <div class="kpi-icon"><svg viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 14.5v-9l6 4.5-6 4.5z"/></svg></div>
      <div class="kpi-value">${inProgressT}</div>
      <div class="kpi-label">In Progress</div>
      <div class="kpi-sub" style="color:var(--blue);">active now</div>
    </div>
    <div class="kpi-card ${overdueArr.length>0?'kpi-amber':'kpi-gray'}">
      <div class="kpi-icon"><svg viewBox="0 0 24 24"><path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67V7z"/></svg></div>
      <div class="kpi-value">${overdueArr.length}</div>
      <div class="kpi-label">Overdue</div>
      <div class="kpi-sub" style="color:${overdueArr.length>0?'var(--amber)':'var(--text-dim)'};">${overdueArr.length>0?'needs attention':'on track'}</div>
    </div>
    <div class="kpi-card ${atRiskT>0?'kpi-red':'kpi-gray'}">
      <div class="kpi-icon"><svg viewBox="0 0 24 24"><path d="M12 2L1 21h22L12 2zm0 3.5L20.5 19h-17L12 5.5zm-1 5.5v4h2v-4h-2zm0 6v2h2v-2h-2z"/></svg></div>
      <div class="kpi-value">${atRiskT}</div>
      <div class="kpi-label">At Risk</div>
      <div class="kpi-sub" style="color:${atRiskT>0?'var(--red)':'var(--text-dim)'};">${atRiskT>0?'review needed':'all clear'}</div>
    </div>
  </div>

  <div class="dash-body">
    <div>
      <div class="section-title">Vessel Progress</div>
      <div class="vessel-cards">${vcards}</div>
    </div>
    <div>
      <div class="section-title">Status Distribution</div>
      <div class="chart-panel">
        <div class="donut-wrap">
          <svg viewBox="0 0 120 120" width="180" height="180" class="donut-svg">${donut}</svg>
          <div class="donut-legend">
            ${buildLegend(statusCounts, totalTasks)}
          </div>
        </div>
      </div>
    </div>
  </div>

  <div class="alerts-section">
    <div class="section-title">Alerts &amp; Attention Required</div>
    <div class="alerts-panel">
      <div class="alerts-tabs">
        <div class="alert-tab active" onclick="switchAlertTab('overdue',this)">
          ⏰ Overdue (${overdueArr.length})
        </div>
        <div class="alert-tab" onclick="switchAlertTab('atrisk',this)">
          🚨 At Risk (${atRiskT})
        </div>
      </div>
      <div id="atOverdue" class="alert-tab-content active">
        ${overdueRows ? `<table class="alert-table">
          <thead><tr><th>Vessel</th><th>Task</th><th>Assignee</th><th>Due Date</th><th>Days Over</th><th>Status</th></tr></thead>
          <tbody>${overdueRows}</tbody></table>` :
          `<div class="no-alerts"><div class="no-alerts-icon">✅</div>No overdue tasks — great work!</div>`}
      </div>
      <div id="atRisk" class="alert-tab-content">
        ${atRiskRows ? `<table class="alert-table">
          <thead><tr><th>Vessel</th><th>Task</th><th>Assignee</th><th>Due Date</th><th>Priority</th></tr></thead>
          <tbody>${atRiskRows}</tbody></table>` :
          `<div class="no-alerts"><div class="no-alerts-icon">✅</div>No at-risk tasks — everything looks good!</div>`}
      </div>
    </div>
  </div>`;
}

function buildDonutSVG(counts, total) {
  if (!total) return '<text x="60" y="68" text-anchor="middle" fill="#9ca3af" font-size="11" font-family="DM Sans">No tasks</text>';
  const colors = { complete:'#16a34a', inprogress:'#2563eb', notstarted:'#d1d5db', onhold:'#d97706', atrisk:'#dc2626' };
  const R=46, r=28, cx=60, cy=60;
  let startAngle = -Math.PI/2;
  let paths = '';
  const entries = Object.entries(counts).filter(([,v])=>v>0);
  if (entries.length===1) {
    const [status] = entries[0];
    paths = `<circle cx="${cx}" cy="${cy}" r="${R}" fill="${colors[status]}"/>
             <circle cx="${cx}" cy="${cy}" r="${r}" fill="white"/>`;
  } else {
    entries.forEach(([status, count]) => {
      const angle = (count/total)*2*Math.PI;
      const end = startAngle+angle;
      const x1=cx+R*Math.cos(startAngle), y1=cy+R*Math.sin(startAngle);
      const x2=cx+R*Math.cos(end),        y2=cy+R*Math.sin(end);
      const ix1=cx+r*Math.cos(startAngle),iy1=cy+r*Math.sin(startAngle);
      const ix2=cx+r*Math.cos(end),       iy2=cy+r*Math.sin(end);
      const lg=angle>Math.PI?1:0;
      paths+=`<path d="M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${R} ${R} 0 ${lg} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} L ${ix2.toFixed(2)} ${iy2.toFixed(2)} A ${r} ${r} 0 ${lg} 0 ${ix1.toFixed(2)} ${iy1.toFixed(2)} Z" fill="${colors[status]}"/>`;
      startAngle=end;
    });
  }
  const pct = total ? Math.round((counts.complete/total)*100) : 0;
  return `${paths}
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="white"/>
    <text x="${cx}" y="${cy-4}" text-anchor="middle" fill="#111827" font-size="14" font-weight="bold" font-family="Bebas Neue,sans-serif">${pct}%</text>
    <text x="${cx}" y="${cy+10}" text-anchor="middle" fill="#9ca3af" font-size="8" font-family="DM Sans,sans-serif">COMPLETE</text>`;
}

function buildLegend(counts, total) {
  const map = [
    { key:'complete',   label:'Complete',    color:'#16a34a' },
    { key:'inprogress', label:'In Progress', color:'#2563eb' },
    { key:'notstarted', label:'Not Started', color:'#d1d5db' },
    { key:'onhold',     label:'On Hold',     color:'#d97706' },
    { key:'atrisk',     label:'At Risk',     color:'#dc2626' }
  ];
  return map.map(({key,label,color})=>`
    <div class="legend-row">
      <div class="legend-dot" style="background:${color};"></div>
      <span class="legend-label">${label}</span>
      <span class="legend-count">${counts[key]||0}</span>
      <span class="legend-pct">${total?(Math.round(((counts[key]||0)/total)*100))+'%':''}</span>
    </div>`).join('');
}

function switchAlertTab(tab, el) {
  document.querySelectorAll('.alert-tab').forEach(t=>t.classList.remove('active'));
  document.querySelectorAll('.alert-tab-content').forEach(t=>t.classList.remove('active'));
  el.classList.add('active');
  document.getElementById(tab==='overdue'?'atOverdue':'atRisk').classList.add('active');
}

function goToVessel(vesselId) {
  state.activeVesselId = vesselId;
  switchView('fleet');
}

// ══════════════════════════════════════════════════════
//  RENDER (fleet view)
// ══════════════════════════════════════════════════════
function renderCurrentView() {
  if (currentView==='dashboard') renderDashboard();
  else if (currentView==='repairs') renderRepairView();
  else if (currentView==='certificates') renderCertView();
  else if (currentView==='audit') renderAuditView();
  else { renderTabs(); renderContent(); }
  // Keep an open Task modal's Status Updates panel in sync with remote changes
  const modal = document.getElementById('taskModal');
  if (modal && modal.classList.contains('open')) {
    const openTaskId = document.getElementById('tEditId')?.value;
    if (openTaskId) renderTaskStatusUpdatesPanel(openTaskId);
  }
}
function render() { renderTabs(); renderSidebar(); if (currentView==='fleet') renderContent(); else renderDashboard(); }

function renderTabs() {
  const bar=document.getElementById('vesselTabs'); if(!bar) return;
  bar.innerHTML='';
  state.vessels.forEach(v=>{
    const tab=document.createElement('div');
    tab.className='vessel-tab'+(v.id===state.activeVesselId?' active':'');
    tab.innerHTML=`<span class="vessel-dot status-${v.status}"></span>${escHtml(v.name)}<button class="tab-close" onclick="removeVessel('${v.id}',event)">✕</button>`;
    tab.addEventListener('click',()=>{state.activeVesselId=v.id;saveState();renderContent();});
    bar.appendChild(tab);
  });
  const add=document.createElement('div');
  add.className='tab-add'; add.textContent='+'; add.onclick=openVesselModal;
  bar.appendChild(add);
}

function renderSidebar() {
  const sb = document.getElementById('sidebarVessels'); if (!sb) return;
  if (!state.vessels.length) { sb.innerHTML = ''; return; }
  sb.innerHTML = state.vessels.map(v => {
    const vt = v.tasks||[], pt = vt.filter(t=>!t.parentId);
    const vpct = pt.length ? Math.round(pt.reduce((s,t)=>s+(+t.pct||0),0)/pt.length) : 0;
    const vdone = vt.filter(t=>t.status==='complete').length;
    const vrisk = vt.filter(t=>t.status==='atrisk').length;
    const fillColor = vpct===100?'var(--green)':vrisk>0?'var(--red)':'var(--teal)';
    const isActive = v.id === state.activeVesselId;
    return `<div class="s-card${isActive?' active':''}" onclick="selectVesselInFleet('${v.id}')">
      <div class="s-card-top">
        <div class="s-card-dot status-${v.status}"></div>
        <div class="s-card-name" title="${escHtml(v.name)}">${escHtml(v.name)}</div>
        <div class="s-card-pct">${vpct}%</div>
      </div>
      <div class="s-card-bar"><div class="s-card-fill" style="width:${vpct}%;background:${fillColor};"></div></div>
      <div class="s-card-meta">
        <div><span>${vt.length}</span> tasks</div>
        <div><span style="color:var(--green)">${vdone}</span> done</div>
        ${vrisk?`<div><span style="color:var(--red)">${vrisk}</span> risk</div>`:''}
      </div>
    </div>`;
  }).join('');
}

function selectVesselInFleet(id) {
  state.activeVesselId = id;
  saveState();
  renderSidebar();
  renderContent();
}

let sidebarCollapsed = false;
function toggleFleetSidebar() {
  sidebarCollapsed = !sidebarCollapsed;
  const sidebar = document.getElementById('fleetSidebar');
  const expandBtn = document.getElementById('sidebarExpandBtn');
  if (sidebarCollapsed) {
    sidebar.classList.add('collapsed');
    expandBtn.classList.add('visible');
  } else {
    sidebar.classList.remove('collapsed');
    expandBtn.classList.remove('visible');
  }
}

// Fleet sub-view state: 'table' or 'gantt'
let fleetSubView = 'table';
let ganttDayWidth = 28; // px per day, controls zoom

function setFleetSubView(v) {
  fleetSubView = v;
  // Re-render just the content area without rebuilding the header/stats
  const gw  = document.getElementById('ganttWrap');
  const tw  = document.getElementById('tableWrap');
  const cw  = document.getElementById('completedWrap');
  const addR= document.getElementById('addRowBtn');
  const tBtn= document.getElementById('viewToggleTable');
  const gBtn= document.getElementById('viewToggleGantt');
  const cBtn= document.getElementById('viewToggleCompleted');
  const zGrp= document.getElementById('ganttZoomGroup');
  const srch= document.getElementById('fleetSearchBox');
  const eaBtn= document.getElementById('expandAllBtn');
  const caBtn= document.getElementById('collapseAllBtn');
  if (!gw || !tw || !cw) { renderContent(); return; }
  gw.style.display = v==='gantt'     ? 'flex' : 'none';
  tw.style.display = v==='table'     ? 'flex' : 'none';
  cw.style.display = v==='completed' ? 'flex' : 'none';
  if (addR) addR.style.display = v==='table' ? 'flex' : 'none';
  if (zGrp) zGrp.style.display = v==='gantt' ? 'flex' : 'none';
  if (srch) srch.style.display = v==='table' ? 'flex' : 'none';
  if (eaBtn) eaBtn.style.display = v==='table' ? '' : 'none';
  if (caBtn) caBtn.style.display = v==='table' ? '' : 'none';
  if (v === 'gantt') renderGantt();
  else if (v === 'completed') renderCompletedTasks();
  else renderTasks();
  if (tBtn) tBtn.className = 'gantt-toggle-btn' + (v==='table'?' active':'');
  if (gBtn) gBtn.className = 'gantt-toggle-btn' + (v==='gantt'?' active':'');
  if (cBtn) cBtn.className = 'gantt-toggle-btn' + (v==='completed'?' active':'');
}

function ganttZoom(delta) {
  ganttDayWidth = Math.max(14, Math.min(80, ganttDayWidth + delta));
  renderGantt();
}

function renderContent() {
  const nv=document.getElementById('noVessels');
  const detail=document.getElementById('vesselDetail');
  renderSidebar();
  if (!state.vessels.length){
    if(nv){nv.style.display='flex';}
    if(detail){detail.style.display='none';}
    return;
  }
  if(nv){nv.style.display='none';}
  if(detail){detail.style.display='flex';}
  const vessel=getActiveVessel();
  if (!vessel){state.activeVesselId=state.vessels[0].id;saveState();renderContent();return;}
  const allTasks=vessel.tasks||[], parentTasks=allTasks.filter(t=>!t.parentId);
  const done=allTasks.filter(t=>t.status==='complete').length;
  const inp=allTasks.filter(t=>t.status==='inprogress').length;
  const risk=allTasks.filter(t=>t.status==='atrisk').length;
  const avgPct=parentTasks.length?Math.round(parentTasks.reduce((s,t)=>s+(+t.pct||0),0)/parentTasks.length):0;
  const isGantt = fleetSubView === 'gantt';
  const isCompleted = fleetSubView === 'completed';
  const isTable = !isGantt && !isCompleted;
  detail.innerHTML=`
    <div class="vessel-header">
      <div class="vessel-icon"><svg viewBox="0 0 24 24"><path d="M3 17l5-10 4 7 3-5 6 8H3zm0 2h18v2H3v-2z"/></svg></div>
      <div class="vessel-info">
        <h2>${escHtml(vessel.name)}</h2>
        <p>${escHtml(vessel.type)} · ${escHtml(vessel.imo||'—')} · PM: ${escHtml(vessel.pm||'Unassigned')}</p>
      </div>
      <div class="vessel-overall-progress">
        <span class="overall-pct-label">Overall</span>
        <div class="overall-bar"><div class="overall-fill" style="width:${avgPct}%"></div></div>
        <span class="overall-pct-num">${avgPct}%</span>
      </div>
    </div>
    <div class="stats-bar">
      <div class="stat-item"><span class="stat-num">${allTasks.length}</span><span class="stat-label">Total Tasks</span></div>
      <div class="stat-item"><span class="stat-num">${done}</span><span class="stat-label">Complete</span></div>
      <div class="stat-item"><span class="stat-num">${inp}</span><span class="stat-label">In Progress</span></div>
      <div class="stat-item" style="${risk?'color:var(--red)':''}"><span class="stat-num" style="${risk?'color:var(--red)':''}">${risk}</span><span class="stat-label">At Risk</span></div>
      <div class="stat-item"><span class="stat-num">${avgPct}%</span><span class="stat-label">Progress</span></div>
    </div>
    <div class="toolbar">
      <div class="toolbar-group">
        <button class="btn btn-primary" onclick="openTaskModal(null)">
          <svg viewBox="0 0 24 24"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>Add Task
        </button>
      </div>
      <div class="toolbar-sep"></div>
      <!-- View toggle -->
      <div class="gantt-toolbar-group">
        <button id="viewToggleTable" class="gantt-toggle-btn${isTable?' active':''}" onclick="setFleetSubView('table')">
          <svg viewBox="0 0 24 24"><path d="M3 9h14V7H3v2zm0 4h14v-2H3v2zm0 4h14v-2H3v2zm16 0h2v-2h-2v2zm0-10v2h2V7h-2zm0 6h2v-2h-2v2z"/></svg>Table
        </button>
        <button id="viewToggleGantt" class="gantt-toggle-btn${isGantt?' active':''}" onclick="setFleetSubView('gantt')">
          <svg viewBox="0 0 24 24"><path d="M3 5v14h2V5H3zm4 7h6v2H7v-2zm0-4h10v2H7V8zm0 8h4v2H7v-2z"/></svg>Gantt
        </button>
        <button id="viewToggleCompleted" class="gantt-toggle-btn${isCompleted?' active':''}" onclick="setFleetSubView('completed')">
          <svg viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>Completed${done?`<span class="gantt-toggle-count">${done}</span>`:''}
        </button>
      </div>
      <div class="toolbar-sep"></div>
      <div class="toolbar-group" id="expandAllBtn" style="display:${isTable?'':'none'}">
        <button class="btn btn-ghost" onclick="expandAll()">Expand All</button>
        <button class="btn btn-ghost" id="collapseAllBtn" onclick="collapseAll()">Collapse All</button>
      </div>
      <!-- Gantt zoom (hidden outside gantt mode) -->
      <div class="gantt-zoom-group" id="ganttZoomGroup" style="display:${isGantt?'flex':'none'}">
        <span style="font-size:11px;color:var(--text-dim);margin-right:2px;">Zoom</span>
        <button class="gantt-zoom-btn" onclick="ganttZoom(-7)" title="Zoom out">−</button>
        <button class="gantt-zoom-btn" onclick="ganttZoom(7)"  title="Zoom in">+</button>
        <button class="gantt-zoom-btn" onclick="ganttFitToday()" title="Jump to today" style="width:auto;padding:0 8px;font-size:10px;font-weight:600;letter-spacing:.04em;">TODAY</button>
      </div>
      <div class="toolbar-sep"></div>
      <button class="btn btn-ghost" onclick="openEditVesselModal()">
        <svg viewBox="0 0 24 24"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 000-1.41l-2.34-2.34a1 1 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>Edit Vessel
      </button>
      <div class="search-box" id="fleetSearchBox" style="margin-left:auto;display:${isTable?'flex':'none'}">
        <svg viewBox="0 0 24 24"><path d="M15.5 14h-.79l-.28-.27A6.5 6.5 0 0016 9.5 6.5 6.5 0 109.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/></svg>
        <input type="text" placeholder="Search tasks…" oninput="filterTasks(this.value)"/>
      </div>
      ${!isTable?'<div style="margin-left:auto;"></div>':''}
    </div>
    <!-- TABLE VIEW -->
    <div id="tableWrap" style="display:${isTable?'flex':'none'};flex-direction:column;flex:1;overflow:hidden;">
      <div class="grid-wrapper">
        <table><thead><tr>
          <th style="width:36px;"></th>
          <th class="col-task">Task Name</th>
          <th class="col-assign">Assigned To</th>
          <th class="col-status">Status</th>
          <th class="col-priority">Priority</th>
          <th class="col-start">Start</th>
          <th class="col-end">Due Date</th>
          <th class="col-pct">Progress</th>
          <th class="col-notes">Notes</th>
          <th class="col-actions">Actions</th>
        </tr></thead><tbody id="taskBody"></tbody></table>
      </div>
      <div class="add-row" id="addRowBtn">
        <button class="btn btn-ghost" onclick="openTaskModal(null)">
          <svg viewBox="0 0 24 24"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>Add Main Task
        </button>
      </div>
    </div>
    <!-- GANTT VIEW -->
    <div id="ganttWrap" style="display:${isGantt?'flex':'none'};flex:1;overflow:hidden;flex-direction:column;"></div>
    <!-- COMPLETED VIEW (this vessel only) -->
    <div id="completedWrap" style="display:${isCompleted?'flex':'none'};flex-direction:column;flex:1;overflow:hidden;">
      <div class="grid-wrapper">
        <table><thead><tr>
          <th style="width:36px;"></th>
          <th class="col-task">Task Name</th>
          <th class="col-assign">Assigned To</th>
          <th class="col-priority">Priority</th>
          <th style="width:120px;font-family:var(--font-mono,'DM Mono',monospace);font-size:10px;letter-spacing:.07em;text-transform:uppercase;color:var(--text-dim);">Completed</th>
          <th class="col-notes">Notes</th>
          <th class="col-actions">Actions</th>
        </tr></thead><tbody id="completedTaskBody"></tbody></table>
      </div>
    </div>`;

  if (isGantt) renderGantt();
  else if (isCompleted) renderCompletedTasks();
  else renderTasks();
}

// ══════════════════════════════════════════════════════
//  GANTT CHART RENDERER
// ══════════════════════════════════════════════════════
function renderGantt() {
  const wrap = document.getElementById('ganttWrap');
  if (!wrap) return;
  const vessel = getActiveVessel();
  if (!vessel) { wrap.innerHTML = ''; return; }

  const tasks    = vessel.tasks || [];
  const parents  = tasks.filter(t => !t.parentId);
  const childMap = {};
  tasks.filter(t => t.parentId).forEach(t => {
    if (!childMap[t.parentId]) childMap[t.parentId] = [];
    childMap[t.parentId].push(t);
  });

  // ── Determine date range ───────────────────────────
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const allDated = tasks.filter(t => t.startDate || t.endDate);

  if (!allDated.length) {
    wrap.innerHTML = `<div class="gantt-no-dates">
      <svg viewBox="0 0 24 24"><path d="M17 12h-5v5h5v-5zM16 1v2H8V1H6v2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2h-1V1h-2zm3 18H5V8h14v11z"/></svg>
      <h3 style="font-size:16px;font-weight:600;color:var(--text-sec);">No Dates Set</h3>
      <p>Add Start and Due dates to tasks to see them on the Gantt chart. Tasks without dates appear in the table.</p>
      <button class="btn btn-primary" onclick="setFleetSubView('table')" style="margin-top:4px;">Back to Table</button>
    </div>`;
    return;
  }

  // Auto date range: min start - max end, pad 1 week each side
  let minDate = new Date(Math.min(...allDated.map(t => new Date(t.startDate || t.endDate))));
  let maxDate = new Date(Math.max(...allDated.map(t => new Date(t.endDate || t.startDate))));
  minDate.setDate(minDate.getDate() - 7);
  maxDate.setDate(maxDate.getDate() + 7);
  // Snap to Monday start
  minDate.setDate(minDate.getDate() - ((minDate.getDay() + 6) % 7));

  const totalDays = Math.ceil((maxDate - minDate) / 86400000);
  const DW = ganttDayWidth; // px per day

  // ── Build flat row list (parent, then children if not collapsed) ──
  const flatRows = [];
  let rowNum = 0;
  parents.forEach(p => {
    rowNum++;
    const kids = childMap[p.id] || [];
    flatRows.push({ task: p, isSub: false, rowNum, collapsed: p.collapsed && kids.length > 0 });
    if (!p.collapsed || !kids.length) {
      kids.forEach((k, i) => flatRows.push({ task: k, isSub: true, rowNum: `${rowNum}.${i+1}`, collapsed: false }));
    }
  });

  const ROW_H = 40;
  const HEADER_H = 52;
  const totalHeight = flatRows.length * ROW_H;
  const totalWidth  = totalDays * DW;

  // ── Build months header ────────────────────────────
  let monthsHtml = '', weeksHtml = '';
  const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

  // Iterate months
  let cur = new Date(minDate);
  while (cur < maxDate) {
    const monthStart = new Date(cur);
    const monthEnd   = new Date(cur.getFullYear(), cur.getMonth() + 1, 1);
    const clampEnd   = monthEnd < maxDate ? monthEnd : maxDate;
    const days = Math.ceil((clampEnd - monthStart) / 86400000);
    const w = days * DW;
    const isNow = cur.getMonth() === today.getMonth() && cur.getFullYear() === today.getFullYear();
    monthsHtml += `<div class="gantt-month-cell${isNow?' current-month':''}" style="width:${w}px;">${MONTH_NAMES[cur.getMonth()]} ${cur.getFullYear()}</div>`;
    cur = monthEnd;
  }

  // Iterate weeks
  cur = new Date(minDate);
  while (cur < maxDate) {
    const weekStart = new Date(cur);
    const weekEnd   = new Date(cur); weekEnd.setDate(cur.getDate() + 7);
    const days = Math.min(7, Math.ceil((maxDate - weekStart) / 86400000));
    const w = days * DW;
    const dayNum = weekStart.getDate();
    const isTodayWeek = today >= weekStart && today < weekEnd;
    weeksHtml += `<div class="gantt-week-cell${isTodayWeek?' today-week':''}" style="width:${w}px;">${dayNum}</div>`;
    cur.setDate(cur.getDate() + 7);
  }

  // ── Build vertical grid lines ──────────────────────
  let gridLines = '';
  let d = new Date(minDate);
  while (d <= maxDate) {
    const left = Math.round(((d - minDate) / 86400000) * DW);
    const isMonthStart = d.getDate() === 1;
    const isTodayLine = d.getTime() === today.getTime();
    if (isTodayLine) {
      gridLines += `<div class="gantt-vline today-line" style="left:${left}px;"><div class="gantt-today-label" style="top:${-HEADER_H+2}px;">TODAY</div></div>`;
    } else if (isMonthStart || d.getDay() === 1) {
      gridLines += `<div class="gantt-vline${isMonthStart?' month-line':''}" style="left:${left}px;"></div>`;
    }
    d.setDate(d.getDate() + 1);
  }

  // ── Build name rows ────────────────────────────────
  const STATUS_COLORS = { complete:'#16a34a', inprogress:'#2563eb', notstarted:'#94a3b8', onhold:'#d97706', atrisk:'#dc2626' };

  let nameRowsHtml = '', chartRowsHtml = '';

  flatRows.forEach(({ task: t, isSub, rowNum: rn, collapsed }) => {
    const statusColor = STATUS_COLORS[t.status || 'notstarted'];

    // Name column
    nameRowsHtml += `<div class="gantt-name-row${isSub?' subtask':''}${collapsed?' parent-collapsed':''}" onclick="openEditTaskModal('${t.id}')">
      <span class="gantt-row-num">${rn}</span>
      <span class="gantt-status-dot" style="background:${statusColor};"></span>
      <span class="gantt-name-text" title="${escHtml(t.name||'Untitled')}">${escHtml(t.name||'Untitled')}</span>
    </div>`;

    // Chart row — compute bar
    let barHtml = '';
    if (t.startDate || t.endDate) {
      const start = t.startDate ? new Date(t.startDate + 'T00:00:00') : new Date(t.endDate + 'T00:00:00');
      const end   = t.endDate   ? new Date(t.endDate   + 'T00:00:00') : new Date(t.startDate + 'T00:00:00');
      const left  = Math.round(((start - minDate) / 86400000) * DW);
      const width = Math.max(Math.round(((end - start) / 86400000) * DW) + DW, DW);
      const pct   = t.pct || 0;
      const sName = { complete:'Complete', inprogress:'In Progress', notstarted:'Not Started', onhold:'On Hold', atrisk:'At Risk' }[t.status||'notstarted'];
      const isParent = !isSub && (childMap[t.id]||[]).length > 0;
      const label = width > 40 ? `${escHtml(t.name||'')} (${pct}%)` : '';

      barHtml = `<div class="gantt-bar-wrap${isParent?' parent-bar':''}" style="left:${left}px;width:${width}px;"
        onclick="openEditTaskModal('${t.id}')" title="${escHtml(t.name||'')} · ${sName} · ${pct}%">
        <div class="gantt-bar gantt-bar-${t.status||'notstarted'}">
          <div class="gantt-bar-pct-fill" style="width:${pct}%;background:rgba(255,255,255,0.5);"></div>
          <span class="gantt-bar-label">${label}</span>
        </div>
      </div>`;
    } else {
      barHtml = `<div class="gantt-no-bar">no dates</div>`;
    }

    chartRowsHtml += `<div class="gantt-grid-row" style="height:${ROW_H}px;">${barHtml}</div>`;
  });

  // ── Assemble final HTML ────────────────────────────
  wrap.innerHTML = `<div class="gantt-layout">
    <!-- Names column (fixed) -->
    <div class="gantt-names">
      <div class="gantt-names-header"><span>Task Name</span></div>
      <div class="gantt-names-body" id="ganttNamesBody">${nameRowsHtml}</div>
    </div>
    <!-- Chart scroll area -->
    <div class="gantt-chart-scroll" id="ganttScroll">
      <div class="gantt-chart-inner" style="width:${totalWidth}px;">
        <!-- Sticky header -->
        <div class="gantt-header" style="width:${totalWidth}px;">
          <div class="gantt-months-row">${monthsHtml}</div>
          <div class="gantt-weeks-row">${weeksHtml}</div>
        </div>
        <!-- Rows + grid -->
        <div class="gantt-rows" style="position:relative;height:${totalHeight}px;">
          <div class="gantt-grid-lines">${gridLines}</div>
          ${chartRowsHtml}
        </div>
      </div>
    </div>
  </div>`;

  // Sync vertical scroll between name column and chart
  const scroll    = document.getElementById('ganttScroll');
  const namesBody = document.getElementById('ganttNamesBody');
  if (scroll && namesBody) {
    scroll.addEventListener('scroll', () => { namesBody.scrollTop = scroll.scrollTop; });
  }

  // Auto-scroll today into view
  ganttFitToday();
}

function ganttFitToday() {
  const scroll = document.getElementById('ganttScroll');
  if (!scroll) return;
  const today    = new Date(); today.setHours(0,0,0,0);
  const inner    = scroll.querySelector('.gantt-chart-inner');
  if (!inner) return;
  const totalW   = inner.offsetWidth;
  const viewW    = scroll.offsetWidth;
  // Scroll so today is ~30% from the left
  const todayLine = scroll.querySelector('.gantt-vline.today-line');
  if (todayLine) {
    const leftPx = parseInt(todayLine.style.left, 10) || 0;
    scroll.scrollLeft = Math.max(0, leftPx - viewW * 0.3);
  }
}

function renderTasks(filter) {
  const vessel=getActiveVessel(); if(!vessel) return;
  const tasks=vessel.tasks||[], body=document.getElementById('taskBody'); if(!body) return;
  // Completed tasks are hidden here and shown in the "Completed" tab/view instead,
  // to keep the main table decluttered. (A complete parent implies all its
  // children are complete too — see updateParentFromSubtasks — so it's safe to
  // drop parent rows wholesale while only dropping individually-completed children.)
  const parents=tasks.filter(t=>!t.parentId && t.status!=='complete');
  const childMap={}; tasks.filter(t=>t.parentId && t.status!=='complete').forEach(t=>{if(!childMap[t.parentId])childMap[t.parentId]=[];childMap[t.parentId].push(t);});
  let rowNum=0, html='';
  parents.forEach(p=>{
    if(filter&&!matchFilter(p,filter)){const kids=childMap[p.id]||[];if(!kids.some(k=>matchFilter(k,filter)))return;}
    rowNum++;
    const kids=childMap[p.id]||[], collapsed=p.collapsed&&kids.length;
    html+=buildTaskRow(p,rowNum,false,kids.length,collapsed);
    if(!collapsed) kids.forEach((k,i)=>{if(filter&&!matchFilter(k,filter)&&!matchFilter(p,filter))return;html+=buildTaskRow(k,`${rowNum}.${i+1}`,true,0,false);});
  });
  if(!html) html=`<tr><td colspan="10"><div class="empty-state"><svg viewBox="0 0 24 24"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-5 14H7v-2h7v2zm3-4H7v-2h10v2zm0-4H7V7h10v2z"/></svg><h3>${filter?'No matches':'No tasks'}</h3><p>${filter?'Try different search':'Click Add Task to begin'}</p></div></td></tr>`;
  body.innerHTML=html;
}

function matchFilter(t,f){f=f.toLowerCase();return(t.name||'').toLowerCase().includes(f)||(t.assignee||'').toLowerCase().includes(f)||(t.notes||'').toLowerCase().includes(f);}

function buildTaskRow(t,rowNum,isSub,childCount,isCollapsed){
  const sMap={notstarted:'Not Started',inprogress:'In Progress',complete:'Complete',onhold:'On Hold',atrisk:'At Risk'};
  const pIcon={low:'▼',medium:'■',high:'▲',critical:'⚑'};
  const pct=+t.pct||0, vessel=getActiveVessel();
  const hasAuto=!isSub&&vessel&&vessel.tasks.some(x=>x.parentId===t.id);
  const recurBadge=t.recurring?`<span class="recurring-badge">🔁 monthly</span>`:'';
  let toggle='';
  if(!isSub){
    if(childCount>0) toggle=`<button class="toggle-btn has-children ${isCollapsed?'collapsed':''}" onclick="toggleTask('${t.id}')">${isCollapsed?'▶':'▼'}</button>`;
    else toggle=`<button class="toggle-btn" onclick="openTaskModal('${t.id}')" title="Add subtask">+</button>`;
  }
  const indent=isSub?`<div style="width:24px;flex-shrink:0;"></div>`:'';
  const autoBadge=hasAuto?`<span class="auto-calc-badge">auto</span>`:'';
  return `<tr class="${isSub?'subtask-row':''}" data-id="${t.id}">
    <td style="width:36px;text-align:center;"><input type="checkbox" class="row-checkbox" ${t.status==='complete'?'checked':''} onchange="toggleCheck('${t.id}',this)"></td>
    <td class="col-task-cell"><div class="task-cell">
      <span class="task-row-num">${rowNum}</span>${indent}${toggle}
      <span class="task-name ${isSub?'sub-task':'parent-task'}" ondblclick="inlineEdit(this,'${t.id}','name')">${escHtml(t.name||'Untitled')}</span>${autoBadge}${recurBadge}${linkedRepairChip(t)}
    </div></td>
    <td ondblclick="inlineEdit(this,'${t.id}','assignee')"><span>${escHtml(t.assignee||'—')}</span></td>
    <td><span class="badge badge-${t.status||'notstarted'}" onclick="cycleStatus('${t.id}')" style="cursor:pointer">${sMap[t.status||'notstarted']}</span></td>
    <td><span class="priority priority-${t.priority||'low'}" onclick="cyclePriority('${t.id}')" style="cursor:pointer">${pIcon[t.priority||'low']} ${(t.priority||'Low').charAt(0).toUpperCase()+(t.priority||'low').slice(1)}</span></td>
    <td ondblclick="inlineEdit(this,'${t.id}','startDate')" style="font-family:var(--font-mono,'DM Mono',monospace);font-size:12px;">${t.startDate||'—'}</td>
    <td ondblclick="inlineEdit(this,'${t.id}','endDate')" style="font-family:var(--font-mono,'DM Mono',monospace);font-size:12px;${isOverdue(t)?'color:var(--red)':''}">${t.endDate||'—'}${isOverdue(t)?'<span title="Overdue" style="margin-left:4px;">⚠</span>':''}</td>
    <td><div class="progress-wrap"><div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>
      <span class="progress-pct" ${!hasAuto?`ondblclick="inlineEditPct(this,'${t.id}')" style="cursor:pointer"`:''}>${pct}%</span></div></td>
    <td ondblclick="inlineEdit(this,'${t.id}','notes')" style="color:var(--text-sec);font-size:12px;white-space:pre-wrap;">${escHtml(t.notes||'')}</td>
    <td><div class="row-actions">
      <button class="icon-btn" onclick="openEditTaskModal('${t.id}')" title="Edit"><svg viewBox="0 0 24 24"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 000-1.41l-2.34-2.34a1 1 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg></button>
      ${!isSub?`<button class="icon-btn" onclick="openTaskModal('${t.id}')" title="Add subtask"><svg viewBox="0 0 24 24"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg></button>`:''}
      <button class="icon-btn delete" onclick="deleteTask('${t.id}')" title="Delete"><svg viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg></button>
    </div></td>
  </tr>`;
}

function isOverdue(t){if(!t.endDate||t.status==='complete')return false;return new Date(t.endDate)<new Date();}

function fmtCompletedDate(iso){
  if(!iso) return '—';
  const d=new Date(iso);
  if(isNaN(d)) return '—';
  return d.toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'});
}

// ══════════════════════════════════════════════════════
//  COMPLETED TASKS — per-vessel tab (declutters main table)
// ══════════════════════════════════════════════════════
function renderCompletedTasks(){
  const vessel=getActiveVessel(); if(!vessel) return;
  const body=document.getElementById('completedTaskBody'); if(!body) return;
  const tasks=(vessel.tasks||[]).filter(t=>t.status==='complete')
    .sort((a,b)=>new Date(b.completedAt||0)-new Date(a.completedAt||0));
  if(!tasks.length){
    body.innerHTML=`<tr><td colspan="7"><div class="empty-state"><svg viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg><h3>No completed tasks yet</h3><p>Completed tasks will show up here</p></div></td></tr>`;
    return;
  }
  const pIcon={low:'▼',medium:'■',high:'▲',critical:'⚑'};
  body.innerHTML=tasks.map(t=>`<tr data-id="${t.id}">
    <td style="width:36px;text-align:center;"><input type="checkbox" class="row-checkbox" checked onchange="toggleCheck('${t.id}',this)"></td>
    <td class="col-task-cell"><div class="task-cell"><span class="task-name" style="text-decoration:line-through;color:var(--text-dim);">${escHtml(t.name||'Untitled')}</span></div></td>
    <td><span>${escHtml(t.assignee||'—')}</span></td>
    <td><span class="priority priority-${t.priority||'low'}">${pIcon[t.priority||'low']} ${(t.priority||'Low').charAt(0).toUpperCase()+(t.priority||'low').slice(1)}</span></td>
    <td style="font-family:var(--font-mono,'DM Mono',monospace);font-size:12px;">${fmtCompletedDate(t.completedAt)}</td>
    <td style="color:var(--text-sec);font-size:12px;white-space:pre-wrap;">${escHtml(t.notes||'')}</td>
    <td><div class="row-actions">
      <button class="icon-btn" onclick="restoreTask('${t.id}')" title="Restore to active"><svg viewBox="0 0 24 24"><path d="M17.65 6.35A7.96 7.96 0 0012 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0112 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg></button>
      <button class="icon-btn" onclick="openEditTaskModal('${t.id}')" title="Edit"><svg viewBox="0 0 24 24"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 000-1.41l-2.34-2.34a1 1 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg></button>
      <button class="icon-btn delete" onclick="deleteTask('${t.id}')" title="Delete"><svg viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg></button>
    </div></td>
  </tr>`).join('');
}

function restoreTask(id){
  const vessel=getActiveVessel(); if(!vessel) return;
  const t=vessel.tasks.find(x=>x.id===id); if(!t) return;
  t.status='inprogress'; t.completedAt=null;
  if(t.parentId) updateParentFromSubtasks(t.parentId);
  saveState(); renderCompletedTasks(); renderStats(); refreshCompletedPanels();
  showToast('Task restored to active ↩');
}

// Refreshes whichever completed views are currently mounted, without forcing a full re-render.
function refreshCompletedPanels(){
  updateCompletedBadge();
  if (typeof currentView !== 'undefined' && currentView === 'fleet' && typeof fleetSubView !== 'undefined' && fleetSubView === 'completed' && document.getElementById('completedTaskBody')) {
    renderCompletedTasks();
  }
  if (typeof currentView !== 'undefined' && currentView === 'completed' && document.getElementById('completedTableBody')) {
    renderCompletedTable();
  }
}

// ══════════════════════════════════════════════════════
//  COMPLETED TASKS — global view (all vessels)
// ══════════════════════════════════════════════════════
function getAllCompletedTasks(){
  const out=[];
  (state.vessels||[]).forEach(v=>{
    (v.tasks||[]).filter(t=>t.status==='complete').forEach(t=>out.push({task:t, vesselId:v.id, vesselName:v.name}));
  });
  return out;
}

function updateCompletedBadge(){
  const badge=document.getElementById('completedBadge');
  if(!badge) return;
  const n=getAllCompletedTasks().length;
  if(n>0){ badge.textContent=n; badge.style.display='inline-flex'; }
  else{ badge.style.display='none'; }
}

let completedViewFilter = { vessel: 'all', search: '' };

function renderCompletedView(){
  renderCompletedKPIs();
  const sel=document.getElementById('completedVesselFilter');
  if(sel){
    const cur=sel.value;
    sel.innerHTML='<option value="all">All Vessels</option>'+state.vessels.map(v=>`<option value="${v.id}">${escHtml(v.name)}</option>`).join('');
    sel.value = state.vessels.some(v=>v.id===cur) ? cur : 'all';
  }
  renderCompletedTable();
}

function renderCompletedKPIs(){
  const strip=document.getElementById('completedKpiStrip'); if(!strip) return;
  const all=getAllCompletedTasks();
  const now=new Date();
  const startOfWeek=new Date(now); startOfWeek.setDate(now.getDate()-now.getDay()); startOfWeek.setHours(0,0,0,0);
  const startOfMonth=new Date(now.getFullYear(), now.getMonth(), 1);
  const thisWeek=all.filter(x=>x.task.completedAt && new Date(x.task.completedAt)>=startOfWeek).length;
  const thisMonth=all.filter(x=>x.task.completedAt && new Date(x.task.completedAt)>=startOfMonth).length;
  const vesselsWithCompletions=new Set(all.map(x=>x.vesselId)).size;
  strip.innerHTML=`
    <div class="repair-kpi rkpi-teal"><div class="repair-kpi-icon"><svg viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg></div><div class="repair-kpi-body"><div class="repair-kpi-val">${all.length}</div><div class="repair-kpi-lbl">Total Completed</div></div></div>
    <div class="repair-kpi rkpi-blue"><div class="repair-kpi-icon"><svg viewBox="0 0 24 24"><path d="M19 3h-1V1h-2v2H8V1H6v2H5c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 18H5V8h14v13z"/></svg></div><div class="repair-kpi-body"><div class="repair-kpi-val">${thisWeek}</div><div class="repair-kpi-lbl">Completed This Week</div></div></div>
    <div class="repair-kpi rkpi-gray"><div class="repair-kpi-icon"><svg viewBox="0 0 24 24"><path d="M19 3h-1V1h-2v2H8V1H6v2H5c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 18H5V8h14v13z"/></svg></div><div class="repair-kpi-body"><div class="repair-kpi-val">${thisMonth}</div><div class="repair-kpi-lbl">Completed This Month</div></div></div>
    <div class="repair-kpi rkpi-amber"><div class="repair-kpi-icon"><svg viewBox="0 0 24 24"><path d="M3 17l5-10 4 7 3-5 6 8H3zm0 2h18v2H3v-2z"/></svg></div><div class="repair-kpi-body"><div class="repair-kpi-val">${vesselsWithCompletions}</div><div class="repair-kpi-lbl">Vessels w/ Completions</div></div></div>`;
}

function renderCompletedTable(){
  const body=document.getElementById('completedTableBody'); if(!body) return;
  const vesselSel=document.getElementById('completedVesselFilter');
  const searchInp=document.getElementById('completedSearchInput');
  const vesselFilter = vesselSel ? vesselSel.value : 'all';
  const search = (searchInp ? searchInp.value : '').toLowerCase();
  let rows=getAllCompletedTasks();
  if(vesselFilter!=='all') rows=rows.filter(x=>x.vesselId===vesselFilter);
  if(search) rows=rows.filter(x=>(x.task.name||'').toLowerCase().includes(search)||(x.task.assignee||'').toLowerCase().includes(search)||(x.vesselName||'').toLowerCase().includes(search));
  rows.sort((a,b)=>new Date(b.task.completedAt||0)-new Date(a.task.completedAt||0));
  if(!rows.length){
    body.innerHTML=`<tr><td colspan="7"><div class="empty-state"><svg viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg><h3>No completed tasks</h3><p>${search||vesselFilter!=='all'?'Try different filters':'Completed tasks across your fleet will show up here'}</p></div></td></tr>`;
    return;
  }
  const pIcon={low:'▼',medium:'■',high:'▲',critical:'⚑'};
  body.innerHTML=rows.map(({task:t,vesselId,vesselName})=>`<tr data-id="${t.id}">
    <td style="width:36px;text-align:center;"><input type="checkbox" class="row-checkbox" checked onchange="toggleCompletedCheckFromGlobal('${vesselId}','${t.id}',this)"></td>
    <td class="col-task-cell"><div class="task-cell"><span class="task-name" style="text-decoration:line-through;color:var(--text-dim);">${escHtml(t.name||'Untitled')}</span></div></td>
    <td>${escHtml(vesselName||'—')}</td>
    <td>${escHtml(t.assignee||'—')}</td>
    <td><span class="priority priority-${t.priority||'low'}">${pIcon[t.priority||'low']} ${(t.priority||'Low').charAt(0).toUpperCase()+(t.priority||'low').slice(1)}</span></td>
    <td style="font-family:var(--font-mono,'DM Mono',monospace);font-size:12px;">${fmtCompletedDate(t.completedAt)}</td>
    <td><div class="row-actions">
      <button class="icon-btn" onclick="viewCompletedTaskInFleet('${vesselId}','${t.id}')" title="Open in Fleet View"><svg viewBox="0 0 24 24"><path d="M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8a3 3 0 100 6 3 3 0 000-6z"/></svg></button>
      <button class="icon-btn" onclick="restoreCompletedTask('${vesselId}','${t.id}')" title="Restore to active"><svg viewBox="0 0 24 24"><path d="M17.65 6.35A7.96 7.96 0 0012 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0112 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg></button>
      <button class="icon-btn delete" onclick="deleteCompletedTask('${vesselId}','${t.id}')" title="Delete"><svg viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg></button>
    </div></td>
  </tr>`).join('');
}

function toggleCompletedCheckFromGlobal(vesselId,taskId,el){
  const vessel=state.vessels.find(v=>v.id===vesselId); if(!vessel) return;
  const t=vessel.tasks.find(x=>x.id===taskId); if(!t) return;
  if(!el.checked){ t.status='notstarted'; t.pct=0; t.completedAt=null; if(t.parentId) recalcParentFor(vessel,t.parentId); }
  saveState(); renderCompletedTable(); renderCompletedKPIs(); updateCompletedBadge();
  if(currentView==='fleet' && vessel.id===state.activeVesselId){ renderTasks(); renderStats(); }
}

function restoreCompletedTask(vesselId,taskId){
  const vessel=state.vessels.find(v=>v.id===vesselId); if(!vessel) return;
  const t=vessel.tasks.find(x=>x.id===taskId); if(!t) return;
  t.status='inprogress'; t.completedAt=null;
  if(t.parentId) recalcParentFor(vessel,t.parentId);
  saveState(); renderCompletedTable(); renderCompletedKPIs(); updateCompletedBadge();
  if(currentView==='fleet' && vessel.id===state.activeVesselId){ renderTasks(); renderStats(); }
  showToast('Task restored to active ↩');
}

function deleteCompletedTask(vesselId,taskId){
  if(!confirm('Delete this task and all subtasks?')) return;
  const vessel=state.vessels.find(v=>v.id===vesselId); if(!vessel) return;
  const parentId=vessel.tasks.find(t=>t.id===taskId)?.parentId;
  vessel.tasks=vessel.tasks.filter(t=>t.id!==taskId&&t.parentId!==taskId);
  if(parentId) recalcParentFor(vessel,parentId);
  saveState(); renderCompletedTable(); renderCompletedKPIs(); updateCompletedBadge();
  if(currentView==='fleet' && vessel.id===state.activeVesselId){ renderTasks(); renderStats(); }
  showToast('Task deleted');
}

// updateParentFromSubtasks operates on the active vessel only; this variant lets the
// global Completed view update a parent's rollup on a vessel that may not be active.
function recalcParentFor(vessel,parentId){
  if(!parentId) return;
  const parent=vessel.tasks.find(t=>t.id===parentId); if(!parent) return;
  const subs=vessel.tasks.filter(t=>t.parentId===parentId);
  if(!subs.length) return;
  const avgPct=Math.round(subs.reduce((s,t)=>s+(+t.pct||0),0)/subs.length);
  parent.pct=avgPct;
  const allDone=subs.every(t=>t.status==='complete');
  const anyInProgress=subs.some(t=>t.status==='inprogress'||t.pct>0);
  const anyAtRisk=subs.some(t=>t.status==='atrisk');
  if(allDone && avgPct===100){ if(parent.status!=='complete') parent.completedAt=new Date().toISOString(); parent.status='complete'; }
  else if(anyAtRisk) parent.status='atrisk';
  else if(anyInProgress && parent.status==='notstarted') parent.status='inprogress';
  else if(avgPct===0 && parent.status==='complete'){ parent.status='notstarted'; parent.completedAt=null; }
}

function viewCompletedTaskInFleet(vesselId,taskId){
  state.activeVesselId=vesselId;
  saveState();
  switchView('fleet');
  fleetSubView='table';
  renderContent();
  setTimeout(()=>openEditTaskModal(taskId),0);
}

// ══════════════════════════════════════════════════════
//  VESSEL CRUD
// ══════════════════════════════════════════════════════
let editingVesselId=null;

function openVesselModal(){editingVesselId=null;document.getElementById('vesselModalTitle').textContent='Add New Vessel';['vName','vImo','vPm','vDesc'].forEach(id=>document.getElementById(id).value='');document.getElementById('vType').value='Cargo';document.getElementById('vStatus').value='active';openModal('vesselModal');}

function openEditVesselModal(){const v=getActiveVessel();if(!v)return;editingVesselId=v.id;document.getElementById('vesselModalTitle').textContent='Edit Vessel';document.getElementById('vName').value=v.name||'';document.getElementById('vImo').value=v.imo||'';document.getElementById('vType').value=v.type||'Cargo';document.getElementById('vStatus').value=v.status||'active';document.getElementById('vPm').value=v.pm||'';document.getElementById('vDesc').value=v.desc||'';openModal('vesselModal');}

function saveVessel(){
  const name=document.getElementById('vName').value.trim(); if(!name){alert('Vessel name required');return;}
  if(editingVesselId){const v=state.vessels.find(x=>x.id===editingVesselId);if(v){v.name=name;v.imo=document.getElementById('vImo').value.trim();v.type=document.getElementById('vType').value;v.status=document.getElementById('vStatus').value;v.pm=document.getElementById('vPm').value.trim();v.desc=document.getElementById('vDesc').value.trim();}}
  else{const v={id:uid(),name,imo:document.getElementById('vImo').value.trim(),type:document.getElementById('vType').value,status:document.getElementById('vStatus').value,pm:document.getElementById('vPm').value.trim(),desc:document.getElementById('vDesc').value.trim(),tasks:[]};state.vessels.push(v);state.activeVesselId=v.id;}
  saveState();closeModal('vesselModal');render();showToast('Vessel saved ✓');
}

function removeVessel(id,e){e.stopPropagation();if(!confirm('Remove this vessel and all its tasks?'))return;state.vessels=state.vessels.filter(v=>v.id!==id);if(state.activeVesselId===id)state.activeVesselId=state.vessels[0]?.id||null;saveState();render();showToast('Vessel removed');}

// ══════════════════════════════════════════════════════
//  TASK CRUD
// ══════════════════════════════════════════════════════
let editingTaskId=null;

function openTaskModal(parentId){
  editingTaskId=null;
  document.getElementById('taskModalTitle').textContent=parentId?'Add Subtask':'Add Main Task';
  ['tName','tAssign','tAssignEmail','tNotes'].forEach(id=>document.getElementById(id).value='');
  document.getElementById('tStatus').value='notstarted'; document.getElementById('tPriority').value='medium';
  document.getElementById('tPct').value='0'; document.getElementById('tStart').value=''; document.getElementById('tEnd').value='';
  document.getElementById('tParentId').value=parentId||''; document.getElementById('tEditId').value='';
  document.getElementById('pctLockNote').textContent='';
  document.getElementById('tRecurring').checked=false;
  document.getElementById('recurringGroup').style.display=parentId?'none':'block';
  renderTaskStatusUpdatesPanel(null);
  openModal('taskModal');
}

function openEditTaskModal(taskId){
  const vessel=getActiveVessel();if(!vessel)return;
  const task=vessel.tasks.find(t=>t.id===taskId);if(!task)return;
  editingTaskId=taskId;
  document.getElementById('taskModalTitle').textContent='Edit Task';
  document.getElementById('tName').value=task.name||''; document.getElementById('tAssign').value=task.assignee||'';
  document.getElementById('tAssignEmail').value=task.assigneeEmail||'';
  document.getElementById('tStatus').value=task.status||'notstarted'; document.getElementById('tPriority').value=task.priority||'medium';
  document.getElementById('tPct').value=task.pct||0; document.getElementById('tStart').value=task.startDate||'';
  document.getElementById('tEnd').value=task.endDate||''; document.getElementById('tNotes').value=task.notes||'';
  document.getElementById('tParentId').value=task.parentId||''; document.getElementById('tEditId').value=taskId;
  document.getElementById('tRecurring').checked=!!task.recurring;
  document.getElementById('recurringGroup').style.display=task.parentId?'none':'block';
  const hasSubs=vessel.tasks.some(t=>t.parentId===taskId);
  const pf=document.getElementById('tPct'); pf.readOnly=hasSubs; pf.style.opacity=hasSubs?'0.5':'1';
  document.getElementById('pctLockNote').textContent=hasSubs?'(auto from subtasks)':'';
  renderTaskStatusUpdatesPanel(taskId);
  openModal('taskModal');
}

// ID of the task most recently created/updated by saveTask() — lets the
// repair-approval flow link to the exact task instead of "the last one".
let _lastSavedTaskId = null;
function saveTask(){
  _lastSavedTaskId = null;
  const name=document.getElementById('tName').value.trim(); if(!name){alert('Task name required');return false;}
  const vessel=getActiveVessel(); if(!vessel)return false;
  if(!vessel.tasks) vessel.tasks=[];
  const editId=document.getElementById('tEditId').value;
  const parentId=document.getElementById('tParentId').value;
  const prevTask = editId ? vessel.tasks.find(t=>t.id===editId) : null;
  const prevEmail = prevTask?.assigneeEmail || null;
  const prevAssignee = prevTask?.assignee || null;
  const newStatus = document.getElementById('tStatus').value;
  const data={
    name, assignee:document.getElementById('tAssign').value.trim(),
    assigneeEmail:document.getElementById('tAssignEmail').value.trim(),
    status:newStatus, priority:document.getElementById('tPriority').value,
    pct:+document.getElementById('tPct').value||0,
    startDate:document.getElementById('tStart').value, endDate:document.getElementById('tEnd').value,
    notes:document.getElementById('tNotes').value.trim(), parentId:parentId||null,
    recurring: parentId ? false : !!document.getElementById('tRecurring').checked,
    completedAt: newStatus==='complete' ? (prevTask && prevTask.status==='complete' && prevTask.completedAt ? prevTask.completedAt : new Date().toISOString()) : null
  };
  if(editId){const t=vessel.tasks.find(x=>x.id===editId);if(t)Object.assign(t,data);_lastSavedTaskId=editId;}
  else{const newId=uid();vessel.tasks.push({id:newId,...data,collapsed:false});_lastSavedTaskId=newId;}
  if(data.parentId) updateParentFromSubtasks(data.parentId);
  saveState(); closeModal('taskModal'); renderTasks(); renderStats(); refreshCompletedPanels();
  showToast('Task saved ✓');

  // Email triggers
  if(emailConfig.enabled && data.assigneeEmail){
    const isNew=!editId;
    const assigneeChanged=editId && (data.assigneeEmail!==prevEmail || data.assignee!==prevAssignee);
    if(emailConfig.alertAssign && (isNew || assigneeChanged)){
      sendTaskEmail('Task Assigned', data, vessel);
    }
  }
  return true;
}

function deleteTask(taskId){
  if(!confirm('Delete this task and all subtasks?'))return;
  const vessel=getActiveVessel();if(!vessel)return;
  const parentId=vessel.tasks.find(t=>t.id===taskId)?.parentId;
  vessel.tasks=vessel.tasks.filter(t=>t.id!==taskId&&t.parentId!==taskId);
  if(parentId) updateParentFromSubtasks(parentId);
  saveState(); renderTasks(); renderStats(); refreshCompletedPanels(); showToast('Task deleted');
}

function toggleTask(id){const vessel=getActiveVessel();if(!vessel)return;const t=vessel.tasks.find(x=>x.id===id);if(!t)return;t.collapsed=!t.collapsed;saveState();renderTasks();}

function toggleRecurringUI(){ /* reserved for future interval options */ }

function spawnNextRecurring(task, vessel) {
  if (!task.recurring) return;
  // Roll due date forward 1 month; also shift start date if set
  function addMonth(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    d.setMonth(d.getMonth() + 1);
    return d.toISOString().slice(0, 10);
  }
  const next = {
    id: uid(),
    name: task.name,
    assignee: task.assignee,
    assigneeEmail: task.assigneeEmail,
    status: 'notstarted',
    priority: task.priority,
    pct: 0,
    startDate: addMonth(task.startDate),
    endDate: addMonth(task.endDate),
    notes: task.notes,
    parentId: null,
    recurring: true,
    collapsed: false
  };
  // Insert right after the completed task
  const idx = vessel.tasks.findIndex(t => t.id === task.id);
  vessel.tasks.splice(idx + 1, 0, next);
  showToast('🔁 Next recurrence created — due ' + (next.endDate || 'no date'));
}

function cycleStatus(taskId){
  const order=['notstarted','inprogress','complete','onhold','atrisk'];
  const vessel=getActiveVessel();if(!vessel)return;
  const t=vessel.tasks.find(x=>x.id===taskId);if(!t)return;
  const prevStatus=t.status;
  t.status=order[(order.indexOf(t.status||'notstarted')+1)%order.length];
  if(t.status==='complete') t.pct=100;
  if(t.status==='notstarted') t.pct=0;
  if(t.status==='complete' && prevStatus!=='complete') t.completedAt=new Date().toISOString();
  if(t.status!=='complete') t.completedAt=null;
  if(t.parentId) updateParentFromSubtasks(t.parentId);
  if(t.status==='complete' && prevStatus!=='complete') spawnNextRecurring(t, vessel);
  saveState(); renderTasks(); renderStats(); refreshCompletedPanels();
  if(emailConfig.enabled && emailConfig.alertStatus && t.assigneeEmail && t.status!==prevStatus){
    sendTaskEmail('Status Update', t, vessel);
  }
}

function toggleCheck(id,el){
  const vessel=getActiveVessel();if(!vessel)return;
  const t=vessel.tasks.find(x=>x.id===id);if(!t)return;
  const wasComplete = t.status==='complete';
  if(el.checked){t.status='complete';t.pct=100;t.completedAt=new Date().toISOString();}else{t.status='notstarted';t.pct=0;t.completedAt=null;}
  if(t.parentId)updateParentFromSubtasks(t.parentId);
  if(el.checked && !wasComplete) spawnNextRecurring(t, vessel);
  saveState();renderTasks();renderStats();refreshCompletedPanels();
}

function cyclePriority(id){const o=['low','medium','high','critical'];const vessel=getActiveVessel();if(!vessel)return;const t=vessel.tasks.find(x=>x.id===id);if(!t)return;t.priority=o[(o.indexOf(t.priority||'low')+1)%o.length];saveState();renderTasks();}

// ══════════════════════════════════════════════════════
//  INLINE EDITING
// ══════════════════════════════════════════════════════
function inlineEdit(cell,id,field){
  const vessel=getActiveVessel();if(!vessel)return;
  const t=vessel.tasks.find(x=>x.id===id);if(!t)return;
  if(field==='notes'){
    const ta=document.createElement('textarea'); ta.className='cell-edit';
    ta.value=t[field]||''; ta.rows=3; ta.style.cssText='width:100%;resize:vertical;min-height:60px;font-family:inherit;font-size:12px;';
    cell.innerHTML='';cell.appendChild(ta);ta.focus();
    const commit=()=>{t[field]=ta.value;saveState();renderTasks();renderStats();};
    ta.addEventListener('blur',commit);
    ta.addEventListener('keydown',e=>{if(e.key==='Escape')renderTasks();});
    return;
  }
  const inp=document.createElement('input'); inp.className='cell-edit';
  if(field==='startDate'||field==='endDate')inp.type='date';
  inp.value=t[field]||''; cell.innerHTML='';cell.appendChild(inp);inp.focus();
  const commit=()=>{t[field]=inp.value;saveState();renderTasks();renderStats();};
  inp.addEventListener('blur',commit);
  inp.addEventListener('keydown',e=>{if(e.key==='Enter')inp.blur();if(e.key==='Escape')renderTasks();});
}

function inlineEditPct(cell,id){
  const vessel=getActiveVessel();if(!vessel)return;
  const t=vessel.tasks.find(x=>x.id===id);if(!t)return;
  if(vessel.tasks.some(s=>s.parentId===id)){showToast('Progress auto-calculated from subtasks');return;}
  const inp=document.createElement('input');inp.className='cell-edit';inp.type='number';inp.min='0';inp.max='100';
  inp.value=t.pct||0;inp.style.width='60px';cell.innerHTML='';cell.appendChild(inp);inp.focus();inp.select();
  inp.addEventListener('blur',()=>{t.pct=Math.min(100,Math.max(0,+inp.value||0));if(t.pct===100)t.status='complete';if(t.parentId)updateParentFromSubtasks(t.parentId);saveState();renderTasks();renderStats();});
  inp.addEventListener('keydown',e=>{if(e.key==='Enter')inp.blur();});
}

// ══════════════════════════════════════════════════════
//  STATS REFRESH
// ══════════════════════════════════════════════════════
function renderStats(){
  const vessel=getActiveVessel();if(!vessel)return;
  const at=vessel.tasks||[], pt=at.filter(t=>!t.parentId);
  const done=at.filter(t=>t.status==='complete').length, inp=at.filter(t=>t.status==='inprogress').length, risk=at.filter(t=>t.status==='atrisk').length;
  const avg=pt.length?Math.round(pt.reduce((s,t)=>s+(+t.pct||0),0)/pt.length):0;
  const sb=document.querySelector('.stats-bar');
  if(sb)sb.innerHTML=`<div class="stat-item"><span class="stat-num">${at.length}</span><span class="stat-label">Total Tasks</span></div><div class="stat-item"><span class="stat-num">${done}</span><span class="stat-label">Complete</span></div><div class="stat-item"><span class="stat-num">${inp}</span><span class="stat-label">In Progress</span></div><div class="stat-item" style="${risk?'color:var(--red)':''}"><span class="stat-num" style="${risk?'color:var(--red)':''}">${risk}</span><span class="stat-label">At Risk</span></div><div class="stat-item"><span class="stat-num">${avg}%</span><span class="stat-label">Progress</span></div>`;
  const fill=document.querySelector('.overall-fill'), num=document.querySelector('.overall-pct-num');
  if(fill)fill.style.width=avg+'%'; if(num)num.textContent=avg+'%';
}

function expandAll(){const vessel=getActiveVessel();if(!vessel)return;vessel.tasks.forEach(t=>{if(!t.parentId)t.collapsed=false;});saveState();renderTasks();}
function collapseAll(){const vessel=getActiveVessel();if(!vessel)return;vessel.tasks.forEach(t=>{if(!t.parentId)t.collapsed=true;});saveState();renderTasks();}
function filterTasks(val){renderTasks(val.trim()||null);}

// ══════════════════════════════════════════════════════
//  EXPORT / IMPORT
// ══════════════════════════════════════════════════════

// ── Legacy JSON (kept for internal backup use) ────────
function exportData(){const blob=new Blob([JSON.stringify(state,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='vesseltrack_backup_'+new Date().toISOString().slice(0,10)+'.json';a.click();}
function importData(){document.getElementById('importFile').click();}
function handleImport(e){const file=e.target.files[0];if(!file)return;const reader=new FileReader();reader.onload=ev=>{try{const data=JSON.parse(ev.target.result);if(!data.vessels)throw new Error('Invalid format');if(confirm('Replace current data?')){state=data;saveState();render();showToast('Imported ✓');}}catch(err){alert('Invalid file: '+err.message);}};reader.readAsText(file);e.target.value='';}

// ── EXPORT AS EXCEL ───────────────────────────────────
function exportAsExcel() {
  if (!window.XLSX) { showToast('Excel library not loaded yet, please try again.'); return; }
  const wb = XLSX.utils.book_new();
  const today = new Date().toISOString().slice(0,10);

  // ── Sheet 1: Vessels ──
  const vesselRows = [['Vessel Name','IMO / Registration','Vessel Type','Status','Project Manager','Description']];
  (state.vessels||[]).forEach(v => {
    vesselRows.push([v.name||'', v.imo||'', v.type||'', v.status||'', v.pm||'', v.desc||'']);
  });
  const wsVessels = XLSX.utils.aoa_to_sheet(vesselRows);
  wsVessels['!cols'] = [{wch:24},{wch:18},{wch:16},{wch:12},{wch:20},{wch:36}];
  XLSX.utils.book_append_sheet(wb, wsVessels, 'Vessels');

  // ── Sheet 2: Tasks ──
  const taskRows = [['Vessel Name','Task Name','Parent Task','Assigned To','Assignee Email','Status','Priority','% Complete','Start Date','End Date','Notes','Recurring']];
  (state.vessels||[]).forEach(v => {
    (v.tasks||[]).forEach(t => {
      const parent = t.parentId ? (v.tasks.find(x=>x.id===t.parentId)||{}).name||'' : '';
      taskRows.push([
        v.name||'', t.name||'', parent, t.assignee||'', t.assigneeEmail||'',
        t.status||'notstarted', t.priority||'medium', t.pct||0,
        t.startDate||'', t.endDate||'', t.notes||'', t.recurring?'Yes':'No'
      ]);
    });
  });
  const wsTasks = XLSX.utils.aoa_to_sheet(taskRows);
  wsTasks['!cols'] = [{wch:20},{wch:36},{wch:28},{wch:18},{wch:28},{wch:14},{wch:10},{wch:10},{wch:12},{wch:12},{wch:36},{wch:10}];
  XLSX.utils.book_append_sheet(wb, wsTasks, 'Tasks');

  // ── Sheet 3: Certificates ──
  const certRows = [['Vessel Name','Certificate / Audit Name','Issuing Authority','Certificate Type','Issue Date','Expiry Date','Last Survey Date','Notes']];
  (state.certificates||[]).forEach(c => {
    certRows.push([
      c.vesselName||'', c.certName||'', c.issuingAuthority||'',
      c.certType||'range', c.issueDate||'', c.expiryDate||'',
      c.lastSurveyDate||'', c.notes||''
    ]);
  });
  const wsCerts = XLSX.utils.aoa_to_sheet(certRows);
  wsCerts['!cols'] = [{wch:20},{wch:36},{wch:28},{wch:10},{wch:12},{wch:12},{wch:16},{wch:40}];
  XLSX.utils.book_append_sheet(wb, wsCerts, 'Certificates');

  // ── Sheet 4: Audit Findings ──
  const auditRows = [['Vessel Name','Audit Source','Finding / Observation','Category','Date Raised','Recommended Close-Out Evidence','Root Cause','Corrective Action','Responsible','Target Date','Status','Date Closed','Comments / Evidence of Closure']];
  (state.auditFindings||[]).forEach(f => {
    auditRows.push([
      f.vesselName||'', f.source||'', f.findingText||'', f.category||'', f.dateRaised||'',
      f.recommendedEvidence||'', f.rootCause||'', f.correctiveAction||'', f.responsible||'',
      f.targetDate||'', AUDIT_STATUS_LABELS[calcAuditStatus(f).displayStatus]||f.status||'',
      f.dateClosed||'', f.comments||''
    ]);
  });
  const wsAudit = XLSX.utils.aoa_to_sheet(auditRows);
  wsAudit['!cols'] = [{wch:20},{wch:22},{wch:40},{wch:20},{wch:12},{wch:40},{wch:30},{wch:30},{wch:20},{wch:12},{wch:16},{wch:12},{wch:40}];
  XLSX.utils.book_append_sheet(wb, wsAudit, 'Audit Findings');

  XLSX.writeFile(wb, 'VesselTrack_Export_'+today+'.xlsx');
  closeModal('exportModal');
  showToast('📊 Excel export downloaded ✓');
}

// ── EXPORT AS PDF ─────────────────────────────────────
function exportAsPDF() {
  const today = new Date().toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'});
  const vessels = state.vessels||[];
  const certs = state.certificates||[];
  const auditFindings = state.auditFindings||[];

  // Status/priority label helpers
  const SL = {notstarted:'Not Started',inprogress:'In Progress',complete:'Complete',onhold:'On Hold',atrisk:'At Risk'};
  const PL = {low:'Low',medium:'Medium',high:'High',critical:'Critical'};
  const CL = {compliant:'Compliant',window_open:'Window Open',overdue:'Overdue'};
  const CT = {range:'Range',renewal:'Renewal',fixed:'Fixed'};

  // Build cert status for display
  function certStatusLabel(c) {
    const r = calcCertWindows(c);
    return CL[r.status]||r.status;
  }

  let html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
  <title>VesselTrack Report</title>
  <style>
    *{box-sizing:border-box;margin:0;padding:0;}
    body{font-family:Arial,sans-serif;font-size:11px;color:#111;background:#fff;padding:32px;}
    h1{font-size:22px;letter-spacing:2px;color:#00a896;margin-bottom:4px;}
    .subtitle{font-size:12px;color:#6b7280;margin-bottom:28px;}
    h2{font-size:14px;color:#111;margin:24px 0 8px;padding-bottom:5px;border-bottom:2px solid #00a896;letter-spacing:1px;}
    h3{font-size:12px;color:#374151;margin:16px 0 6px;font-weight:700;}
    table{width:100%;border-collapse:collapse;margin-bottom:12px;font-size:10px;}
    th{background:#f3f4f6;padding:5px 8px;text-align:left;font-weight:700;border:1px solid #e5e7eb;font-size:9px;text-transform:uppercase;letter-spacing:.04em;color:#6b7280;}
    td{padding:5px 8px;border:1px solid #e5e7eb;vertical-align:top;}
    tr:nth-child(even) td{background:#f9fafb;}
    .badge{display:inline-block;padding:1px 7px;border-radius:10px;font-size:9px;font-weight:700;}
    .b-complete{background:#dcfce7;color:#15803d;}
    .b-inprogress{background:#dbeafe;color:#1d4ed8;}
    .b-notstarted{background:#f3f4f6;color:#6b7280;}
    .b-onhold{background:#fef3c7;color:#b45309;}
    .b-atrisk{background:#fee2e2;color:#dc2626;}
    .b-compliant{background:#dcfce7;color:#15803d;}
    .b-window_open{background:#fef3c7;color:#b45309;}
    .b-overdue{background:#fee2e2;color:#dc2626;}
    .b-open{background:#dbeafe;color:#1d4ed8;}
    .b-cap_issued{background:#fef3c7;color:#b45309;}
    .b-evidence_pending{background:#fef3c7;color:#b45309;}
    .b-closed{background:#dcfce7;color:#15803d;}
    .b-high{color:#dc2626;font-weight:700;}
    .b-critical{color:#9f1239;font-weight:700;}
    .b-medium{color:#b45309;}
    .b-low{color:#15803d;}
    .kpi-row{display:flex;gap:12px;margin-bottom:20px;}
    .kpi{flex:1;background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:10px 14px;}
    .kpi-val{font-size:22px;font-weight:700;color:#00a896;}
    .kpi-lbl{font-size:9px;color:#6b7280;text-transform:uppercase;letter-spacing:.06em;margin-top:2px;}
    .page-break{page-break-before:always;}
    .footer{margin-top:32px;padding-top:10px;border-top:1px solid #e5e7eb;font-size:9px;color:#9ca3af;display:flex;justify-content:space-between;}
  </style></head><body>`;

  // Header
  html += `<h1>⚓ VesselTrack — Fleet Report</h1><div class="subtitle">Generated: ${today} &nbsp;·&nbsp; ${vessels.length} vessel${vessels.length!==1?'s':''} &nbsp;·&nbsp; ${certs.length} certificate${certs.length!==1?'s':''} &nbsp;·&nbsp; ${auditFindings.length} audit finding${auditFindings.length!==1?'s':''}</div>`;

  // KPIs
  const allTasks = vessels.flatMap(v=>v.tasks||[]);
  const totalTasks = allTasks.length;
  const completeTasks = allTasks.filter(t=>t.status==='complete').length;
  const atRisk = allTasks.filter(t=>t.status==='atrisk').length;
  const overdueCerts = certs.filter(c=>calcCertWindows(c).status==='overdue').length;
  const openFindings = auditFindings.filter(f=>calcAuditStatus(f).displayStatus!=='closed').length;
  html += `<div class="kpi-row">
    <div class="kpi"><div class="kpi-val">${vessels.length}</div><div class="kpi-lbl">Vessels</div></div>
    <div class="kpi"><div class="kpi-val">${totalTasks}</div><div class="kpi-lbl">Total Tasks</div></div>
    <div class="kpi"><div class="kpi-val">${completeTasks}</div><div class="kpi-lbl">Complete</div></div>
    <div class="kpi"><div class="kpi-val" style="color:${atRisk?'#dc2626':'#00a896'}">${atRisk}</div><div class="kpi-lbl">At Risk</div></div>
    <div class="kpi"><div class="kpi-val" style="color:${overdueCerts?'#dc2626':'#00a896'}">${overdueCerts}</div><div class="kpi-lbl">Certs Overdue</div></div>
    <div class="kpi"><div class="kpi-val" style="color:${openFindings?'#dc2626':'#00a896'}">${openFindings}</div><div class="kpi-lbl">Findings Open</div></div>
  </div>`;

  // Vessels & Tasks
  html += `<h2>VESSELS &amp; TASKS</h2>`;
  if (!vessels.length) { html += `<p style="color:#9ca3af;font-style:italic;">No vessels recorded.</p>`; }
  vessels.forEach(v => {
    const tasks = v.tasks||[];
    const parentTasks = tasks.filter(t=>!t.parentId);
    const done = tasks.filter(t=>t.status==='complete').length;
    const pct = tasks.length ? Math.round(tasks.reduce((s,t)=>s+(+t.pct||0),0)/tasks.length) : 0;
    html += `<h3>🚢 ${v.name||'Unnamed'} &nbsp;<span style="font-weight:400;color:#6b7280;font-size:10px;">${v.type||''} &nbsp;·&nbsp; ${v.imo||''} &nbsp;·&nbsp; ${done}/${tasks.length} tasks complete &nbsp;·&nbsp; ${pct}% overall</span></h3>`;
    if (!parentTasks.length) { html += `<p style="color:#9ca3af;font-style:italic;margin-bottom:10px;">No tasks.</p>`; return; }
    html += `<table><thead><tr><th>Task</th><th>Assigned To</th><th>Status</th><th>Priority</th><th>%</th><th>Start</th><th>Due</th><th>Notes</th></tr></thead><tbody>`;
    parentTasks.forEach(t => {
      const sub = tasks.filter(x=>x.parentId===t.id);
      html += `<tr><td><strong>${t.name||''}</strong></td><td>${t.assignee||'—'}</td><td><span class="badge b-${t.status||'notstarted'}">${SL[t.status]||t.status}</span></td><td class="b-${t.priority||'medium'}">${PL[t.priority]||t.priority}</td><td>${t.pct||0}%</td><td>${t.startDate||'—'}</td><td>${t.endDate||'—'}</td><td>${t.notes||''}</td></tr>`;
      sub.forEach(s => {
        html += `<tr><td style="padding-left:20px;color:#4b5563;">↳ ${s.name||''}</td><td>${s.assignee||'—'}</td><td><span class="badge b-${s.status||'notstarted'}">${SL[s.status]||s.status}</span></td><td class="b-${s.priority||'medium'}">${PL[s.priority]||s.priority}</td><td>${s.pct||0}%</td><td>${s.startDate||'—'}</td><td>${s.endDate||'—'}</td><td>${s.notes||''}</td></tr>`;
      });
    });
    html += `</tbody></table>`;
  });

  // Certificates
  html += `<div class="page-break"></div><h2>CERTIFICATES &amp; AUDITS</h2>`;
  if (!certs.length) { html += `<p style="color:#9ca3af;font-style:italic;">No certificates recorded.</p>`; }
  else {
    html += `<table><thead><tr><th>Vessel</th><th>Certificate / Audit</th><th>Authority</th><th>Type</th><th>Issue Date</th><th>Expiry Date</th><th>Last Survey</th><th>Status</th><th>Notes</th></tr></thead><tbody>`;
    certs.forEach(c => {
      const st = calcCertWindows(c).status;
      html += `<tr><td>${c.vesselName||''}</td><td>${c.certName||''}</td><td>${c.issuingAuthority||''}</td><td>${CT[c.certType]||c.certType}</td><td>${c.issueDate||'—'}</td><td>${c.expiryDate||'—'}</td><td>${c.lastSurveyDate||'—'}</td><td><span class="badge b-${st}">${CL[st]||st}</span></td><td>${c.notes||''}</td></tr>`;
    });
    html += `</tbody></table>`;
  }

  // Audit Findings
  html += `<div class="page-break"></div><h2>AUDIT FINDINGS</h2>`;
  if (!auditFindings.length) { html += `<p style="color:#9ca3af;font-style:italic;">No audit findings recorded.</p>`; }
  else {
    html += `<table><thead><tr><th>Vessel</th><th>Finding / Observation</th><th>Source</th><th>Date Raised</th><th>Target Date</th><th>Status</th><th>Root Cause</th><th>Corrective Action</th><th>Comments</th></tr></thead><tbody>`;
    auditFindings.forEach(f => {
      const st = calcAuditStatus(f).displayStatus;
      html += `<tr><td>${f.vesselName||''}</td><td>${f.findingText||''}</td><td>${f.source||''}</td><td>${f.dateRaised||'—'}</td><td>${f.targetDate||'—'}</td><td><span class="badge b-${st}">${AUDIT_STATUS_LABELS[st]||st}</span></td><td>${f.rootCause||''}</td><td>${f.correctiveAction||''}</td><td>${f.comments||''}</td></tr>`;
    });
    html += `</tbody></table>`;
  }

  html += `<div class="footer"><span>VesselTrack — Fleet Project Management</span><span>Exported ${today}</span></div>`;
  html += `</body></html>`;

  const win = window.open('','_blank','width=1100,height=800');
  win.document.write(html);
  win.document.close();
  win.focus();
  setTimeout(()=>{ win.print(); }, 600);
  closeModal('exportModal');
  showToast('📄 PDF report opened — use Print → Save as PDF');
}

// ── DOWNLOAD IMPORT TEMPLATE ──────────────────────────
function downloadImportTemplate() {
  if (!window.XLSX) { showToast('Excel library not loaded yet, please try again.'); return; }
  const wb = XLSX.utils.book_new();

  // ── Vessels sheet ──
  const vesselData = [
    ['Vessel Name','IMO / Registration','Vessel Type','Status','Project Manager','Description'],
    ['MV Example Ship','IMO 1234567','Cargo','active','John Smith','Example vessel — replace or delete this row'],
  ];
  const wsV = XLSX.utils.aoa_to_sheet(vesselData);
  wsV['!cols'] = [{wch:24},{wch:18},{wch:16},{wch:12},{wch:20},{wch:40}];
  // Add a notes row with allowed values
  wsV['A3'] = {v:'— Vessel Type options: Cargo, Tanker, Container, Bulk Carrier, RORO, Tug, Passenger, Offshore, Other',t:'s'};
  wsV['A4'] = {v:'— Status options: active, hold, done',t:'s'};
  XLSX.utils.book_append_sheet(wb, wsV, 'Vessels');

  // ── Tasks sheet ──
  const taskData = [
    ['Vessel Name','Task Name','Parent Task Name','Assigned To','Assignee Email','Status','Priority','% Complete','Start Date (YYYY-MM-DD)','End Date (YYYY-MM-DD)','Notes','Recurring (Yes/No)'],
    ['MV Example Ship','Main Engine Overhaul','','John Smith','john@example.com','inprogress','high',50,'2025-01-15','2025-03-01','Annual overhaul','No'],
    ['MV Example Ship','Replace Cylinder Liners','Main Engine Overhaul','Jane Doe','jane@example.com','notstarted','medium',0,'2025-02-01','2025-02-15','','No'],
  ];
  const wsT = XLSX.utils.aoa_to_sheet(taskData);
  wsT['!cols'] = [{wch:20},{wch:36},{wch:28},{wch:18},{wch:28},{wch:14},{wch:10},{wch:10},{wch:22},{wch:22},{wch:36},{wch:14}];
  wsT['A4'] = {v:'— Status options: notstarted, inprogress, complete, onhold, atrisk',t:'s'};
  wsT['A5'] = {v:'— Priority options: low, medium, high, critical',t:'s'};
  wsT['A6'] = {v:'— Parent Task Name must exactly match a Task Name in this sheet (leave blank for top-level tasks)',t:'s'};
  XLSX.utils.book_append_sheet(wb, wsT, 'Tasks');

  // ── Certificates sheet ──
  const certData = [
    ['Vessel Name','Certificate / Audit Name','Issuing Authority','Certificate Type','Issue Date (YYYY-MM-DD)','Expiry Date (YYYY-MM-DD)','Last Survey Date (YYYY-MM-DD)','Notes'],
    ['MV Example Ship','Load Line Certificate','Flag State','range','2022-06-01','2027-06-01','2024-05-15','Annual endorsement completed'],
    ['MV Example Ship','Safety Management Certificate (SMC)','ABS (American Bureau of Shipping)','renewal','2020-01-10','2025-01-10','2024-10-05','Renewal survey scheduled'],
  ];
  const wsC = XLSX.utils.aoa_to_sheet(certData);
  wsC['!cols'] = [{wch:20},{wch:36},{wch:30},{wch:10},{wch:24},{wch:24},{wch:26},{wch:40}];
  wsC['A4'] = {v:'— Certificate Type options: range (Annual/Intermediate ±3mo window), renewal (Renewal survey -3mo window), fixed (Hard expiry date)',t:'s'};
  XLSX.utils.book_append_sheet(wb, wsC, 'Certificates');

  XLSX.writeFile(wb, 'VesselTrack_Import_Template.xlsx');
  showToast('📥 Template downloaded ✓');
}

// ── HANDLE EXCEL IMPORT ───────────────────────────────
function handleExcelImport(e) {
  const file = e.target.files[0];
  if (!file) return;
  e.target.value = '';

  if (!window.XLSX) { showToast('Excel library not loaded, please try again.'); return; }

  const reader = new FileReader();
  reader.onload = function(ev) {
    try {
      const wb = XLSX.read(ev.target.result, {type:'binary'});

      // ── Parse Vessels ──
      const wsV = wb.Sheets['Vessels'];
      if (!wsV) throw new Error('Missing "Vessels" sheet. Please use the official template.');
      const vesselRows = XLSX.utils.sheet_to_json(wsV, {defval:''});

      // ── Parse Tasks ──
      const wsT = wb.Sheets['Tasks'];
      if (!wsT) throw new Error('Missing "Tasks" sheet. Please use the official template.');
      const taskRows = XLSX.utils.sheet_to_json(wsT, {defval:''});

      // ── Parse Certificates ──
      const wsC = wb.Sheets['Certificates'];
      if (!wsC) throw new Error('Missing "Certificates" sheet. Please use the official template.');
      const certRows = XLSX.utils.sheet_to_json(wsC, {defval:''});

      // Validate we got at least some real data rows (skip comment rows)
      const isCommentRow = r => String(Object.values(r)[0]||'').startsWith('—');
      const realVessels = vesselRows.filter(r=>!isCommentRow(r)&&r['Vessel Name']);
      const realTasks   = taskRows.filter(r=>!isCommentRow(r)&&r['Task Name']);
      const realCerts   = certRows.filter(r=>!isCommentRow(r)&&r['Certificate / Audit Name']);

      if (!realVessels.length && !realTasks.length && !realCerts.length) {
        throw new Error('No data rows found. Please fill in at least one row and remove the example data.');
      }

      // Backup prompt
      const backupFirst = confirm(
        `Ready to import:\n• ${realVessels.length} vessel(s)\n• ${realTasks.length} task(s)\n• ${realCerts.length} certificate(s)\n\nYour existing data will be backed up as a JSON file first. Continue?`
      );
      if (!backupFirst) return;

      // Auto-backup current data
      const backupBlob = new Blob([JSON.stringify(state,null,2)],{type:'application/json'});
      const bk = document.createElement('a');
      bk.href = URL.createObjectURL(backupBlob);
      bk.download = 'vesseltrack_backup_'+new Date().toISOString().slice(0,10)+'.json';
      bk.click();

      // ── Build vessels map ──
      const vesselMap = {};
      (state.vessels||[]).forEach(v => { vesselMap[v.name.toLowerCase()] = v; });

      // Merge / create vessels
      realVessels.forEach(r => {
        const name = String(r['Vessel Name']||'').trim();
        if (!name) return;
        const key = name.toLowerCase();
        const statusRaw = String(r['Status']||'active').trim().toLowerCase();
        const status = ['active','hold','done'].includes(statusRaw) ? statusRaw : 'active';
        if (vesselMap[key]) {
          // Update existing vessel fields (non-destructive: keep tasks)
          Object.assign(vesselMap[key], {
            imo:  String(r['IMO / Registration']||vesselMap[key].imo||'').trim(),
            type: String(r['Vessel Type']||vesselMap[key].type||'Cargo').trim(),
            status, pm: String(r['Project Manager']||vesselMap[key].pm||'').trim(),
            desc: String(r['Description']||vesselMap[key].desc||'').trim()
          });
        } else {
          const v = { id:uid(), name, imo:String(r['IMO / Registration']||'').trim(), type:String(r['Vessel Type']||'Cargo').trim(), status, pm:String(r['Project Manager']||'').trim(), desc:String(r['Description']||'').trim(), tasks:[] };
          state.vessels.push(v);
          vesselMap[key] = v;
        }
      });

      // ── Import tasks ──
      // Build name→id map for parent resolution (within each vessel)
      realTasks.forEach(r => {
        const vname = String(r['Vessel Name']||'').trim().toLowerCase();
        const vessel = vesselMap[vname];
        if (!vessel) return; // skip tasks for unknown vessels

        const parentName = String(r['Parent Task Name']||'').trim().toLowerCase();
        let parentId = null;
        if (parentName) {
          const parentTask = (vessel.tasks||[]).find(t=>t.name.toLowerCase()===parentName);
          if (parentTask) parentId = parentTask.id;
        }

        const statusRaw = String(r['Status']||'notstarted').trim().toLowerCase();
        const status = ['notstarted','inprogress','complete','onhold','atrisk'].includes(statusRaw) ? statusRaw : 'notstarted';
        const priorityRaw = String(r['Priority']||'medium').trim().toLowerCase();
        const priority = ['low','medium','high','critical'].includes(priorityRaw) ? priorityRaw : 'medium';
        const pct = Math.min(100, Math.max(0, parseInt(r['% Complete'])||0));
        const recurring = String(r['Recurring (Yes/No)']||'').trim().toLowerCase() === 'yes';

        vessel.tasks.push({
          id: uid(), name: String(r['Task Name']||'').trim(), parentId,
          assignee: String(r['Assigned To']||'').trim(),
          assigneeEmail: String(r['Assignee Email']||'').trim(),
          status, priority, pct,
          startDate: String(r['Start Date (YYYY-MM-DD)']||r['Start Date']||'').trim(),
          endDate:   String(r['End Date (YYYY-MM-DD)']||r['End Date']||'').trim(),
          notes:     String(r['Notes']||'').trim(),
          recurring, collapsed: false
        });
      });

      // ── Import certificates (merge by vessel+certName) ──
      if (!state.certificates) state.certificates = [];
      realCerts.forEach(r => {
        const vname = String(r['Vessel Name']||'').trim();
        const cname = String(r['Certificate / Audit Name']||'').trim();
        if (!vname || !cname) return;

        const typeRaw = String(r['Certificate Type']||'range').trim().toLowerCase();
        const certType = ['range','renewal','fixed'].includes(typeRaw) ? typeRaw : 'range';

        const existing = state.certificates.find(c=>c.vesselName.toLowerCase()===vname.toLowerCase()&&c.certName.toLowerCase()===cname.toLowerCase());
        const record = {
          id: existing?.id || uid(),
          vesselName: vname, certName: cname,
          issuingAuthority: String(r['Issuing Authority']||'').trim(),
          certType,
          issueDate:      String(r['Issue Date (YYYY-MM-DD)']||r['Issue Date']||'').trim(),
          expiryDate:     String(r['Expiry Date (YYYY-MM-DD)']||r['Expiry Date']||'').trim(),
          lastSurveyDate: String(r['Last Survey Date (YYYY-MM-DD)']||r['Last Survey Date']||'').trim(),
          notes: String(r['Notes']||'').trim()
        };
        if (existing) { Object.assign(existing, record); }
        else { state.certificates.push(record); }
      });

      saveState();
      render();
      closeModal('importModal');
      showToast(`✅ Imported ${realVessels.length} vessels, ${realTasks.length} tasks, ${realCerts.length} certs`);

    } catch(err) {
      alert('Import failed: ' + err.message);
    }
  };
  reader.readAsBinaryString(file);
}

// ══════════════════════════════════════════════════════
//  MODAL
// ══════════════════════════════════════════════════════
function openModal(id){document.getElementById(id).classList.add('open');}
function closeModal(id){document.getElementById(id).classList.remove('open');}
document.querySelectorAll('.modal-overlay').forEach(m=>{m.addEventListener('click',e=>{if(e.target===m)closeModal(m.id);});});

// ══════════════════════════════════════════════════════
//  TOAST
// ══════════════════════════════════════════════════════
function showToast(msg){const t=document.getElementById('toast');t.textContent=msg;t.classList.add('show');setTimeout(()=>t.classList.remove('show'),2800);}

// ══════════════════════════════════════════════════════
//  UTILS
// ══════════════════════════════════════════════════════
function escHtml(s){return(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}

// ══════════════════════════════════════════════════════
//  KEYBOARD
// ══════════════════════════════════════════════════════
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'){['vesselModal','taskModal','syncModal','emailModal','certModal','auditModal','exportModal','importModal'].forEach(closeModal);closeRepairForm();}
  if((e.ctrlKey||e.metaKey)&&e.key==='n'&&!e.shiftKey){e.preventDefault();openTaskModal(null);}
  if((e.ctrlKey||e.metaKey)&&e.key==='s'){e.preventDefault();saveState();showToast('Saved ✓');}
});

// ══════════════════════════════════════════════════════
//  INIT
// ══════════════════════════════════════════════════════
// REPAIR MODULE - EARLY DECLARATIONS (must be before loadSyncConfig)
// Full implementation follows after Certificate module below.

let _knownRepairIds = new Set();
let repairFilter = { status: 'open', priority: null, search: '' };
// Tracks which repair detail rows are expanded so re-renders (e.g. after adding
// a status update) don't collapse the panel the user is actively working in.
let _openRepairDetailIds = new Set();

function showRepairToast(msg, variant) {
  var t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg;
  t.className = 'toast' + (variant ? ' toast-'+variant : '');
  t.classList.add('show');
  setTimeout(function(){ t.className = 'toast'; }, 3500);
}

function updateRepairBadge() {
  var pending = (state.repairRequests || []).filter(function(r){ return r.status === 'pending'; }).length;
  var navR = document.getElementById('navRepairs');
  if (navR && typeof unreadVesselNotes === 'function') {
    var unread = (state.repairRequests || []).filter(function(r){ return unreadVesselNotes(r) > 0; }).length;
    navR.classList.toggle('has-unread-notes', unread > 0);
    navR.title = unread ? unread + ' request(s) with new messages from vessels' : '';
  }
  var badge = document.getElementById('repairBadge');
  if (!badge) return;
  if (pending > 0) { badge.textContent = pending; badge.style.display = 'inline-flex'; }
  else { badge.style.display = 'none'; }
}

function playRepairChime(priority) {
  try {
    var ctx = new (window.AudioContext || window.webkitAudioContext)();
    var notes = (priority === 'critical') ? [880, 1100, 880] : [660, 880];
    var t2 = ctx.currentTime;
    notes.forEach(function(freq, i) {
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.connect(gain); gain.connect(ctx.destination);
      osc.type = 'sine'; osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, t2 + i*0.15);
      gain.gain.linearRampToValueAtTime(0.18, t2 + i*0.15 + 0.04);
      gain.gain.linearRampToValueAtTime(0, t2 + i*0.15 + 0.22);
      osc.start(t2 + i*0.15); osc.stop(t2 + i*0.15 + 0.25);
    });
  } catch(e) {}
}

function generateTrackingId(req) {
  if (req.trackingId) return req.trackingId;
  var base = req.submittedAt ? Math.floor(req.submittedAt / 1000) % 9000 + 1000 : Math.floor(Math.random()*9000)+1000;
  return 'REP-' + base;
}

// initRepairsListener() — see the Repair Request module below (fleet_repairs/ live listener).

loadState();
loadSyncConfig();
loadEmailConfig();

// ══════════════════════════════════════════════════════
//  CERTIFICATE & AUDIT TRACKER — FULL MODULE
// ══════════════════════════════════════════════════════

/* ── Data Schema (stored in state.certificates) ──────
  {
    id:             string  (uid)
    vesselName:     string  (free text, matched to vessel tabs)
    certName:       string  (e.g. "Load Line Certificate")
    issuingAuthority: string
    certType:       'range' | 'renewal' | 'fixed'
                      range   = ±3 mo window around anniversary each year
                      renewal = -3 mo window before expiry (renewal survey)
                      fixed   = hard expiry date, no window
    issueDate:      'YYYY-MM-DD'
    expiryDate:     'YYYY-MM-DD'
    lastSurveyDate: 'YYYY-MM-DD' | ''
    notes:          string

    COMPUTED (not stored — recalculated on every render):
    anniversaryDate  MM-DD string, derived from expiryDate day/month
    windowOpen       Date
    windowClose      Date
    status           'compliant' | 'window_open' | 'overdue'
    daysToAction     number (negative = overdue)
  }
──────────────────────────────────────────────────────── */

// ── Cert status filter state ──────────────────────────
let certStatusFilter = 'all';

// ── Seed sample data on first load ───────────────────
function initCertState() {
  if (!state.certificates) {
    // Seed with realistic demo data so the view isn't empty
    const today = new Date();
    const fmt = d => d.toISOString().slice(0,10);
    const add = (d, days) => { const x=new Date(d); x.setDate(x.getDate()+days); return x; };
    const addM = (d, m) => { const x=new Date(d); x.setMonth(x.getMonth()+m); return x; };

    // Use first vessel name if one exists, else generic names
    const v1 = state.vessels[0]?.name || 'MV Atlantic Star';
    const v2 = state.vessels[1]?.name || 'MT Gulf Runner';

    state.certificates = [
      {
        id: uid(), vesselName: v1,
        certName: 'Load Line Certificate',
        issuingAuthority: 'ABS (American Bureau of Shipping)',
        certType: 'range',
        issueDate: fmt(addM(today, -36)),
        expiryDate: fmt(addM(today, 24)),
        lastSurveyDate: fmt(addM(today, -13)),
        notes: 'Annual endorsement due'
      },
      {
        id: uid(), vesselName: v1,
        certName: 'Safety Management Certificate (SMC)',
        issuingAuthority: 'Flag State',
        certType: 'range',
        issueDate: fmt(addM(today, -48)),
        expiryDate: fmt(addM(today, 12)),
        lastSurveyDate: '',
        notes: 'Intermediate survey pending'
      },
      {
        id: uid(), vesselName: v1,
        certName: 'ISSC (Ship Security Certificate)',
        issuingAuthority: 'Flag State',
        certType: 'renewal',
        issueDate: fmt(addM(today, -57)),
        expiryDate: fmt(addM(today, 3)),
        lastSurveyDate: '',
        notes: 'Renewal survey must be scheduled'
      },
      {
        id: uid(), vesselName: v1,
        certName: 'Local Safety Certificate',
        issuingAuthority: 'Ministry of National Security',
        certType: 'fixed',
        issueDate: fmt(addM(today, -10)),
        expiryDate: fmt(addM(today, 2)),
        lastSurveyDate: '',
        notes: 'Trinidad & Tobago coastal waters'
      },
      {
        id: uid(), vesselName: v1,
        certName: 'Cargo Ship Safety Equipment Certificate',
        issuingAuthority: 'ABS (American Bureau of Shipping)',
        certType: 'range',
        issueDate: fmt(addM(today, -60)),
        expiryDate: fmt(addM(today, -1)),
        lastSurveyDate: '',
        notes: 'OVERDUE — must renew immediately'
      },
      {
        id: uid(), vesselName: v2,
        certName: 'MARPOL Annex I Certificate (IOPP)',
        issuingAuthority: 'Bureau Veritas',
        certType: 'range',
        issueDate: fmt(addM(today, -24)),
        expiryDate: fmt(addM(today, 36)),
        lastSurveyDate: fmt(addM(today, -2)),
        notes: ''
      },
      {
        id: uid(), vesselName: v2,
        certName: 'ABS Special/Renewal Survey',
        issuingAuthority: 'ABS (American Bureau of Shipping)',
        certType: 'renewal',
        issueDate: fmt(addM(today, -60)),
        expiryDate: fmt(addM(today, 2)),
        lastSurveyDate: '',
        notes: 'Drydock scheduled next month'
      },
      {
        id: uid(), vesselName: v2,
        certName: 'Document of Compliance (DOC)',
        issuingAuthority: 'Flag State',
        certType: 'fixed',
        issueDate: fmt(addM(today, -18)),
        expiryDate: fmt(addM(today, 18)),
        lastSurveyDate: fmt(addM(today, -6)),
        notes: ''
      }
    ];
    saveState();
  }
}

// ── Date utilities ────────────────────────────────────
function addMonths(date, months) {
  const d = new Date(date);
  d.setMonth(d.getMonth() + months);
  return d;
}

function daysBetween(a, b) {
  return Math.round((b - a) / 86400000);
}

function fmtDate(d) {
  if (!d) return '—';
  if (typeof d === 'string') d = new Date(d + 'T00:00:00');
  return d.toLocaleDateString('en-GB', {day:'2-digit', month:'short', year:'numeric'});
}

function fmtDateShort(d) {
  if (!d) return '—';
  if (typeof d === 'string') d = new Date(d + 'T00:00:00');
  return d.toLocaleDateString('en-GB', {day:'2-digit', month:'short', year:'2-digit'});
}

// ── Core business logic: window + status calculation ─
/*  PSEUDOCODE / FORMULA REFERENCE
    ════════════════════════════════════════════════════
    INPUT:  cert.certType, cert.expiryDate, cert.lastSurveyDate, today

    1. Parse dates:
       expiryDate = parseDate(cert.expiryDate)
       today      = now (midnight, local)

    2. FIXED TYPE:
       windowOpen  = expiryDate − 3 months
       windowClose = expiryDate
       → status = 'overdue'      if today > expiryDate
       → status = 'window_open'  if today ≥ windowOpen
       → status = 'compliant'    otherwise

    3. RENEWAL TYPE (same window, survey completes it):
       windowOpen  = expiryDate − 3 months
       windowClose = expiryDate
       → status = 'overdue'      if today > expiryDate
       → status = 'window_open'  if today ≥ windowOpen
                                    AND lastSurvey NOT in [windowOpen, today]
       → status = 'compliant'    if lastSurvey in [windowOpen, windowClose]
       → status = 'compliant'    if today < windowOpen

    4. RANGE TYPE (±3 months around each annual anniversary):
       annivMonth = expiryDate.month
       annivDay   = expiryDate.day
       anniversaryDate = annivMonth-annivDay (MM-DD label)

       # Identify the CURRENT active cycle:
       annivThisYear = Date(today.year, annivMonth, annivDay)
       windowOpen    = annivThisYear − 3 months
       windowClose   = annivThisYear + 3 months

       if today > windowClose:
         # This year's window is closed; step to next year's
         annivNextYear = Date(today.year+1, annivMonth, annivDay)
         windowOpen    = annivNextYear − 3 months
         windowClose   = annivNextYear + 3 months

       # Cap window at expiry
       if windowClose > expiryDate: windowClose = expiryDate

       # Status:
       if today > expiryDate:                      → 'overdue'
       if today > windowClose:                     → 'overdue'   (no survey on record)
       if today ≥ windowOpen:
         if lastSurvey ∈ [windowOpen, today]:      → 'compliant' (survey done)
         else:                                     → 'window_open'
       else:                                       → 'compliant'
    ════════════════════════════════════════════════════ */
function calcCertWindows(cert) {
  const today = new Date(); today.setHours(0,0,0,0);

  if (!cert.expiryDate) return { windowOpen: null, windowClose: null, status: 'compliant', daysToAction: null, anniversaryDate: null };

  const expiry = new Date(cert.expiryDate + 'T00:00:00');

  let windowOpen, windowClose, anniversaryDate = null;

  if (cert.certType === 'fixed') {
    windowOpen  = addMonths(expiry, -3);
    windowClose = expiry;
  } else if (cert.certType === 'renewal') {
    windowOpen  = addMonths(expiry, -3);
    windowClose = expiry;
  } else {
    // range: ±3 months around anniversary date
    const annivMonth = expiry.getMonth();
    const annivDay   = expiry.getDate();
    anniversaryDate  = String(annivMonth + 1).padStart(2,'0') + '-' + String(annivDay).padStart(2,'0');

    let anniv = new Date(today.getFullYear(), annivMonth, annivDay);
    windowOpen  = addMonths(anniv, -3);
    windowClose = addMonths(anniv, 3);

    // If this year's window is already closed, roll to next year
    if (today > windowClose) {
      anniv = new Date(today.getFullYear() + 1, annivMonth, annivDay);
      windowOpen  = addMonths(anniv, -3);
      windowClose = addMonths(anniv, 3);
    }
    // Cap at expiry
    if (windowClose > expiry) windowClose = new Date(expiry);
  }

  // ── Status determination ───────────────────────────
  let status;
  const lastSurvey = cert.lastSurveyDate ? new Date(cert.lastSurveyDate + 'T00:00:00') : null;
  const surveyInWindow = lastSurvey && lastSurvey >= windowOpen && lastSurvey <= windowClose;

  if (today > expiry) {
    status = 'overdue';
  } else if (today > windowClose) {
    // Window closed — if no survey recorded in that window → overdue
    status = surveyInWindow ? 'compliant' : 'overdue';
  } else if (today >= windowOpen) {
    status = surveyInWindow ? 'compliant' : 'window_open';
  } else {
    status = 'compliant';
  }

  // ── Days to action ─────────────────────────────────
  let daysToAction = null;
  if (status === 'overdue') {
    daysToAction = daysBetween(today, windowClose); // negative
  } else if (status === 'window_open') {
    daysToAction = daysBetween(today, windowClose); // days remaining in window
  } else {
    daysToAction = daysBetween(today, windowOpen);  // days until window opens
  }

  return { windowOpen, windowClose, status, daysToAction, anniversaryDate };
}

// ── Render: full cert view ────────────────────────────
function renderCertView() {
  initCertState();
  renderCertKPIs();
  populateCertFilterDropdowns();
  renderCertTable();
}

// ── Render: KPI summary row ───────────────────────────
function renderCertKPIs() {
  const certs = state.certificates || [];
  const totals = { total: certs.length, compliant: 0, window_open: 0, overdue: 0 };
  certs.forEach(c => {
    const { status } = calcCertWindows(c);
    totals[status] = (totals[status] || 0) + 1;
  });

  document.getElementById('certKpiBar').innerHTML = `
    <div class="cert-kpi kpi-cert-total">
      <div class="cert-kpi-icon"><svg viewBox="0 0 24 24"><path d="M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z"/></svg></div>
      <div class="cert-kpi-body"><div class="cert-kpi-val">${totals.total}</div><div class="cert-kpi-lbl">Total Certificates</div></div>
    </div>
    <div class="cert-kpi kpi-cert-compliant">
      <div class="cert-kpi-icon"><svg viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg></div>
      <div class="cert-kpi-body"><div class="cert-kpi-val">${totals.compliant}</div><div class="cert-kpi-lbl">Compliant</div></div>
    </div>
    <div class="cert-kpi kpi-cert-window">
      <div class="cert-kpi-icon"><svg viewBox="0 0 24 24"><path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z"/></svg></div>
      <div class="cert-kpi-body"><div class="cert-kpi-val">${totals.window_open}</div><div class="cert-kpi-lbl">Window Open — Action Required</div></div>
    </div>
    <div class="cert-kpi kpi-cert-overdue">
      <div class="cert-kpi-icon"><svg viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg></div>
      <div class="cert-kpi-body"><div class="cert-kpi-val">${totals.overdue}</div><div class="cert-kpi-lbl">Overdue</div></div>
    </div>`;
}

// ── Render: filter dropdowns ──────────────────────────
function populateCertFilterDropdowns() {
  const certs = state.certificates || [];
  const vessels     = [...new Set(certs.map(c => c.vesselName).filter(Boolean))].sort();
  const authorities = [...new Set(certs.map(c => c.issuingAuthority).filter(Boolean))].sort();

  const vSel = document.getElementById('certVesselFilter');
  const curV = vSel.value;
  vSel.innerHTML = '<option value="all">All Vessels</option>' +
    vessels.map(v => `<option value="${escHtml(v)}" ${v===curV?'selected':''}>${escHtml(v)}</option>`).join('');

  const aSel = document.getElementById('certAuthorityFilter');
  const curA = aSel.value;
  aSel.innerHTML = '<option value="all">All Authorities</option>' +
    authorities.map(a => `<option value="${escHtml(a)}" ${a===curA?'selected':''}>${escHtml(a)}</option>`).join('');
}

// ── Status filter pills ───────────────────────────────
function setCertStatusFilter(status) {
  certStatusFilter = status;
  document.querySelectorAll('#certView .cert-pill').forEach(p => {
    p.className = 'cert-pill';
    if (p.dataset.status === status) p.className = 'cert-pill active-' + status;
  });
  renderCertTable();
}

// ── Render: main table ────────────────────────────────
function renderCertTable() {
  const certs     = state.certificates || [];
  const vesselF   = document.getElementById('certVesselFilter')?.value   || 'all';
  const authorityF= document.getElementById('certAuthorityFilter')?.value || 'all';
  const searchQ   = (document.getElementById('certSearch')?.value || '').trim().toLowerCase();

  // Compute derived fields & filter
  let rows = certs.map(c => ({ ...c, ...calcCertWindows(c) }))
    .filter(c => {
      if (certStatusFilter !== 'all' && c.status !== certStatusFilter) return false;
      if (vesselF !== 'all' && c.vesselName !== vesselF) return false;
      if (authorityF !== 'all' && c.issuingAuthority !== authorityF) return false;
      if (searchQ) {
        const hay = [c.vesselName, c.certName, c.issuingAuthority, c.notes].join(' ').toLowerCase();
        if (!hay.includes(searchQ)) return false;
      }
      return true;
    });

  // Sort: overdue first, then window_open, then compliant; within each group by window date
  const sortOrder = { overdue: 0, window_open: 1, compliant: 2 };
  rows.sort((a, b) => {
    const so = sortOrder[a.status] - sortOrder[b.status];
    if (so !== 0) return so;
    return (a.windowOpen || 0) - (b.windowOpen || 0);
  });

  const tbody = document.getElementById('certTableBody');
  const empty = document.getElementById('certEmpty');

  document.getElementById('certCountBadge').textContent = `${rows.length} record${rows.length!==1?'s':''}`;

  if (!rows.length) {
    tbody.innerHTML = '';
    empty.style.display = 'flex';
    return;
  }
  empty.style.display = 'none';

  const STATUS_LABELS = { compliant: 'Compliant', window_open: 'Window Open', overdue: 'Overdue' };
  const TYPE_LABELS   = { range: 'Annual ±3m', renewal: 'Renewal −3m', fixed: 'Fixed Expiry' };

  tbody.innerHTML = rows.map(c => {
    const wOpen  = c.windowOpen  ? fmtDateShort(c.windowOpen)  : '—';
    const wClose = c.windowClose ? fmtDateShort(c.windowClose) : '—';
    const anniv  = c.anniversaryDate ? `<span style="font-family:var(--font-mono,'DM Mono',monospace);font-size:11px;">★ ${c.anniversaryDate}</span>` : '—';

    // Timeline bar: shows where today sits relative to [windowOpen … windowClose]
    let timelineHtml = '';
    if (c.windowOpen && c.windowClose) {
      const today = new Date(); today.setHours(0,0,0,0);
      const total = c.windowClose - c.windowOpen;
      const elapsed = Math.min(Math.max(today - c.windowOpen, 0), total);
      const pct = total > 0 ? Math.round((elapsed / total) * 100) : 0;
      const fillColor = c.status === 'overdue' ? 'var(--red)' : c.status === 'window_open' ? 'var(--amber)' : 'var(--green)';
      const markerLeft = Math.min(Math.max(pct, 0), 100);
      timelineHtml = `
        <div class="cert-timeline">
          <div class="cert-timeline-fill" style="width:${pct}%;background:${fillColor};opacity:0.4;"></div>
          <div class="cert-timeline-marker" style="left:${markerLeft}%;"></div>
        </div>`;
    }

    // Days indicator
    let daysHtml = '—';
    if (c.daysToAction !== null) {
      if (c.status === 'overdue') {
        daysHtml = `<span class="cert-days cert-days-overdue">${Math.abs(c.daysToAction)}d overdue</span>`;
      } else if (c.status === 'window_open') {
        daysHtml = `<span class="cert-days cert-days-window">${c.daysToAction}d left</span>`;
      } else {
        daysHtml = `<span class="cert-days cert-days-compliant">in ${c.daysToAction}d</span>`;
      }
    }

    return `<tr class="cert-row-${c.status}" data-id="${c.id}">
      <td><strong>${escHtml(c.vesselName||'—')}</strong></td>
      <td title="${escHtml(c.notes||'')}">
        ${escHtml(c.certName||'—')}
        ${c.notes ? `<span style="font-size:10px;color:var(--text-dim);margin-left:4px;" title="${escHtml(c.notes)}">📝</span>` : ''}
      </td>
      <td style="font-size:12px;color:var(--text-sec);">${escHtml(c.issuingAuthority||'—')}</td>
      <td><span style="font-size:10px;background:var(--surface2);padding:2px 7px;border-radius:10px;border:1px solid var(--border);white-space:nowrap;">${TYPE_LABELS[c.certType]||c.certType}</span></td>
      <td style="font-family:var(--font-mono,'DM Mono',monospace);font-size:12px;">${c.issueDate ? fmtDateShort(new Date(c.issueDate+'T00:00:00')) : '—'}</td>
      <td style="font-family:var(--font-mono,'DM Mono',monospace);font-size:12px;${c.status==='overdue'?'color:var(--red);font-weight:600;':''}">${c.expiryDate ? fmtDateShort(new Date(c.expiryDate+'T00:00:00')) : '—'}</td>
      <td style="text-align:center;">${anniv}</td>
      <td>
        <div class="cert-window-cell">
          <div class="cert-window-dates">${wOpen} → ${wClose}</div>
          ${timelineHtml}
        </div>
      </td>
      <td style="font-family:var(--font-mono,'DM Mono',monospace);font-size:12px;color:var(--text-sec);">${c.lastSurveyDate ? fmtDateShort(new Date(c.lastSurveyDate+'T00:00:00')) : '<span style="color:var(--text-dim);font-size:11px;">None recorded</span>'}</td>
      <td><span class="cert-badge cert-badge-${c.status}">${STATUS_LABELS[c.status]}</span></td>
      <td>${daysHtml}</td>
      <td style="text-align:center;">
        <div class="row-actions">
          <button class="icon-btn" onclick="openCertModal('${c.id}')" title="Edit">
            <svg viewBox="0 0 24 24"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
          </button>
          <button class="icon-btn delete" onclick="deleteCert('${c.id}')" title="Delete">
            <svg viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
          </button>
        </div>
      </td>
    </tr>`;
  }).join('');
}

// ── Modal: open (add or edit) ─────────────────────────
function openCertModal(id) {
  // Populate vessel datalist from current fleet
  const dl = document.getElementById('certVesselList');
  dl.innerHTML = (state.vessels||[]).map(v => `<option value="${escHtml(v.name)}">`).join('');

  const cert = id ? (state.certificates||[]).find(c=>c.id===id) : null;
  document.getElementById('certModalTitle').textContent = cert ? 'Edit Certificate / Audit' : 'Add Certificate / Audit';
  document.getElementById('certDeleteBtn').style.display = cert ? 'inline-flex' : 'none';
  document.getElementById('cEditId').value = cert?.id || '';

  document.getElementById('cVessel').value     = cert?.vesselName || '';
  document.getElementById('cName').value       = cert?.certName || '';
  document.getElementById('cAuthority').value  = cert?.issuingAuthority || '';
  document.getElementById('cType').value       = cert?.certType || 'range';
  document.getElementById('cIssue').value      = cert?.issueDate || '';
  document.getElementById('cExpiry').value     = cert?.expiryDate || '';
  document.getElementById('cLastSurvey').value = cert?.lastSurveyDate || '';
  document.getElementById('cNotes').value      = cert?.notes || '';

  updateCertTypeHint();
  updateCertPreview();
  openModal('certModal');
}

// ── Modal: computed preview (live) ────────────────────
function updateCertPreview() {
  updateCertTypeHint();
  const expiry     = document.getElementById('cExpiry').value;
  const lastSurvey = document.getElementById('cLastSurvey').value;
  const certType   = document.getElementById('cType').value;
  if (!expiry) { document.getElementById('certComputedRow').style.display = 'none'; return; }

  const fake = { certType, expiryDate: expiry, lastSurveyDate: lastSurvey };
  const { windowOpen, windowClose, status, anniversaryDate } = calcCertWindows(fake);

  document.getElementById('certComputedRow').style.display = 'grid';
  document.getElementById('computedWindowOpen').textContent  = windowOpen  ? fmtDate(windowOpen)  : '—';
  document.getElementById('computedWindowClose').textContent = windowClose ? fmtDate(windowClose) : '—';

  const STATUS_LABELS = { compliant: '✅ Compliant', window_open: '⚠️ Window Open', overdue: '🔴 Overdue' };
  const statusEl = document.getElementById('computedStatus');
  statusEl.textContent = STATUS_LABELS[status] || status;
  statusEl.className = 'cert-computed-value cert-computed-status';
  statusEl.style.color = status==='compliant' ? 'var(--green)' : status==='window_open' ? 'var(--amber)' : 'var(--red)';
}

function updateCertTypeHint() {
  const hints = {
    range:   'Annual/Intermediate surveys: a ±3 month window opens around the anniversary date (MM-DD of expiry) every year. A survey recorded within the window marks it Compliant.',
    renewal: 'Renewal survey: a 3-month window opens before the expiry date. Schedule the drydock or renewal survey in this period.',
    fixed:   'Fixed expiry: no survey window. The certificate simply expires on the stated date. A 3-month warning period is shown for planning.'
  };
  const type = document.getElementById('cType')?.value || 'range';
  const hint = document.getElementById('certTypeHint');
  if (hint) hint.textContent = hints[type];
}

// ── Modal: delete from inside modal ──────────────────
function deleteCertFromModal() {
  const id = document.getElementById('cEditId').value;
  if (id) { deleteCert(id); closeModal('certModal'); }
}

// ── Save certificate ──────────────────────────────────
function saveCert() {
  const vessel   = document.getElementById('cVessel').value.trim();
  const name     = document.getElementById('cName').value.trim();
  const authority= document.getElementById('cAuthority').value.trim();
  const expiry   = document.getElementById('cExpiry').value;

  if (!vessel || !name || !expiry) { showToast('Vessel, Certificate Name & Expiry Date are required.'); return; }
  if (!state.certificates) state.certificates = [];

  const editId = document.getElementById('cEditId').value;
  const record = {
    id:               editId || uid(),
    vesselName:       vessel,
    certName:         name,
    issuingAuthority: authority,
    certType:         document.getElementById('cType').value,
    issueDate:        document.getElementById('cIssue').value,
    expiryDate:       expiry,
    lastSurveyDate:   document.getElementById('cLastSurvey').value,
    notes:            document.getElementById('cNotes').value.trim()
  };

  if (editId) {
    const idx = state.certificates.findIndex(c=>c.id===editId);
    if (idx >= 0) state.certificates[idx] = record; else state.certificates.push(record);
  } else {
    state.certificates.push(record);
  }

  saveState();
  closeModal('certModal');
  renderCertView();
  showToast(editId ? 'Certificate updated ✓' : 'Certificate added ✓');
}

// ── Delete certificate ────────────────────────────────
function deleteCert(id) {
  if (!confirm('Delete this certificate record?')) return;
  state.certificates = (state.certificates||[]).filter(c=>c.id!==id);
  saveState();
  renderCertView();
  showToast('Deleted ✓');
}

// switchView deferred — called after repair module initialises below

// ══════════════════════════════════════════════════════
//  AUDIT FINDINGS TRACKER — FULL MODULE
// ══════════════════════════════════════════════════════

/* ── Data Schema (stored in state.auditFindings) ──────
  {
    id:                   string  (uid)
    vesselName:           string
    source:                string  (e.g. "Internal Audit", "Port State Control (PSC)")
    findingText:          string  (the observation / non-conformity)
    dateRaised:           'YYYY-MM-DD'
    category:             string
    recommendedEvidence:  string  (free text — evidence needed to close)
    rootCause:            string
    correctiveAction:     string
    responsible:          string
    targetDate:           'YYYY-MM-DD'
    status:               'open' | 'cap_issued' | 'evidence_pending' | 'closed'
    dateClosed:           'YYYY-MM-DD' | ''
    comments:             string  (response / evidence of closure)

    COMPUTED (not stored — recalculated on every render):
    displayStatus:  'open' | 'cap_issued' | 'evidence_pending' | 'overdue' | 'closed'
    daysToTarget:   number | null  (negative = overdue)
  }
──────────────────────────────────────────────────────── */

const STANDARD_AUDIT_EVIDENCE =
`• Latest internal/external vessel audit report
• NCR/Observation register showing findings and status
• Corrective action tracker with evidence of closed items
• Screenshot/export from company audit management system`;

function insertStandardEvidence() {
  const el = document.getElementById('aEvidence');
  if (!el) return;
  el.value = el.value.trim() ? (el.value.trim() + '\n' + STANDARD_AUDIT_EVIDENCE) : STANDARD_AUDIT_EVIDENCE;
}

const AUDIT_STATUS_LABELS = { open:'Open', cap_issued:'CAP Issued', evidence_pending:'Evidence Pending', overdue:'Overdue', closed:'Closed' };

// ── Audit status filter state ──────────────────────────
let auditStatusFilter = 'all';

function initAuditState() {
  if (!state.auditFindings) state.auditFindings = [];
}

// ── Compute display status / days-to-target ───────────
function calcAuditStatus(f) {
  if (f.status === 'closed') return { displayStatus: 'closed', daysToTarget: null };
  let daysToTarget = null;
  if (f.targetDate) {
    const today = new Date(); today.setHours(0,0,0,0);
    const target = new Date(f.targetDate + 'T00:00:00');
    daysToTarget = Math.round((target - today) / 86400000);
    if (daysToTarget < 0) return { displayStatus: 'overdue', daysToTarget };
  }
  return { displayStatus: f.status || 'open', daysToTarget };
}

// ── Render: full audit view ────────────────────────────
function renderAuditView() {
  initAuditState();
  renderAuditKPIs();
  populateAuditFilterDropdowns();
  renderAuditTable();
  updateAuditBadge();
}

function renderAuditKPIs() {
  const findings = state.auditFindings || [];
  const totals = { total: findings.length, open:0, inProgress:0, closed:0, overdue:0 };
  findings.forEach(f => {
    const { displayStatus } = calcAuditStatus(f);
    if (displayStatus === 'closed') totals.closed++;
    else if (displayStatus === 'overdue') { totals.overdue++; totals.inProgress++; }
    else if (displayStatus === 'open') totals.open++;
    else totals.inProgress++; // cap_issued / evidence_pending
  });
  document.getElementById('auditKpiBar').innerHTML = `
    <div class="cert-kpi kpi-audit-total">
      <div class="cert-kpi-icon"><svg viewBox="0 0 24 24"><path d="M19 3h-4.18C14.4 1.84 13.3 1 12 1c-1.3 0-2.4.84-2.82 2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zM12 3c.55 0 1 .45 1 1s-.45 1-1 1-1-.45-1-1 .45-1 1-1zm7 16H5V5h14v14z"/></svg></div>
      <div class="cert-kpi-body"><div class="cert-kpi-val">${totals.total}</div><div class="cert-kpi-lbl">Total Findings</div></div>
    </div>
    <div class="cert-kpi kpi-audit-open">
      <div class="cert-kpi-icon"><svg viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg></div>
      <div class="cert-kpi-body"><div class="cert-kpi-val">${totals.open}</div><div class="cert-kpi-lbl">Open</div></div>
    </div>
    <div class="cert-kpi kpi-audit-progress">
      <div class="cert-kpi-icon"><svg viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 14.5v-9l6 4.5-6 4.5z"/></svg></div>
      <div class="cert-kpi-body"><div class="cert-kpi-val">${totals.inProgress}</div><div class="cert-kpi-lbl">CAP / In Progress</div></div>
    </div>
    <div class="cert-kpi kpi-audit-overdue">
      <div class="cert-kpi-icon"><svg viewBox="0 0 24 24"><path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z"/></svg></div>
      <div class="cert-kpi-body"><div class="cert-kpi-val">${totals.overdue}</div><div class="cert-kpi-lbl">Overdue</div></div>
    </div>
    <div class="cert-kpi kpi-audit-closed">
      <div class="cert-kpi-icon"><svg viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg></div>
      <div class="cert-kpi-body"><div class="cert-kpi-val">${totals.closed}</div><div class="cert-kpi-lbl">Closed</div></div>
    </div>`;
}

function populateAuditFilterDropdowns() {
  const findings = state.auditFindings || [];
  const vessels = [...new Set(findings.map(f => f.vesselName).filter(Boolean))].sort();
  const sources = [...new Set(findings.map(f => f.source).filter(Boolean))].sort();

  const vSel = document.getElementById('auditVesselFilter');
  const curV = vSel.value;
  vSel.innerHTML = '<option value="all">All Vessels</option>' + vessels.map(v => `<option value="${escHtml(v)}">${escHtml(v)}</option>`).join('');
  vSel.value = vessels.includes(curV) ? curV : 'all';

  const sSel = document.getElementById('auditSourceFilter');
  const curS = sSel.value;
  sSel.innerHTML = '<option value="all">All Sources</option>' + sources.map(s => `<option value="${escHtml(s)}">${escHtml(s)}</option>`).join('');
  sSel.value = sources.includes(curS) ? curS : 'all';
}

function setAuditStatusFilter(status) {
  auditStatusFilter = status;
  document.querySelectorAll('#auditView .cert-pill').forEach(p => {
    p.className = 'cert-pill';
    if (p.dataset.status === status) p.className = 'cert-pill active-' + status;
  });
  renderAuditTable();
}

function renderAuditTable() {
  const findings = state.auditFindings || [];
  const vesselF  = document.getElementById('auditVesselFilter')?.value || 'all';
  const sourceF  = document.getElementById('auditSourceFilter')?.value || 'all';
  const searchQ  = (document.getElementById('auditSearch')?.value || '').trim().toLowerCase();

  let rows = findings.map(f => ({ ...f, ...calcAuditStatus(f) }))
    .filter(f => {
      if (auditStatusFilter !== 'all' && f.displayStatus !== auditStatusFilter) return false;
      if (vesselF !== 'all' && f.vesselName !== vesselF) return false;
      if (sourceF !== 'all' && f.source !== sourceF) return false;
      if (searchQ) {
        const hay = [f.vesselName, f.findingText, f.source, f.category, f.comments].join(' ').toLowerCase();
        if (!hay.includes(searchQ)) return false;
      }
      return true;
    })
    .sort((a,b) => (a.targetDate||'9999-99-99').localeCompare(b.targetDate||'9999-99-99'));

  const tbody = document.getElementById('auditTableBody');
  const empty = document.getElementById('auditEmpty');
  document.getElementById('auditCountBadge').textContent = `${rows.length} record${rows.length!==1?'s':''}`;

  if (!rows.length) { tbody.innerHTML = ''; empty.style.display = 'flex'; return; }
  empty.style.display = 'none';

  tbody.innerHTML = rows.map(f => {
    let daysHtml = '—';
    if (f.displayStatus === 'closed') {
      daysHtml = `<span class="cert-days cert-days-compliant">closed</span>`;
    } else if (f.daysToTarget !== null) {
      if (f.daysToTarget < 0) daysHtml = `<span class="cert-days cert-days-overdue">${Math.abs(f.daysToTarget)}d overdue</span>`;
      else daysHtml = `<span class="cert-days cert-days-window">${f.daysToTarget}d left</span>`;
    }
    return `<tr class="cert-row-${f.displayStatus}" data-id="${f.id}">
      <td>${escHtml(f.vesselName||'—')}</td>
      <td style="max-width:320px;white-space:normal;line-height:1.4;">${escHtml(f.findingText||'—')}</td>
      <td><span style="font-size:10px;background:var(--surface2);padding:2px 7px;border-radius:10px;border:1px solid var(--border);white-space:nowrap;">${escHtml(f.source||'—')}</span></td>
      <td style="font-family:var(--font-mono,'DM Mono',monospace);font-size:11px;">${f.dateRaised||'—'}</td>
      <td style="font-family:var(--font-mono,'DM Mono',monospace);font-size:11px;">${f.targetDate||'—'}</td>
      <td><span class="cert-badge cert-badge-${f.displayStatus}">${AUDIT_STATUS_LABELS[f.displayStatus]||f.displayStatus}</span></td>
      <td>${daysHtml}</td>
      <td>
        <div style="display:flex;gap:6px;justify-content:center;">
          <button class="icon-btn" onclick="openAuditModal('${f.id}')" title="Edit">
            <svg viewBox="0 0 24 24" style="width:15px;height:15px;fill:currentColor;"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34a.9959.9959 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
          </button>
          <button class="icon-btn delete" onclick="deleteAuditFinding('${f.id}')" title="Delete">
            <svg viewBox="0 0 24 24" style="width:15px;height:15px;fill:currentColor;"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
          </button>
        </div>
      </td>
    </tr>`;
  }).join('');
}

function openAuditModal(id) {
  const vNames = new Set((state.vessels||[]).map(v=>v.name));
  (state.auditFindings||[]).forEach(f=>{ if (f.vesselName) vNames.add(f.vesselName); });
  document.getElementById('auditVesselList').innerHTML = [...vNames].filter(Boolean).map(n=>`<option value="${escHtml(n)}"></option>`).join('');

  const f = id ? (state.auditFindings||[]).find(x=>x.id===id) : null;
  document.getElementById('auditModalTitle').textContent = f ? 'Edit Audit Finding' : 'Add Audit Finding';
  document.getElementById('auditDeleteBtn').style.display = f ? 'inline-flex' : 'none';
  document.getElementById('aEditId').value = f?.id || '';

  document.getElementById('aVessel').value           = f?.vesselName || '';
  document.getElementById('aSource').value           = f?.source || '';
  document.getElementById('aFinding').value          = f?.findingText || '';
  document.getElementById('aDateRaised').value       = f?.dateRaised || '';
  document.getElementById('aCategory').value         = f?.category || '';
  document.getElementById('aEvidence').value         = f?.recommendedEvidence || '';
  document.getElementById('aRootCause').value        = f?.rootCause || '';
  document.getElementById('aCorrectiveAction').value = f?.correctiveAction || '';
  document.getElementById('aResponsible').value      = f?.responsible || '';
  document.getElementById('aTargetDate').value       = f?.targetDate || '';
  document.getElementById('aStatus').value           = f?.status || 'open';
  document.getElementById('aDateClosed').value       = f?.dateClosed || '';
  document.getElementById('aComments').value         = f?.comments || '';

  toggleAuditClosedDate();
  openModal('auditModal');
}

function toggleAuditClosedDate() {
  const status = document.getElementById('aStatus').value;
  const grp = document.getElementById('aDateClosedGroup');
  grp.style.display = status === 'closed' ? 'block' : 'none';
  if (status === 'closed' && !document.getElementById('aDateClosed').value) {
    document.getElementById('aDateClosed').value = new Date().toISOString().slice(0,10);
  }
}

function deleteAuditFromModal() {
  const id = document.getElementById('aEditId').value;
  if (id) { deleteAuditFinding(id); closeModal('auditModal'); }
}

// ── Save audit finding ─────────────────────────────────
function saveAuditFinding() {
  const vessel  = document.getElementById('aVessel').value.trim();
  const source  = document.getElementById('aSource').value.trim();
  const finding = document.getElementById('aFinding').value.trim();
  if (!vessel || !source || !finding) { showToast('Vessel, Audit Source & Finding/Observation are required.'); return; }
  if (!state.auditFindings) state.auditFindings = [];

  const status = document.getElementById('aStatus').value;
  const editId = document.getElementById('aEditId').value;
  const record = {
    id: editId || uid(),
    vesselName:          vessel,
    source,
    findingText:         finding,
    dateRaised:          document.getElementById('aDateRaised').value,
    category:            document.getElementById('aCategory').value,
    recommendedEvidence: document.getElementById('aEvidence').value.trim(),
    rootCause:           document.getElementById('aRootCause').value.trim(),
    correctiveAction:    document.getElementById('aCorrectiveAction').value.trim(),
    responsible:         document.getElementById('aResponsible').value.trim(),
    targetDate:          document.getElementById('aTargetDate').value,
    status,
    dateClosed:          status === 'closed' ? (document.getElementById('aDateClosed').value || new Date().toISOString().slice(0,10)) : '',
    comments:            document.getElementById('aComments').value.trim()
  };

  if (editId) {
    const idx = state.auditFindings.findIndex(f=>f.id===editId);
    if (idx >= 0) state.auditFindings[idx] = record; else state.auditFindings.push(record);
  } else {
    state.auditFindings.push(record);
  }

  saveState();
  closeModal('auditModal');
  renderAuditView();
  showToast(editId ? 'Audit finding updated ✓' : 'Audit finding added ✓');
}

// ── Delete audit finding ───────────────────────────────
function deleteAuditFinding(id) {
  if (!confirm('Delete this audit finding record?')) return;
  state.auditFindings = (state.auditFindings||[]).filter(f=>f.id!==id);
  saveState();
  renderAuditView();
  showToast('Audit finding deleted');
}

// ── Nav badge: count of not-yet-closed findings ────────
function updateAuditBadge() {
  const findings = state.auditFindings || [];
  const openCount = findings.filter(f => calcAuditStatus(f).displayStatus !== 'closed').length;
  const badge = document.getElementById('auditBadge');
  if (!badge) return;
  if (openCount > 0) { badge.textContent = openCount; badge.style.display = 'inline-flex'; }
  else badge.style.display = 'none';
}

// ══════════════════════════════════════════════════════
//  VESSEL REPAIR REQUEST MODULE  (v2 — state machine + audit trail)
// ══════════════════════════════════════════════════════
/* ── Data Schema — fleet_repairs/{id} is the ONLY source of truth ──────────
  {
    id, trackingId ('REP-2611-7KQ2X'; legacy records keep 'REP-1234')
    vessel, department, item, description
    priority:    'critical' | 'high' | 'medium' | 'low'
    safetyRisk:  boolean
    officer:     string  (submitting officer name)
    status:      'pending' | 'approved' | 'in_progress' | 'hold'
                 | 'completed' | 'closed' | 'cancelled'      (see repair-workflow.js)
    statusChangedAt, statusChangedBy
    approvedAt, startedAt, holdAt, completedAt, closedAt, cancelledAt
    holdCategory, holdReason, cancelReason
    assignee:    { name, email, type: 'crew'|'superintendent'|'contractor', company }
    dueDate:     'YYYY-MM-DD'
    partsRequired: string
    archived:    boolean   (hides closed/cancelled items from the default list)
    convertedTaskId, convertedVesselId   (linked Fleet View task)
    statusUpdates/{key}: { id, ts, text, by, uid, retracted? }   progress log
    history/{key}: { ts, uid, actor, type, from?, to?, reason?, changes? }  APPEND-ONLY
    serviceNotes, partsUsed, completedBy, closedByTech, closedBySupervisor, closingRemarks
  }
  state.repairRequests[] is a local read-cache of fleet_repairs/ (for offline
  viewing). It is never synced through the shared vesseltrack/ blob.
──────────────────────────────────────────────────────────────────────────── */

const RW = window.RepairWorkflow;
const REPAIRS_PATH = 'fleet_repairs';
// Captured before any listener runs, so the one-time migration can import
// requests that only ever existed in an office PC's local storage.
const _legacyLocalRepairs = (state.repairRequests || []).slice();
let _repairsInitialLoaded = false;
let _repairRenderTimer = null;

function serverTs() { return firebase.database.ServerValue.TIMESTAMP; }
function newPushKey() { return db ? db.ref().push().key : ('local' + uid()); }
function getRepair(id) { return (state.repairRequests || []).find(r => r.id === id); }
function repairStatus(r) { return RW.normalizeStatus(r); }
function trackingIdOf(r) { return r.trackingId || generateTrackingId(r); }
function assigneeName(r) { return (r.assignee && r.assignee.name) || r.convertedAssignee || ''; }
function fmtDateTime(ts) {
  return ts ? new Date(ts).toLocaleString('en-GB',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) : '—';
}
function fmtDue(d) {
  return d ? new Date(d + 'T00:00:00').toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'}) : '—';
}
function isRepairOverdue(r) {
  if (!r.dueDate || !RW.isOpen(repairStatus(r)) || repairStatus(r) === 'completed') return false;
  return r.dueDate < new Date().toISOString().slice(0, 10);
}

// Find a Fleet View task anywhere in the fleet (optionally checking a vessel first).
function findTaskById(taskId, vesselIdHint) {
  if (!taskId) return null;
  const vessels = state.vessels || [];
  const order = vesselIdHint ? [vessels.find(v => v.id === vesselIdHint)].concat(vessels) : vessels;
  for (const v of order) {
    if (!v) continue;
    const t = (v.tasks || []).find(x => x.id === taskId);
    if (t) return { vessel: v, task: t };
  }
  return null;
}

// Set a nested value from a Firebase-style path ('statusUpdates/abc/retracted').
function _setPath(obj, path, val) {
  const parts = path.split('/');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i];
    if (Array.isArray(cur[p])) cur[p] = Object.assign({}, cur[p]);
    if (cur[p] == null || typeof cur[p] !== 'object') cur[p] = {};
    cur = cur[p];
  }
  const last = parts[parts.length - 1];
  if (val === null || val === undefined) delete cur[last]; else cur[last] = val;
}

function _applyLocal(req, patch, histKey, histEntry) {
  Object.keys(patch || {}).forEach(k => _setPath(req, k, patch[k]));
  if (histKey && histEntry) {
    req.history = Object.assign({}, req.history || {});
    req.history[histKey] = histEntry;
  }
}

// Multi-path update relative to fleet_repairs/{id}. All paths in one call are
// applied atomically — status + timestamps + audit entry succeed or fail together.
// While offline the Firebase SDK queues the write and sends it on reconnect.
function writeRepair(id, relUpdates) {
  if (!db) {
    showRepairToast('⚠️ Not connected to the database — change not saved.', 'critical');
    return Promise.reject(new Error('no database'));
  }
  const full = {};
  Object.keys(relUpdates).forEach(k => { full[REPAIRS_PATH + '/' + id + '/' + k] = relUpdates[k]; });
  return db.ref().update(full).catch(err => {
    console.warn('Repair write failed:', err);
    // Roll the screen back to what the server actually holds.
    db.ref(REPAIRS_PATH + '/' + id).once('value').then(snap => {
      const v = snap.val();
      if (v) { v.id = v.id || id; _upsertRepairRecord(v); }
      _afterRepairChange(id);
    }).catch(() => {});
    const msg = (err && /permission/i.test(err.code || err.message || '')) ? 'permission denied by the database rules' : (err && err.message) || err;
    showRepairToast('⚠️ Change was NOT saved: ' + msg, 'critical');
    throw err;
  });
}

function _afterRepairChange(id) {
  saveLocal();
  updateRepairBadge();
  if (currentView === 'repairs') renderRepairView();
  if (currentView === 'dashboard') renderDashboard();
  if (id) _refreshTaskModalIfLinkedRepair(id);
}

function _rerenderTaskViews() {
  if (currentView === 'fleet') { renderTasks(); renderStats(); }
  if (currentView === 'completed') renderCompletedView();
  refreshCompletedPanels();
}

function _upsertRepairRecord(rec) {
  if (!state.repairRequests) state.repairRequests = [];
  const i = state.repairRequests.findIndex(r => r.id === rec.id);
  if (i >= 0) state.repairRequests[i] = rec; else state.repairRequests.unshift(rec);
}

// ── Live listener: fleet_repairs/ → state.repairRequests ─────────────
function initRepairsListener() {
  if (!db) return;
  if (repairsRef) { try { repairsRef.off(); } catch (e) {} }
  _repairsInitialLoaded = false;
  repairsRef = db.ref(REPAIRS_PATH);
  (state.repairRequests || []).forEach(r => _knownRepairIds.add(r.id));

  const toRecord = snap => {
    const v = snap.val();
    if (!v || typeof v !== 'object' || (!v.vessel && !v.item)) return null;
    v.id = v.id || snap.key;
    return v;
  };
  const upsert = _upsertRepairRecord;

  repairsRef.on('child_added', snap => {
    const rec = toRecord(snap); if (!rec) return;
    const isNew = _repairsInitialLoaded && !_knownRepairIds.has(rec.id);
    upsert(rec);
    _knownRepairIds.add(rec.id);
    if (isNew) _notifyNewRepair(rec);
    _scheduleRepairRender();
  }, err => console.warn('Repair listener failed:', err));
  repairsRef.on('child_changed', snap => {
    const rec = toRecord(snap); if (!rec) return;
    const prev = getRepair(rec.id);
    const prevCount = prev ? RW.listNotes(prev.notes).filter(n => n.from === 'vessel').length : 0;
    const newVesselNotes = RW.listNotes(rec.notes).filter(n => n.from === 'vessel');
    if (_repairsInitialLoaded && newVesselNotes.length > prevCount) {
      const last = newVesselNotes[newVesselNotes.length - 1];
      showRepairToast('💬 ' + (last.author || rec.vessel) + ' on ' + trackingIdOf(rec) + ': "' + String(last.text).slice(0, 60) + (last.text.length > 60 ? '…' : '') + '"', 'repair');
    }
    upsert(rec);
    _refreshTaskModalIfLinkedRepair(rec.id);
    _scheduleRepairRender();
  });
  repairsRef.on('child_removed', snap => {
    state.repairRequests = (state.repairRequests || []).filter(r => r.id !== snap.key);
    _scheduleRepairRender();
  });
  // 'value' fires after the initial child_added burst → initial load complete.
  repairsRef.once('value').then(snap => {
    const server = snap.val() || {};
    state.repairRequests = (state.repairRequests || []).filter(r => server[r.id]);
    _repairsInitialLoaded = true;
    _scheduleRepairRender();
    _migrateRepairsV2(server);
    setTimeout(_handleRepairHash, 120);   // open #REP-xxxx deep link, if any
  }).catch(err => console.warn('Initial repair load failed:', err));
}

function _notifyNewRepair(data) {
  const isUrgent = data.priority === 'critical' || data.priority === 'high' || data.safetyRisk;
  showRepairToast('New Repair Request from ' + (data.vessel || 'Unknown Vessel'), data.priority === 'critical' ? 'critical' : 'repair');
  if (isUrgent) playRepairChime(data.priority);
}

// Batch re-renders; don't wipe a progress note the user is in the middle of typing.
function _scheduleRepairRender() {
  clearTimeout(_repairRenderTimer);
  _repairRenderTimer = setTimeout(() => {
    const ae = document.activeElement;
    const typing = ae && ae.tagName === 'INPUT' && ae.value && ae.closest && ae.closest('#repairTableBody');
    if (typing) { _repairRenderTimer = null; return _scheduleRepairRenderLater(); }
    _afterRepairChange(null);
  }, 80);
}
function _scheduleRepairRenderLater() { setTimeout(_scheduleRepairRender, 1500); }

// ── One-time migration of v1 data (runs on the first office login after deploy) ──
function _migrateRepairsV2(serverVal) {
  if (!db || !syncRef || !currentUser) return;
  const flagRef = syncRef.child('_migrations/repairs_v2');
  const actor = currentActor();
  flagRef.transaction(cur => (cur ? undefined : { startedAt: Date.now(), by: actor.name }))
    .then(res => {
      if (!res.committed) return null; // already done (or another PC is doing it)
      return syncRef.child('repairRequests').once('value').then(bs => {
        const blob = bs.val() || [];
        const legacy = {};
        _legacyLocalRepairs.concat(Object.values(blob)).forEach(r => {
          if (r && r.id) legacy[r.id] = Object.assign({}, legacy[r.id] || {}, r);
        });
        const updates = {};
        const P = id => REPAIRS_PATH + '/' + id + '/';
        const addHist = (id, extra) => { updates[P(id) + 'history/' + newPushKey()] = RW.historyEntry(actor, 'migrate', extra, serverTs()); };
        const toObj = a => Array.isArray(a) ? Object.assign({}, a) : a;
        let imported = 0, upgraded = 0;

        Object.values(legacy).forEach(L => {
          const F = serverVal[L.id];
          if (!F) {
            // Only ever existed in an office PC's local data → import it.
            ['id','vessel','department','item','description','priority','safetyRisk','officer','status','submittedAt',
             'convertedTaskId','convertedAssignee','trackingId','closedAt','serviceNotes','partsUsed',
             'closedByTech','closedBySupervisor','closingRemarks'].forEach(k => {
              if (L[k] !== undefined && L[k] !== null && L[k] !== '') updates[P(L.id) + k] = L[k];
            });
            if (L.statusUpdates) updates[P(L.id) + 'statusUpdates'] = toObj(L.statusUpdates);
            addHist(L.id, { note: 'Imported from v1 office-only data' });
            serverVal[L.id] = Object.assign({}, L);
            imported++;
          } else {
            ['trackingId','convertedAssignee','convertedTaskId'].forEach(k => {
              if (L[k] && !F[k]) { updates[P(L.id) + k] = L[k]; F[k] = L[k]; }
            });
            if (L.statusUpdates && !F.statusUpdates) { updates[P(L.id) + 'statusUpdates'] = toObj(L.statusUpdates); F.statusUpdates = L.statusUpdates; }
          }
        });

        Object.keys(serverVal).forEach(id => {
          const F = serverVal[id]; if (!F) return;
          const changes = {};
          if (!F.trackingId) updates[P(id) + 'trackingId'] = generateTrackingId(F); // keep the REP-#### already printed on tickets
          if (F.status === 'archived') {
            const to = F.closedAt ? 'closed' : 'cancelled';
            updates[P(id) + 'status'] = to; updates[P(id) + 'archived'] = true;
            changes.status = { from: 'archived', to: to };
          }
          const found = findTaskById(F.convertedTaskId);
          if (!F.assignee && (F.convertedAssignee || (found && found.task.assignee))) {
            const a = RW.cleanObj({ name: F.convertedAssignee || found.task.assignee, email: found && found.task.assigneeEmail, type: 'crew' });
            updates[P(id) + 'assignee'] = a; changes.assignee = { from: null, to: a };
          }
          if (found && !F.convertedVesselId) {
            updates[P(id) + 'convertedVesselId'] = found.vessel.id;
            if (!F.dueDate && found.task.endDate) { updates[P(id) + 'dueDate'] = found.task.endDate; changes.dueDate = { from: null, to: found.task.endDate }; }
          }
          if (Object.keys(changes).length) { addHist(id, { changes: changes, note: 'Upgraded to v2 workflow' }); upgraded++; }
        });

        const write = Object.keys(updates).length ? db.ref().update(updates) : Promise.resolve();
        return write.then(() => {
          flagRef.set({ completedAt: serverTs(), by: actor.name, imported: imported, upgraded: upgraded });
          // Repairs no longer live in the shared blob.
          syncRef.child('repairRequests').remove().catch(() => {});
          if (imported || upgraded) showRepairToast('🔄 Repair data upgraded (' + imported + ' imported, ' + upgraded + ' updated)', 'teal');
        });
      });
    })
    .catch(err => {
      console.warn('Repair migration failed — will retry on next sign-in:', err);
      flagRef.remove().catch(() => {});
    });
}

// ══════════════════════════════════════════════════════
//  STATE MACHINE ACTIONS
// ══════════════════════════════════════════════════════
/**
 * The ONE place a repair's status changes. Validates against
 * repair-workflow.js, asks for a reason when required, writes status +
 * timestamps + audit entry atomically and mirrors to the linked task.
 *   opts: { reason, holdCategory, extra, changes, source: 'repairs'|'task'|'approval' }
 */
function transitionRepair(id, to, opts) {
  opts = opts || {};
  const req = getRepair(id);
  if (!req) return false;
  const from = repairStatus(req);
  if (!RW.canTransition(from, to)) {
    showRepairToast('⛔ ' + RW.shortLabel(from) + ' → ' + RW.shortLabel(to) + ' is not an allowed move.', 'critical');
    return false;
  }
  if ((RW.needsReason(from, to) && !(opts.reason || '').trim()) || (to === 'hold' && !opts.holdCategory)) {
    openRepairCommentModal({ repairId: id, from, to, opts });
    return false;
  }
  const built = RW.buildTransition(req, to, opts, currentActor(), serverTs(), newPushKey());
  if (!built.ok) { showRepairToast('⚠️ ' + built.error, 'critical'); return false; }
  _applyLocal(req, built.patch, built.histKey, built.historyEntry);
  writeRepair(id, built.updates).catch(() => {});
  if (opts.source !== 'task' && opts.source !== 'approval') _pushRepairStatusToTask(req, from, to);
  _openRepairDetailIds.add(id);
  _afterRepairChange(id);
  showRepairToast((RW.STATUS_META[to].icon || '') + ' ' + trackingIdOf(req) + ' → ' + RW.shortLabel(to), 'teal');
  return true;
}

// Edit / reassign (non-status fields). Every changed field is logged from → to.
function repairEdit(id, changes, opts) {
  opts = opts || {};
  const req = getRepair(id);
  if (!req) return { ok: false };
  const built = RW.buildEdit(req, changes, opts, currentActor(), serverTs(), newPushKey());
  if (!built.ok || built.empty) return built;
  _applyLocal(req, built.patch, built.histKey, built.historyEntry);
  writeRepair(id, built.updates).catch(() => {});
  if (!opts.skipTaskPush) _pushRepairEditToTask(req, built.changes);
  _openRepairDetailIds.add(id);
  _afterRepairChange(id);
  return built;
}

// Row action dispatcher (buttons + "More…" menu)
function repairDoAction(id, to) {
  const req = getRepair(id); if (!req) return;
  const from = repairStatus(req);
  if (to === 'approved' && from === 'pending') return repairApprove(id);
  if (to === 'closed') return openServiceTicketDialog(id);
  transitionRepair(id, to, { source: 'repairs' });
}

// ── Approve: create (or reuse) the Fleet View task, then link it ────
let _pendingRepairApprovalId = null;
let _pendingRepairMode = 'approve';   // 'approve' | 'link'
let _repairApprovalSaving = false;

// Match a request's vessel to a Fleet View vessel. Exact name first, then a
// tolerant match that ignores case, spacing and "MV"/"M/V"/"MY" prefixes.
function _normVesselName(n) {
  return String(n || '').toLowerCase().trim()
    .replace(/^(m\.?\s*\/?\s*[vy]\.?|s\.?\s*\/?\s*v\.?|mt|tug)\s+/, '')
    .replace(/[^a-z0-9]/g, '');
}
function findFleetVesselForRepair(req) {
  const vs = state.vessels || [];
  return vs.find(v => v.name === req.vessel)
      || vs.find(v => _normVesselName(v.name) === _normVesselName(req.vessel))
      || null;
}

// True when an open request should have a Fleet View task but doesn't.
function repairNeedsTask(r) {
  const st = repairStatus(r);
  if (!RW.isOpen(st) || st === 'pending') return false;
  return !(r.convertedTaskId && findTaskById(r.convertedTaskId, r.convertedVesselId));
}

function repairApprove(id) {
  const req = getRepair(id); if (!req) return;
  // Re-approval after a revert/reinstate reuses the existing task — never duplicates it.
  if (req.convertedTaskId && findTaskById(req.convertedTaskId, req.convertedVesselId)) {
    transitionRepair(id, 'approved', { source: 'repairs' });
    return;
  }
  repairApproveViaModal(id, 'approve');
}

// For requests already approved (e.g. before the v2 update, or approved
// without a task) — create the Fleet View task and link it, status unchanged.
function repairCreateTask(id) {
  const req = getRepair(id); if (!req) return;
  if (!repairNeedsTask(req)) { showRepairToast('This request already has a Fleet View task.', null); return; }
  if (!(state.vessels || []).length) { showRepairToast('Add the vessel in Fleet View first.', 'critical'); return; }
  repairApproveViaModal(id, 'link');
}

function onRepairBannerVesselChange(sel) {
  if (sel.value) { state.activeVesselId = sel.value; saveLocal(); }
}

function repairApproveViaModal(repairId, mode) {
  mode = mode || 'approve';
  const req = getRepair(repairId);
  if (!req) return;
  const vessels = state.vessels || [];
  if (!vessels.length) {
    if (mode === 'approve' && confirm('There are no vessels set up in Fleet View, so a tracker task can\'t be created.\n\nApprove this request without a tracker task?')) {
      transitionRepair(repairId, 'approved', { source: 'repairs' });
    }
    return;
  }
  const vessel = findFleetVesselForRepair(req);
  _pendingRepairApprovalId = repairId;
  _pendingRepairMode = mode;
  if (vessel) { state.activeVesselId = vessel.id; saveLocal(); }

  editingTaskId = null;
  document.getElementById('taskModalTitle').textContent = mode === 'link' ? 'Add Repair to Fleet View' : 'Approve → Add to Tracker';
  document.getElementById('tName').value = '[REPAIR] ' + (req.item || '');
  document.getElementById('tAssign').value = (req.assignee && req.assignee.name) || req.convertedAssignee || req.officer || '';
  document.getElementById('tAssignEmail').value = (req.assignee && req.assignee.email) || '';
  document.getElementById('tStatus').value = mode === 'link' ? (RW.taskStatusForRepair(repairStatus(req)) || 'notstarted') : 'notstarted';
  document.getElementById('tPriority').value = req.priority || 'medium';
  document.getElementById('tPct').value = '0';
  document.getElementById('tStart').value = new Date().toISOString().slice(0, 10);
  document.getElementById('tEnd').value = req.dueDate || '';
  document.getElementById('tNotes').value = req.description || '';
  document.getElementById('tParentId').value = '';
  document.getElementById('tEditId').value = '';
  document.getElementById('tRecurring').checked = false;
  document.getElementById('recurringGroup').style.display = 'block';
  document.getElementById('pctLockNote').textContent = '';
  renderTaskStatusUpdatesPanel(null);

  const vesselOpts = '<option value="">— Choose Fleet View vessel —</option>' + vessels.map(v =>
    '<option value="' + escHtml(v.id) + '"' + (vessel && v.id === vessel.id ? ' selected' : '') + '>' + escHtml(v.name) + '</option>').join('');
  const existingBanner = document.getElementById('repairApprovalBanner');
  if (existingBanner) existingBanner.remove();
  const banner = document.createElement('div');
  banner.id = 'repairApprovalBanner';
  banner.className = 'repair-approval-banner';
  banner.innerHTML = '<strong style="color:var(--teal);">' + (mode === 'link' ? 'Adding to Fleet View: ' : 'Approving Repair Request ') + escHtml(trackingIdOf(req)) + '</strong><br>'
    + 'Requested by vessel: <strong>' + escHtml(req.vessel) + '</strong> · Dept: <strong>' + escHtml(req.department || '—') + '</strong>'
    + '<div style="margin:6px 0 2px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">Add task to: '
    + '<select id="rabVessel" class="form-control" style="height:30px;width:auto;min-width:200px;padding:0 8px;font-size:12px;" onchange="onRepairBannerVesselChange(this)">' + vesselOpts + '</select>'
    + (vessel ? '' : '<span style="color:var(--amber);font-weight:600;">No Fleet View vessel named "' + escHtml(req.vessel) + '" — choose one.</span>')
    + '</div>'
    + (mode === 'link'
        ? 'The request keeps its current status (<b>' + escHtml(RW.shortLabel(repairStatus(req))) + '</b>). Click <b>Save Task</b> to create and link the task.'
        : 'Assign an owner and set the due date, then click <b>Save Task</b>. The request is only approved once you save.'
          + '<div style="margin-top:8px;"><button type="button" class="btn btn-ghost" style="font-size:12px;padding:4px 10px;" onclick="repairApproveWithoutTask()">Approve without a tracker task</button></div>');
  const modalEl = document.querySelector('#taskModal .modal');
  if (modalEl) modalEl.insertBefore(banner, modalEl.querySelector('.form-group'));
  openModal('taskModal');
}

function _clearApprovalUi() {
  _pendingRepairApprovalId = null;
  _pendingRepairMode = 'approve';
  const banner = document.getElementById('repairApprovalBanner');
  if (banner) banner.remove();
  document.getElementById('taskModalTitle').textContent = 'Add Task';
}

function repairApproveWithoutTask() {
  const id = _pendingRepairApprovalId;
  closeModal('taskModal'); // cleanup via the override below
  if (id) transitionRepair(id, 'approved', { source: 'repairs' });
}

// Hook into saveTask: approve (or just link) the EXACT task just created.
const _origSaveTask = saveTask;
saveTask = function () {
  const capturedRepairId = _pendingRepairApprovalId;
  const mode = _pendingRepairMode;
  if (capturedRepairId) {
    const sel = document.getElementById('rabVessel');
    if (sel && !sel.value) { alert('Choose which Fleet View vessel this task belongs to.'); sel.focus(); return false; }
    if (sel) state.activeVesselId = sel.value;
    _repairApprovalSaving = true;
  }
  let ok;
  try { ok = _origSaveTask(); } finally { _repairApprovalSaving = false; }
  if (!capturedRepairId) return ok;
  if (!ok) return ok; // validation failed — modal stays open, approval still pending

  const req = getRepair(capturedRepairId);
  const found = findTaskById(_lastSavedTaskId);
  if (req && found) {
    const t = found.task;
    const prevA = req.assignee || {};
    const newAssignee = RW.cleanObj({ name: t.assignee, email: t.assigneeEmail, type: prevA.type || 'crew', company: prevA.company });
    if (mode === 'link') {
      repairEdit(capturedRepairId, {
        convertedTaskId: t.id, convertedVesselId: found.vessel.id,
        assignee: newAssignee, dueDate: t.endDate || null, priority: t.priority
      }, { allowAnyField: true, type: 'link', source: 'repairs', skipTaskPush: true,
           reason: 'Added to Fleet View (' + found.vessel.name + ')' });
      showRepairToast('📋 ' + trackingIdOf(req) + ' added to Fleet View — ' + found.vessel.name, 'teal');
    } else {
      const changes = {};
      if (!RW.sameValue(req.assignee, newAssignee)) changes.assignee = { from: req.assignee || null, to: newAssignee };
      if (!RW.sameValue(req.dueDate, t.endDate)) changes.dueDate = { from: req.dueDate || null, to: t.endDate || null };
      if (!RW.sameValue(req.priority, t.priority)) changes.priority = { from: req.priority || null, to: t.priority };
      changes.convertedTaskId = { from: req.convertedTaskId || null, to: t.id };
      const extra = { convertedTaskId: t.id, convertedVesselId: found.vessel.id, convertedAssignee: t.assignee || null };
      Object.keys(changes).forEach(k => { if (k !== 'convertedTaskId') extra[k] = changes[k].to; });
      transitionRepair(capturedRepairId, 'approved', { extra, changes, source: 'approval' });
    }
  }
  _clearApprovalUi();
  return ok;
};

// Clean up if the approval modal is cancelled; treat closing the comment modal as Cancel.
const _origCloseModal = closeModal;
closeModal = function (id) {
  if (id === 'repairCommentModal' && _rcm) { cancelRepairComment(); return; }
  _origCloseModal(id);
  if (id === 'taskModal' && _pendingRepairApprovalId && !_repairApprovalSaving) _clearApprovalUi();
};

// ── Repair → linked task ─────────────────────────────────────────────
function _pushRepairStatusToTask(req, from, to) {
  const f = findTaskById(req.convertedTaskId, req.convertedVesselId);
  if (!f) return;
  const t = f.task, prev = t.status;
  const next = RW.taskStatusForRepair(to);
  if (!next) return;
  t.status = next;
  if (next === 'complete') { t.pct = 100; if (prev !== 'complete') t.completedAt = new Date().toISOString(); }
  else { t.completedAt = null; if (to === 'pending') t.pct = 0; }
  const tag = '[CANCELLED] ';
  if (to === 'cancelled' && !(t.name || '').startsWith(tag)) t.name = tag + (t.name || '');
  if (from === 'cancelled' && (t.name || '').startsWith(tag)) t.name = t.name.slice(tag.length);
  if (t.parentId) recalcParentFor(f.vessel, t.parentId);
  saveState();
  _rerenderTaskViews();
}

function _pushRepairEditToTask(req, changes) {
  if (!changes) return;
  const f = findTaskById(req.convertedTaskId, req.convertedVesselId);
  if (!f) return;
  const t = f.task;
  let assigneeChanged = false;
  if (changes.assignee) {
    const a = req.assignee || {};
    assigneeChanged = (t.assignee || '') !== (a.name || '') || (t.assigneeEmail || '') !== (a.email || '');
    t.assignee = a.name || '';
    t.assigneeEmail = a.email || '';
  }
  if (changes.priority) t.priority = req.priority;
  if (changes.dueDate) t.endDate = req.dueDate || '';
  if (changes.item && (t.name || '').indexOf('[REPAIR]') >= 0) t.name = t.name.replace(/\[REPAIR\].*$/, '[REPAIR] ' + req.item);
  saveState();
  _rerenderTaskViews();
  if (assigneeChanged && emailConfig.enabled && emailConfig.alertAssign && t.assigneeEmail) {
    sendTaskEmail('Task Assigned', t, f.vessel);
  }
}

// ── Linked task → repair (any Fleet View / Completed-view action) ────
function _snapshotLinkedTasks() {
  return (state.repairRequests || []).filter(r => r.convertedTaskId).map(r => {
    const f = findTaskById(r.convertedTaskId, r.convertedVesselId);
    if (!f) return null;
    const t = f.task;
    return { repairId: r.id, taskId: t.id, vesselId: f.vessel.id, status: t.status || 'notstarted', pct: t.pct,
             completedAt: t.completedAt || null, assignee: t.assignee || '', assigneeEmail: t.assigneeEmail || '',
             priority: t.priority || 'medium', endDate: t.endDate || '', name: t.name };
  }).filter(Boolean);
}

function _pushTaskChangesToRepairs(before) {
  before.forEach(b => {
    const req = getRepair(b.repairId);
    if (!req || req.convertedTaskId !== b.taskId) return;
    const f = findTaskById(b.taskId, b.vesselId);
    if (!f) {
      repairEdit(req.id, { convertedTaskId: null, convertedVesselId: null },
        { allowAnyField: true, type: 'unlink', reason: 'Linked tracker task "' + (b.name || '') + '" was deleted in Fleet View', source: 'task', skipTaskPush: true });
      return;
    }
    const t = f.task;
    const changes = {};
    if ((t.assignee || '') !== b.assignee || (t.assigneeEmail || '') !== b.assigneeEmail) {
      changes.assignee = Object.assign({}, req.assignee || { type: 'crew' }, { name: t.assignee || '', email: t.assigneeEmail || '' });
    }
    if ((t.priority || 'medium') !== b.priority) changes.priority = t.priority;
    if ((t.endDate || '') !== b.endDate) changes.dueDate = t.endDate || null;
    if (Object.keys(changes).length) {
      repairEdit(req.id, changes, { source: 'task', skipTaskPush: true, type: changes.assignee && Object.keys(changes).length === 1 ? 'assign' : 'edit' });
    }

    if ((t.status || 'notstarted') === b.status) return;
    const cur = repairStatus(req);
    const target = RW.repairStatusForTask(t.status, cur);
    if (!target) return;
    const revert = () => {
      const ff = findTaskById(b.taskId, b.vesselId); if (!ff) return;
      Object.assign(ff.task, { status: b.status, pct: b.pct, completedAt: b.completedAt });
      if (ff.task.parentId) recalcParentFor(ff.vessel, ff.task.parentId);
      saveState(); _rerenderTaskViews();
    };
    if (!RW.canTransition(cur, target)) {
      revert();
      showRepairToast('⛔ Repair ' + trackingIdOf(req) + ' is ' + RW.shortLabel(cur) + ' — it can\'t go to ' + RW.shortLabel(target) + '. Task change undone.', 'critical');
      return;
    }
    if (RW.needsReason(cur, target) || target === 'hold') {
      openRepairCommentModal({ repairId: req.id, from: cur, to: target, opts: { source: 'task' }, onCancel: revert,
        context: 'You changed the linked Fleet View task "' + (t.name || '') + '". The repair request needs a reason for this move — or Cancel to undo the task change.' });
      return;
    }
    transitionRepair(req.id, target, { source: 'task' });
  });
}

// Wrap every user action that can change a task, so linked repairs follow.
['saveTask', 'cycleStatus', 'toggleCheck', 'restoreTask', 'restoreCompletedTask',
 'toggleCompletedCheckFromGlobal', 'cyclePriority', 'deleteTask', 'deleteCompletedTask'].forEach(fn => {
  const orig = window[fn];
  if (typeof orig !== 'function') return;
  window[fn] = function () {
    const before = _snapshotLinkedTasks();
    const res = orig.apply(this, arguments);
    try { _pushTaskChangesToRepairs(before); } catch (e) { console.warn('Task→repair sync failed:', e); }
    return res;
  };
});

// ══════════════════════════════════════════════════════
//  COMMENT / REASON MODAL (shared by all reason-required actions)
// ══════════════════════════════════════════════════════
let _rcm = null;
const _rcmQueue = [];

function openCommentModal(cfg) {
  if (_rcm) { _rcmQueue.push(cfg); return; }
  _rcm = cfg;
  document.getElementById('rcmTitle').textContent = cfg.title || 'Add comment';
  document.getElementById('rcmContext').innerHTML = cfg.contextHtml || '';
  const holdGroup = document.getElementById('rcmHoldGroup');
  holdGroup.style.display = cfg.showHold ? '' : 'none';
  if (cfg.showHold) {
    const sel = document.getElementById('rcmHoldCat');
    sel.innerHTML = '<option value="">— Select —</option>' + Object.keys(RW.HOLD_CATEGORIES)
      .map(k => '<option value="' + k + '">' + escHtml(RW.HOLD_CATEGORIES[k]) + '</option>').join('');
    sel.value = cfg.holdCategory || '';
  }
  document.getElementById('rcmReasonLabel').textContent = cfg.reasonLabel || (cfg.required ? 'Reason / comment *' : 'Comment (optional)');
  const ta = document.getElementById('rcmReason');
  ta.value = cfg.defaultReason || '';
  ta.placeholder = cfg.placeholder || 'Why is this change being made? This is recorded permanently in the audit trail.';
  document.getElementById('rcmErr').textContent = '';
  document.getElementById('rcmActor').textContent = currentActor().name;
  document.getElementById('rcmConfirm').textContent = cfg.confirmLabel || 'Confirm';
  openModal('repairCommentModal');
  setTimeout(() => ta.focus(), 60);
}

function _nextComment() { if (_rcmQueue.length) setTimeout(() => openCommentModal(_rcmQueue.shift()), 250); }

function cancelRepairComment() {
  const c = _rcm; _rcm = null;
  _origCloseModal('repairCommentModal');
  if (c && c.onCancel) c.onCancel();
  _nextComment();
}

function confirmRepairComment() {
  const c = _rcm; if (!c) return;
  const reason = document.getElementById('rcmReason').value.trim();
  const holdCat = c.showHold ? document.getElementById('rcmHoldCat').value : '';
  const err = document.getElementById('rcmErr');
  if (c.showHold && !holdCat) { err.textContent = 'Select a hold category.'; return; }
  if (c.required && !reason) { err.textContent = 'A reason is required for this change.'; return; }
  _rcm = null;
  _origCloseModal('repairCommentModal');
  c.onConfirm(reason, holdCat);
  _nextComment();
}

function openRepairCommentModal(o) {
  const req = getRepair(o.repairId); if (!req) return;
  const rule = RW.getTransition(o.from, o.to) || {};
  const badge = s => '<span class="rstat rstat-' + s + '">' + escHtml(RW.shortLabel(s)) + '</span>';
  openCommentModal({
    title: (rule.label || 'Change status') + ' — ' + trackingIdOf(req),
    contextHtml: '<div class="rcm-move">' + badge(o.from) + '<span class="rcm-arrow">→</span>' + badge(o.to) + '</div>'
      + '<div class="rcm-item"><b>' + escHtml(req.item || '') + '</b> · ' + escHtml(req.vessel || '') + '</div>'
      + (o.context ? '<div class="rcm-note">' + escHtml(o.context) + '</div>' : ''),
    showHold: o.to === 'hold',
    holdCategory: (o.opts && o.opts.holdCategory) || '',
    required: RW.needsReason(o.from, o.to),
    confirmLabel: rule.label || 'Confirm',
    onConfirm: (reason, holdCat) => {
      const opts = Object.assign({}, o.opts || {}, { reason: reason });
      if (o.to === 'hold') opts.holdCategory = holdCat;
      if (!transitionRepair(o.repairId, o.to, opts) && o.onCancel) o.onCancel();
    },
    onCancel: o.onCancel
  });
}

// ══════════════════════════════════════════════════════
//  EDIT / REASSIGN MODAL
// ══════════════════════════════════════════════════════
function openRepairEditModal(id) {
  const req = getRepair(id); if (!req) return;
  const a = req.assignee || {};
  document.getElementById('reId').value = id;
  document.getElementById('reTitle').textContent = 'Edit / Reassign — ' + trackingIdOf(req);
  document.getElementById('reItem').value = req.item || '';
  const dept = document.getElementById('reDept');
  if (req.department && ![...dept.options].some(o => o.value === req.department)) {
    dept.insertAdjacentHTML('beforeend', '<option value="' + escHtml(req.department) + '">' + escHtml(req.department) + '</option>');
  }
  dept.value = req.department || '';
  document.getElementById('reDesc').value = req.description || '';
  document.getElementById('rePriority').value = req.priority || 'medium';
  document.getElementById('reSafety').checked = !!req.safetyRisk;
  document.getElementById('reDue').value = req.dueDate || '';
  document.getElementById('reAssignName').value = a.name || req.convertedAssignee || '';
  document.getElementById('reAssignEmail').value = a.email || '';
  document.getElementById('reAssignType').value = a.type || 'crew';
  document.getElementById('reAssignCompany').value = a.company || '';
  document.getElementById('reParts').value = req.partsRequired || '';
  document.getElementById('reReason').value = '';
  document.getElementById('reErr').textContent = '';
  document.getElementById('reLinkNote').textContent = req.convertedTaskId && findTaskById(req.convertedTaskId, req.convertedVesselId)
    ? 'Owner, priority and due date changes are copied to the linked Fleet View task.' : '';
  onRepairAssignTypeChange();
  openModal('repairEditModal');
}

function onRepairAssignTypeChange() {
  const isC = document.getElementById('reAssignType').value === 'contractor';
  document.getElementById('reCompanyGroup').style.display = isC ? '' : 'none';
}

function saveRepairEdit() {
  const id = document.getElementById('reId').value;
  const req = getRepair(id); if (!req) return;
  const err = document.getElementById('reErr');
  const item = document.getElementById('reItem').value.trim();
  const desc = document.getElementById('reDesc').value.trim();
  const email = document.getElementById('reAssignEmail').value.trim();
  if (!item || !desc) { err.textContent = 'Item and description are required.'; return; }
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { err.textContent = 'Assignee email looks invalid.'; return; }
  const type = document.getElementById('reAssignType').value;
  const changes = {
    item: item,
    department: document.getElementById('reDept').value,
    description: desc,
    priority: document.getElementById('rePriority').value,
    safetyRisk: document.getElementById('reSafety').checked,
    dueDate: document.getElementById('reDue').value || null,
    partsRequired: document.getElementById('reParts').value,
    assignee: RW.cleanObj({
      name: document.getElementById('reAssignName').value.trim(),
      email: email, type: type,
      company: type === 'contractor' ? document.getElementById('reAssignCompany').value.trim() : ''
    })
  };
  // A bare type with no name means "unassigned"
  if (changes.assignee && !changes.assignee.name && !changes.assignee.email) changes.assignee = null;
  const onlyAssignee = Object.keys(changes).every(k => k === 'assignee' || RW.sameValue(req[k], changes[k]));
  const built = repairEdit(id, changes, {
    reason: document.getElementById('reReason').value,
    type: onlyAssignee ? 'assign' : 'edit', source: 'repairs'
  });
  if (built.empty) { showRepairToast('No changes to save.', null); closeModal('repairEditModal'); return; }
  if (!built.ok) { err.textContent = built.error || 'Could not save.'; return; }
  closeModal('repairEditModal');
  showRepairToast('✏️ ' + trackingIdOf(req) + ' updated (' + Object.keys(built.changes).map(k => RW.FIELD_LABELS[k] || k).join(', ') + ')', 'teal');
}

function repairSetArchived(id, archived) {
  const req = getRepair(id); if (!req) return;
  if (archived && RW.isOpen(repairStatus(req))) { showRepairToast('Only Closed or Cancelled requests can be archived.', null); return; }
  repairEdit(id, { archived: archived ? true : null }, { allowAnyField: true, type: 'edit', source: 'repairs' });
  showRepairToast(archived ? '🗂 Archived' : '↩ Restored from archive', null);
}

// ── Open / Close submission form ──────────────────────
// New requests are raised from the vessel portal (vesselrepair.html).
function openRepairSubmitForm() {
  showRepairToast('ℹ️ New repair requests are raised from the vessel portal (vesselrepair.html).', null);
}
function closeRepairForm() {}

// ── Filter state ──────────────────────────────────────
function setRepairFilter(type, val) {
  // Kept for older callers: setRepairFilter('status'|'priority', value)
  if (type === 'status') setRepairStatusFilter(val);
  else if (type === 'priority') setRepairPriorityFilter(repairFilter.priority === val ? '' : val);
}
function setRepairStatusFilter(val) {
  repairFilter.status = val || 'open';
  renderRepairFilterState();
  renderRepairKpis();
  renderRepairTable();
}
function setRepairPriorityFilter(val) {
  repairFilter.priority = val || null;
  renderRepairFilterState();
  renderRepairTable();
}
// ── Sort order (remembered on this computer) ─────────
const REPAIR_SORT_KEY = 'vt_repair_sort_v1';
let repairSort = (() => { try { return localStorage.getItem(REPAIR_SORT_KEY) || 'newest'; } catch (e) { return 'newest'; } })();
function repairSortFn() {
  const t = r => r.submittedAt || 0;
  if (repairSort === 'oldest') return (a, b) => t(a) - t(b);
  if (repairSort === 'urgent') return (a, b) => (repairUrgency(a) - repairUrgency(b)) || (t(b) - t(a));
  return (a, b) => t(b) - t(a);   // newest first (default)
}
function setRepairSort(val) {
  repairSort = ['newest', 'oldest', 'urgent'].indexOf(val) >= 0 ? val : 'newest';
  try { localStorage.setItem(REPAIR_SORT_KEY, repairSort); } catch (e) {}
  renderRepairFilterState();
  renderRepairTable();
}
// Clicking the Age header flips newest ↔ oldest.
function toggleRepairAgeSort() { setRepairSort(repairSort === 'newest' ? 'oldest' : 'newest'); }

let _repairSearchTimer = null;
function onRepairSearch(val) {
  clearTimeout(_repairSearchTimer);
  _repairSearchTimer = setTimeout(() => { repairFilter.search = (val || '').trim().toLowerCase(); renderRepairFilterState(); renderRepairTable(); }, 150);
}
function clearRepairFilters() {
  repairFilter.status = 'open'; repairFilter.priority = null; repairFilter.search = '';
  const s = document.getElementById('repairSearch'); if (s) s.value = '';
  const v = document.getElementById('repairVesselFilter'); if (v) v.value = 'all';
  renderRepairFilterState(); renderRepairKpis(); renderRepairTable();
}
// Keep the dropdowns, "Clear filters" link and summary chips in step with repairFilter.
function renderRepairFilterState() {
  const sf = document.getElementById('repairStatusFilter'); if (sf) sf.value = repairFilter.status;
  const pf = document.getElementById('repairPriorityFilter'); if (pf) pf.value = repairFilter.priority || '';
  const so = document.getElementById('repairSortSelect'); if (so) so.value = repairSort;
  const arrow = document.getElementById('repairAgeArrow');
  if (arrow) arrow.textContent = repairSort === 'newest' ? '↓ newest' : repairSort === 'oldest' ? '↑ oldest' : '';
  const ah = document.getElementById('repairAgeHeader'); if (ah) ah.classList.toggle('rq-sorted', repairSort !== 'urgent');
  const vf = document.getElementById('repairVesselFilter');
  const filtered = repairFilter.status !== 'open' || repairFilter.priority || repairFilter.search || (vf && vf.value !== 'all');
  const clr = document.getElementById('repairClearFilters'); if (clr) clr.style.display = filtered ? '' : 'none';
  document.querySelectorAll('#repairKpiStrip .rq-chip').forEach(c => c.classList.toggle('active', c.dataset.filter === repairFilter.status));
}

// ── Main render ───────────────────────────────────────
function renderRepairView() {
  if (!state.repairRequests) state.repairRequests = [];
  renderRepairKpis();
  populateRepairVesselFilter();
  renderRepairFilterState();
  renderRepairTable();
  updateRepairBadge();
}

// Which requests match a filter key (shared by the summary chips, dropdown and table).
function repairMatchesFilter(r, f) {
  const st = repairStatus(r);
  if (f === 'archived') return !!r.archived;
  if (r.archived) return false;
  switch (f) {
    case 'all':       return true;
    case 'open':      return RW.isOpen(st);
    case 'active':    return st === 'approved' || st === 'in_progress';
    case 'overdue':   return isRepairOverdue(r);
    case 'unread':    return unreadVesselNotes(r) > 0;
    case 'critical':  return RW.isOpen(st) && st !== 'completed' && r.priority === 'critical';
    case 'down':      return RW.isOpen(st) && st !== 'completed' && !!(r.troubleshooting && r.troubleshooting.status === 'down');
    case 'notask':    return repairNeedsTask(r);
    default:          return st === f;
  }
}

// One line of clickable counts; zero counts are hidden.
function renderRepairKpis() {
  const el = document.getElementById('repairKpiStrip'); if (!el) return;
  const all = state.repairRequests || [];
  const n = f => all.filter(r => repairMatchesFilter(r, f)).length;
  const chips = [
    { f: 'pending',   label: 'Needs review',          tone: 'amber' },
    { f: 'active',    label: 'Approved / in progress', tone: 'teal' },
    { f: 'hold',      label: 'On hold',               tone: 'gray' },
    { f: 'completed', label: 'Awaiting verification', tone: 'purple' },
    { f: 'critical',  label: '⚑ Critical',            tone: 'red' },
    { f: 'down',      label: '⛔ Out of service',      tone: 'red' },
    { f: 'overdue',   label: '⚠ Overdue',             tone: 'red' },
    { f: 'unread',    label: '💬 Unread messages',     tone: 'teal' },
    { f: 'notask',    label: '📋 Not in Fleet View',   tone: 'gray' }
  ].map(c => Object.assign(c, { count: n(c.f) })).filter(c => c.count);
  el.innerHTML = chips.length
    ? chips.map(c => `<button class="rq-chip rq-${c.tone}${repairFilter.status === c.f ? ' active' : ''}" data-filter="${c.f}"
          onclick="setRepairStatusFilter(repairFilter.status === '${c.f}' ? 'open' : '${c.f}')"><b>${c.count}</b> ${c.label}</button>`).join('')
    : '<span class="rq-allclear">✓ Nothing waiting on the office right now.</span>';
}

function populateRepairVesselFilter() {
  const sel = document.getElementById('repairVesselFilter');
  if (!sel) return;
  const currentVal = sel.value;
  const vessels = [...new Set((state.repairRequests||[]).map(r=>r.vessel).filter(Boolean))].sort();
  sel.innerHTML = '<option value="all">All vessels</option>' +
    vessels.map(v => `<option value="${escHtml(v)}"${v===currentVal?' selected':''}>${escHtml(v)}</option>`).join('');
}

// Most urgent first: critical / out of service / safety → overdue → needs review
// → unread messages → awaiting verification → everything else; newest first within a group.
function repairUrgency(r) {
  const st = repairStatus(r);
  if (!RW.isOpen(st)) return 9;
  const working = st !== 'completed';
  if (working && (r.priority === 'critical' || r.safetyRisk || (r.troubleshooting && r.troubleshooting.status === 'down'))) return 0;
  if (isRepairOverdue(r)) return 1;
  if (st === 'pending') return 2;
  if (unreadVesselNotes(r)) return 3;
  if (st === 'completed') return 4;
  return 5;
}

function repairAge(ts) {
  if (!ts) return '—';
  const m = Math.max(0, Math.round((Date.now() - ts) / 60000));
  if (m < 60) return m <= 1 ? 'just now' : m + ' min ago';
  const h = Math.round(m / 60); if (h < 24) return h + ' h ago';
  const d = Math.round(h / 24); if (d < 60) return d + (d === 1 ? ' day ago' : ' days ago');
  const mo = Math.round(d / 30); if (mo < 24) return mo + ' months ago';
  return Math.round(mo / 12) + ' years ago';
}

const _ACTION_CLASS = { approved:'ract-approve', in_progress:'ract-start', completed:'ract-complete', closed:'ract-close', hold:'ract-hold', pending:'ract-hold', cancelled:'ract-delete' };

function renderRepairTable() {
  const tbody = document.getElementById('repairTableBody');
  const emptyEl = document.getElementById('repairEmpty');
  if (!tbody) return;

  const vesselFilter = document.getElementById('repairVesselFilter')?.value || 'all';
  const q = repairFilter.search || '';
  const rows = (state.repairRequests || []).filter(r => {
    if (!repairMatchesFilter(r, repairFilter.status)) return false;
    if (repairFilter.priority && r.priority !== repairFilter.priority) return false;
    if (vesselFilter !== 'all' && r.vessel !== vesselFilter) return false;
    if (q) {
      const hay = [trackingIdOf(r), r.item, r.description, r.vessel, r.department, r.officer, assigneeName(r),
                   r.assignee && r.assignee.company].join(' ').toLowerCase();
      if (hay.indexOf(q) < 0) return false;
    }
    return true;
  }).sort(repairSortFn());

  const countEl = document.getElementById('repairResultCount');
  if (countEl) countEl.textContent = rows.length + (rows.length === 1 ? ' request' : ' requests');

  if (!rows.length) {
    tbody.innerHTML = '';
    if (emptyEl) {
      emptyEl.style.display = 'flex';
      const none = !(state.repairRequests || []).length;
      document.getElementById('repairEmptyTitle').textContent = none ? 'No repair requests yet' : 'Nothing matches';
      document.getElementById('repairEmptyText').textContent = none
        ? 'Requests submitted from the vessel portal appear here in real time.'
        : 'No repair requests match these filters.';
    }
    return;
  }
  if (emptyEl) emptyEl.style.display = 'none';

  const PRI_MAP = {
    critical: '<span class="rpri rpri-critical">⚑ Critical</span>',
    high:     '<span class="rpri rpri-high">▲ High</span>',
    medium:   '<span class="rpri rpri-medium">■ Medium</span>',
    low:      '<span class="rpri rpri-low">▼ Low</span>'
  };

  rows.forEach(r => { if (_openRepairDetailIds.has(r.id)) _markNotesSeen(r.id); });
  setTimeout(() => rows.forEach(r => { if (_openRepairDetailIds.has(r.id)) renderRepairPhotosInto(r.id); }), 0);

  tbody.innerHTML = rows.map(r => {
    const st = repairStatus(r);
    const tid = trackingIdOf(r);
    const open = _openRepairDetailIds.has(r.id);
    const unreadN = unreadVesselNotes(r);
    const noteCount = RW.listNotes(r.notes).length;
    const photoN = RepairPhotos.count(r.photos);
    const eq = r.troubleshooting && r.troubleshooting.status;
    const owner = assigneeName(r);
    const overdue = isRepairOverdue(r);

    const markers = [
      eq && eq !== 'operational' && RW.isOpen(st)
        ? `<span class="eq-chip eq-${eq}" title="${escHtml(RW.EQUIP_STATUS[eq].label)}${r.troubleshooting.workaround ? ' — workaround: ' + escHtml(r.troubleshooting.workaround) : ''}">${RW.EQUIP_STATUS[eq].icon} ${escHtml(RW.EQUIP_STATUS[eq].short)}</span>` : '',
      unreadN ? `<span class="note-badge" id="rnb-${r.id}" title="${unreadN} new message(s) from the vessel">💬 ${unreadN} new</span>`
        : noteCount ? `<span class="rq-mini" title="${noteCount} message(s)">💬 ${noteCount}</span>` : '',
      photoN ? `<span class="rq-mini" title="${photoN} photo(s)">📷 ${photoN}</span>` : ''
    ].join('');

    const itemCell = `<div class="rq-item">${escHtml(r.item || '—')}</div>
      <div class="rq-sub"><span class="rq-tid">${escHtml(tid)}</span>${r.department ? '<span class="rq-dept">· ' + escHtml(r.department) + '</span>' : ''}${markers}</div>`;
    const priorityCell = (PRI_MAP[r.priority] || escHtml(r.priority || '—'))
      + (r.safetyRisk ? ' <span class="rq-risk" title="Safety / operational risk">⚠</span>' : '');
    const ownerCell = `<div class="rq-owner${owner ? '' : ' rq-dim'}">${owner ? escHtml(owner) : 'Unassigned'}</div>`
      + (r.dueDate ? `<div class="rdue${overdue ? ' rdue-over' : ''}">${overdue ? '⚠ ' : ''}Due ${fmtDue(r.dueDate)}</div>` : '');
    const ageCell = `<div title="Submitted ${escHtml(fmtDateTime(r.submittedAt))}${r.officer ? ' by ' + escHtml(r.officer) : ''}">${repairAge(r.submittedAt)}</div>
      <div class="rq-sub">${escHtml(r.officer || '')}</div>`;
    const statusCell = `<span class="rstat rstat-${st}">${escHtml(RW.shortLabel(st))}</span>`
      + (st === 'hold' && r.holdCategory ? `<div class="rstat-sub">${escHtml(RW.HOLD_CATEGORIES[r.holdCategory] || r.holdCategory)}</div>` : '')
      + (st === 'completed' && r.completedFromVessel ? '<div class="rstat-sub">Reported by vessel</div>' : '');

    // One main action; everything else lives in the ⋯ menu.
    const primary = RW.allowedTargets(st).find(t => t.primary);
    const mainBtn = repairNeedsTask(r) && st !== 'completed'
      ? `<button class="ract-btn ract-start" onclick="event.stopPropagation();repairCreateTask('${r.id}')" title="This request has no Fleet View task — create one for planning">📋 Add to Fleet View</button>`
      : primary ? `<button class="ract-btn ${_ACTION_CLASS[primary.to] || ''}" onclick="event.stopPropagation();repairDoAction('${r.id}','${primary.to}')">${RW.STATUS_META[primary.to].icon} ${escHtml(primary.label)}</button>` : '';
    const moreBtn = `<button class="rq-more" onclick="event.stopPropagation();openRepairRowMenu(this,'${r.id}')" title="More actions" aria-haspopup="menu">⋯</button>`;

    const linked = r.convertedTaskId ? findTaskById(r.convertedTaskId, r.convertedVesselId) : null;
    const a = r.assignee || {};
    const detail = (lbl, val, full) => `<div class="rdl-item"${full ? ' style="grid-column:1/-1;"' : ''}><div class="rdl-label">${lbl}</div><div class="rdl-val">${val}</div></div>`;

    return `<tr id="rrow-${r.id}" class="rq-row${overdue ? ' repair-row-overdue' : ''}${open ? ' rq-open' : ''}" onclick="toggleRepairDetail('${r.id}')">
      <td class="rq-caret">${open ? '▾' : '▸'}</td>
      <td>${itemCell}</td>
      <td class="rq-vessel">${escHtml(r.vessel || '—')}</td>
      <td>${priorityCell}</td>
      <td>${ownerCell}</td>
      <td class="rq-age">${ageCell}</td>
      <td>${statusCell}</td>
      <td><div class="rq-actions">${mainBtn}${moreBtn}</div></td>
    </tr>
    <tr class="repair-detail-row" id="rdetail-${r.id}" style="display:${open ? 'table-row' : 'none'};">
      <td colspan="8" class="repair-detail-cell">
        <div class="repair-detail-inner">
          ${detail('Description', `<span style="line-height:1.6;white-space:pre-wrap;">${escHtml(r.description||'—')}</span>`, true)}
          ${r.troubleshooting ? detail('Initial Troubleshooting (from vessel)', renderTroubleshootingHtml(r), true) : ''}
          ${detail('Submitted', `${escHtml(r.officer||'—')}<div style="font-size:11px;color:var(--text-dim);">${fmtDateTime(r.submittedAt)} · ${escHtml(tid)}</div>`)}
          ${detail('Status', `${escHtml(RW.label(st))}${r.statusChangedBy ? `<div style="font-size:11px;color:var(--text-dim);">by ${escHtml(r.statusChangedBy)} · ${fmtDateTime(r.statusChangedAt)}</div>` : ''}`)}
          ${detail('Assigned To', owner ? `${escHtml(owner)}${a.company ? ' — ' + escHtml(a.company) : ''}<div style="font-size:11px;color:var(--text-dim);">${escHtml(RW.ASSIGNEE_TYPES[a.type] || '')}${a.email ? ' · ' + escHtml(a.email) : ''}</div>` : '<span style="color:var(--text-dim);">Unassigned</span>')}
          ${detail('Due Date', r.dueDate ? `<span class="${overdue ? 'rdue-over' : ''}">${fmtDue(r.dueDate)}${overdue ? ' — OVERDUE' : ''}</span>` : '<span style="color:var(--text-dim);">Not set</span>')}
          ${r.safetyRisk ? detail('Safety / Op Risk', '<span style="color:var(--red);font-weight:700;">⚠️ Yes — escalated</span>') : ''}
          ${r.partsRequired ? detail('Parts Required', `<span style="white-space:pre-wrap;">${escHtml(r.partsRequired)}</span>`, true) : ''}
          ${st === 'hold' ? detail('Hold Reason', `<b>${escHtml(RW.HOLD_CATEGORIES[r.holdCategory] || 'Other')}</b>${r.holdReason ? ' — ' + escHtml(r.holdReason) : ''}`, true) : ''}
          ${st === 'cancelled' && r.cancelReason ? detail('Cancellation Reason', escHtml(r.cancelReason), true) : ''}
          ${linked ? detail('Fleet View Task', `<span style="color:var(--teal);font-weight:600;">✓ ${escHtml(linked.task.name || '')}</span> <span style="font-size:11px;color:var(--text-dim);">(${escHtml(linked.vessel.name)} · ${escHtml(linked.task.status||'')})</span>`)
            : repairNeedsTask(r) ? detail('Fleet View Task', `<span style="color:var(--amber);font-weight:600;">Not in Fleet View${r.convertedTaskId ? ' (linked task was deleted)' : ''}</span> <button class="ract-btn ract-start" style="margin-left:6px;" onclick="event.stopPropagation();repairCreateTask('${r.id}')">📋 Add to Fleet View</button>`) : ''}
          ${r.completedAt ? detail('Completed', `${fmtDateTime(r.completedAt)}${r.completedBy ? ' · ' + escHtml(r.completedBy) : ''}`) : ''}
          ${r.closedAt ? detail('Closed / Verified', `${fmtDateTime(r.closedAt)}${r.closedBySupervisor ? ' · ' + escHtml(r.closedBySupervisor) : ''}`) : ''}
          <div class="rdl-item" style="grid-column:1/-1;" id="rphotos-${r.id}"></div>
          <div class="rdl-item" style="grid-column:1/-1;">${renderRepairNotesBlock(r)}</div>
          <div class="rdl-item" style="grid-column:1/-1;">${renderStatusUpdatesBlock(r)}</div>
          <div class="rdl-item" style="grid-column:1/-1;">${renderRepairHistoryBlock(r)}</div>
        </div>
      </td>
    </tr>`;
  }).join('');
}

// ── ⋯ menus (row actions and page header) ──────────────
let _rqMenu = null;
function _closeRqMenu() { if (_rqMenu) { _rqMenu.remove(); _rqMenu = null; } }
document.addEventListener('click', e => { if (_rqMenu && !_rqMenu.contains(e.target)) _closeRqMenu(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') _closeRqMenu(); });
window.addEventListener('resize', _closeRqMenu);
document.addEventListener('scroll', _closeRqMenu, true);

// items: [{ label, onClick, hint?, danger? } | '-' (separator) | { heading }]
function _openRqMenu(anchor, items) {
  _closeRqMenu();
  const m = document.createElement('div');
  m.className = 'rq-menu'; m.setAttribute('role', 'menu');
  items.forEach(it => {
    if (it === '-') { m.insertAdjacentHTML('beforeend', '<div class="rq-menu-sep"></div>'); return; }
    if (it.heading) { m.insertAdjacentHTML('beforeend', '<div class="rq-menu-head">' + escHtml(it.heading) + '</div>'); return; }
    const b = document.createElement('button');
    b.type = 'button'; b.setAttribute('role', 'menuitem');
    b.className = 'rq-menu-item' + (it.danger ? ' rq-danger' : '');
    b.innerHTML = escHtml(it.label) + (it.hint ? '<span class="rq-menu-hint">' + escHtml(it.hint) + '</span>' : '');
    b.onclick = e => { e.stopPropagation(); _closeRqMenu(); it.onClick(); };
    m.appendChild(b);
  });
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect();
  const mw = m.offsetWidth, mh = m.offsetHeight;
  let left = Math.min(window.innerWidth - mw - 8, r.right - mw);
  let top = r.bottom + 4;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 4);
  m.style.left = Math.max(8, left) + 'px'; m.style.top = top + 'px';
  _rqMenu = m;
  const first = m.querySelector('.rq-menu-item'); if (first) first.focus();
}

function openRepairRowMenu(anchor, id) {
  const r = getRepair(id); if (!r) return;
  const st = repairStatus(r);
  const primary = RW.allowedTargets(st).find(t => t.primary);
  const shownAsMain = repairNeedsTask(r) && st !== 'completed' ? 'notask' : primary && primary.to;
  const items = [];
  if (RW.isOpen(st)) items.push({ label: '✎ Edit / Reassign', onClick: () => openRepairEditModal(id) });
  if (shownAsMain === 'notask' && primary) items.push({ label: RW.STATUS_META[primary.to].icon + ' ' + primary.label, onClick: () => repairDoAction(id, primary.to) });
  if (repairNeedsTask(r) && shownAsMain !== 'notask') items.push({ label: '📋 Add to Fleet View', onClick: () => repairCreateTask(id) });
  const others = RW.allowedTargets(st).filter(t => !t.primary);
  if (others.length) {
    items.push('-', { heading: 'Change status' });
    others.forEach(t => items.push({ label: t.label, hint: t.reason ? 'reason needed' : '', danger: t.to === 'cancelled', onClick: () => repairDoAction(id, t.to) }));
  }
  items.push('-');
  if (!RW.isOpen(st)) items.push({ label: r.archived ? '↩ Unarchive' : '🗂 Archive', onClick: () => repairSetArchived(id, !r.archived) });
  items.push({ label: '🖨 Print service ticket', onClick: () => printRepairTicket(id) });
  items.push({ label: '🔗 Copy office link', onClick: () => copyRepairLink(id, 'office') });
  items.push({ label: '🚢 Copy vessel link', onClick: () => copyRepairLink(id, 'vessel') });
  _openRqMenu(anchor, items);
}

function openRepairHeaderMenu(anchor) {
  _openRqMenu(anchor, [
    { label: '🚢 Copy vessel portal link', onClick: copyVesselPortalLink },
    { label: '📷 Photo storage', onClick: openPhotoStorageModal }
  ]);
}

function copyVesselPortalLink() {
  const url = location.origin + location.pathname.replace(/[^/]*$/, '') + 'vesselrepair.html';
  const done = () => showRepairToast('🔗 Vessel portal link copied — send it to the vessels', 'teal');
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done).catch(() => window.prompt('Copy this link:', url));
  else window.prompt('Copy this link:', url);
}

// ── Audit trail (append-only history) ─────────────────
function renderRepairHistoryBlock(r) {
  const items = RW.listHistory(r.history).reverse();
  const body = items.length
    ? `<div class="audit-trail">${items.map(h => `
        <div class="audit-item audit-${escHtml(h.type || '')}">
          <div class="audit-when">${fmtDateTime(h.ts)}</div>
          <div class="audit-who">${escHtml(h.actor || 'Unknown')}</div>
          <div class="audit-what">${escHtml(RW.describeHistory(h))}</div>
        </div>`).join('')}</div>`
    : `<div class="status-update-empty">No recorded history yet (requests created before the audit trail was introduced start here).</div>`;
  return `<div class="rdl-label" style="margin-bottom:6px;">Audit Trail <span style="text-transform:none;letter-spacing:0;color:var(--text-dim);font-weight:400;">— permanent record, newest first</span></div>${body}`;
}

// ── Status Updates (dated progress log for open tasks) ─────────
function renderStatusUpdatesBlock(r) {
  const updates = RW.listUpdates(r.statusUpdates);
  const isOpen = RW.isOpen(repairStatus(r));

  const historyHtml = updates.length
    ? `<div class="status-update-list">${updates.map(u => `
        <div class="status-update-item${u.retracted ? ' retracted' : ''}">
          <div class="status-update-date">${formatUpdateTimestamp(u.ts)}${u.by ? ' · ' + escHtml(u.by) : ''}</div>
          <div class="status-update-text">${escHtml(u.text)}${u.retracted ? `<div class="status-update-retract-note">Retracted by ${escHtml(u.retracted.by || '—')} — ${escHtml(u.retracted.reason || '')}</div>` : ''}</div>
          ${isOpen && !u.retracted ? `<button class="status-update-del" title="Retract this entry (kept in the audit trail)" onclick="event.stopPropagation();retractStatusUpdate('${r.id}','${escHtml(u.key)}')">✕</button>` : ''}
        </div>`).join('')}</div>`
    : `<div class="status-update-empty">No status updates logged yet.</div>`;

  const addRowHtml = isOpen ? `
      <div class="status-update-add-row" onclick="event.stopPropagation();">
        <input type="text" class="status-update-input" id="su-input-${r.id}"
               placeholder="e.g. Parts cleared customs, work underway…"
               onkeydown="if(event.key==='Enter'){event.preventDefault();addStatusUpdate('${r.id}');}">
        <button class="btn ract-btn ract-approve" style="padding:6px 14px;" onclick="addStatusUpdate('${r.id}')">+ Add Update</button>
      </div>` : '';

  return `
    <div class="rdl-label" style="margin-bottom:6px;">Status Updates / Progress Log</div>
    ${historyHtml}
    ${addRowHtml}
  `;
}

function formatUpdateTimestamp(ts) {
  return new Date(ts).toLocaleString('en-GB', { day:'2-digit', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit' });
}

function addStatusUpdate(repairId) {
  const req = getRepair(repairId);
  if (!req) return;
  const input = document.getElementById('su-input-' + repairId);
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  const a = currentActor();
  const key = newPushKey(), hk = newPushKey();
  const entry = { id: key, ts: serverTs(), text: text, by: a.name, uid: a.uid };
  const updates = {};
  updates['statusUpdates/' + key] = entry;
  updates['history/' + hk] = RW.historyEntry(a, 'progress', { text: text }, serverTs());
  _applyLocal(req, { ['statusUpdates/' + key]: Object.assign({}, entry, { ts: Date.now() }) }, hk,
              RW.historyEntry(a, 'progress', { text: text }, Date.now()));
  writeRepair(repairId, updates).catch(() => {});
  input.value = '';
  _openRepairDetailIds.add(repairId);
  _afterRepairChange(repairId);
  showRepairToast('📝 Status update logged for ' + trackingIdOf(req), 'teal');
}

// Entries are never deleted — they are marked as retracted, with a reason.
function retractStatusUpdate(repairId, key) {
  const req = getRepair(repairId); if (!req) return;
  const u = RW.listUpdates(req.statusUpdates).find(x => x.key === key); if (!u) return;
  openCommentModal({
    title: 'Retract progress note — ' + trackingIdOf(req),
    contextHtml: '<div class="rcm-note">"' + escHtml(u.text) + '"</div>',
    required: true, confirmLabel: 'Retract',
    onConfirm: reason => {
      const a = currentActor();
      const hk = newPushKey();
      const updates = {};
      updates['statusUpdates/' + key + '/retracted'] = { ts: serverTs(), by: a.name, uid: a.uid, reason: reason };
      updates['history/' + hk] = RW.historyEntry(a, 'progress_retract', { text: u.text, reason: reason }, serverTs());
      _applyLocal(req, { ['statusUpdates/' + key + '/retracted']: { ts: Date.now(), by: a.name, uid: a.uid, reason: reason } }, hk,
                  RW.historyEntry(a, 'progress_retract', { text: u.text, reason: reason }, Date.now()));
      writeRepair(repairId, updates).catch(() => {});
      _openRepairDetailIds.add(repairId);
      _afterRepairChange(repairId);
    }
  });
}

// ══════════════════════════════════════════════════════
//  FLEET VIEW: STATUS UPDATES (shared with Repair Requests)
// ══════════════════════════════════════════════════════
// A Fleet View task that originated from an approved repair request shows
// that repair's progress log (same record, same renderer). Standalone tasks
// keep their own log on the task record.

function getLinkedRepairForTask(taskId) {
  return (state.repairRequests || []).find(r => r.convertedTaskId === taskId);
}

function renderTaskStatusUpdatesPanel(taskId) {
  const wrap = document.getElementById('taskStatusUpdatesWrap');
  if (!wrap) return;
  if (!taskId) { wrap.style.display = 'none'; wrap.innerHTML = ''; return; }

  const linkedRepair = getLinkedRepairForTask(taskId);
  if (linkedRepair) {
    wrap.style.display = 'block';
    wrap.innerHTML = `<div class="linked-repair-note">🔗 Linked to repair request <a href="#${escHtml(trackingIdOf(linkedRepair))}" onclick="event.preventDefault();closeModal('taskModal');openRepairByRef('${linkedRepair.id}')"><b>${escHtml(trackingIdOf(linkedRepair))}</b></a> — status, owner, priority and due date stay in sync.</div>`
      + renderStatusUpdatesBlock(linkedRepair);
    return;
  }

  const vessel = getActiveVessel();
  const task = vessel && (vessel.tasks || []).find(t => t.id === taskId);
  if (!task) { wrap.style.display = 'none'; wrap.innerHTML = ''; return; }
  wrap.style.display = 'block';
  wrap.innerHTML = renderTaskOwnStatusUpdatesBlock(task);
}

function _refreshTaskModalIfLinkedRepair(repairId) {
  const modal = document.getElementById('taskModal');
  if (!modal || !modal.classList.contains('open')) return;
  const openTaskId = document.getElementById('tEditId')?.value;
  if (!openTaskId) return;
  const linked = getLinkedRepairForTask(openTaskId);
  if (linked && linked.id === repairId) renderTaskStatusUpdatesPanel(openTaskId);
}

function renderTaskOwnStatusUpdatesBlock(t) {
  const updates = (t.statusUpdates || []).slice().sort((a, b) => a.ts - b.ts);
  const isOpen = t.status !== 'complete';

  const historyHtml = updates.length
    ? `<div class="status-update-list">${updates.map(u => `
        <div class="status-update-item">
          <div class="status-update-date">${formatUpdateTimestamp(u.ts)}</div>
          <div class="status-update-text">${escHtml(u.text)}</div>
          ${isOpen ? `<button class="status-update-del" title="Remove update" onclick="event.stopPropagation();deleteTaskStatusUpdate('${t.id}','${u.id}')">✕</button>` : ''}
        </div>`).join('')}</div>`
    : `<div class="status-update-empty">No status updates logged yet.</div>`;

  const addRowHtml = isOpen ? `
      <div class="status-update-add-row" onclick="event.stopPropagation();">
        <input type="text" class="status-update-input" id="tsu-input-${t.id}"
               placeholder="e.g. Parts cleared customs, work underway…"
               onkeydown="if(event.key==='Enter'){event.preventDefault();addTaskStatusUpdate('${t.id}');}">
        <button class="btn ract-btn ract-approve" style="padding:6px 14px;" onclick="addTaskStatusUpdate('${t.id}')">+ Add Update</button>
      </div>` : '';

  return `
    <div class="rdl-label" style="margin-bottom:6px;">Status Updates / Progress Log</div>
    ${historyHtml}
    ${addRowHtml}
  `;
}

function addTaskStatusUpdate(taskId) {
  const vessel = getActiveVessel(); if (!vessel) return;
  const task = (vessel.tasks || []).find(t => t.id === taskId); if (!task) return;
  const input = document.getElementById('tsu-input-' + taskId); if (!input) return;
  const text = input.value.trim(); if (!text) return;
  if (!task.statusUpdates) task.statusUpdates = [];
  task.statusUpdates.push({ id: uid(), ts: Date.now(), text, by: currentActor().name });
  saveState();
  input.value = '';
  renderTaskStatusUpdatesPanel(taskId);
  showToast('📝 Status update logged');
}

function deleteTaskStatusUpdate(taskId, updateId) {
  const vessel = getActiveVessel(); if (!vessel) return;
  const task = (vessel.tasks || []).find(t => t.id === taskId); if (!task) return;
  if (!task.statusUpdates) return;
  task.statusUpdates = task.statusUpdates.filter(u => u.id !== updateId);
  saveState();
  renderTaskStatusUpdatesPanel(taskId);
}

// "Work Carried Out" text for the service ticket — retracted entries excluded.
function buildWorkCarriedOutText(req) {
  const updates = RW.listUpdates(req.statusUpdates).filter(u => !u.retracted);
  const lines = updates.map(u => `• ${formatUpdateTimestamp(u.ts)} — ${u.text}`);
  if (req.serviceNotes && req.serviceNotes.trim()) {
    const when = req.completedAt || req.closedAt;
    const label = when ? `Final Summary (${formatUpdateTimestamp(when)})` : 'Summary';
    lines.push(`• ${label} — ${req.serviceNotes.trim()}`);
  }
  return lines.join('\n');
}

function toggleRepairDetail(id) {
  const row = document.getElementById('rdetail-'+id);
  if (!row) return;
  const willOpen = row.style.display === 'none';
  row.style.display = willOpen ? 'table-row' : 'none';
  const head = document.getElementById('rrow-' + id);
  if (head) { head.classList.toggle('rq-open', willOpen); const c = head.querySelector('.rq-caret'); if (c) c.textContent = willOpen ? '▾' : '▸'; }
  if (willOpen) {
    _openRepairDetailIds.add(id);
    renderRepairPhotosInto(id);
    if (unreadVesselNotes(getRepair(id) || {})) {
      _markNotesSeen(id);
      const b = document.getElementById('rnb-' + id); if (b) b.remove();
      updateRepairBadge();
      if (currentView === 'repairs') renderRepairKpis();
    }
  }
  else _openRepairDetailIds.delete(id);
}

// Hard delete is no longer offered: every request carries an append-only
// audit trail. Use "Cancel Request" (with a reason) and then Archive.
function repairDelete(id) {
  showRepairToast('Requests can\'t be deleted — use "Cancel Request" (More…), then Archive.', null);
}

// Kept for backward compatibility with any old inline handlers.
function repairAction(id, action) {
  const map = { approve: 'approved', hold: 'hold', close: 'closed' };
  if (action === 'archive') return repairSetArchived(id, true);
  if (map[action]) repairDoAction(id, map[action]);
}

// ── Patch renderDashboard to show pending repair alerts ──
const _origRenderDashboard = renderDashboard;
renderDashboard = function() {
  _origRenderDashboard();
  _appendRepairDashboardSection();
};

function _appendRepairDashboardSection() {
  const dv = document.getElementById('dashboardView');
  if (!dv) return;
  const pending = (state.repairRequests||[]).filter(r => repairStatus(r) === 'pending' && !r.archived);
  if (!pending.length) return;

  const rows = pending.slice(0, 8).map(r => {
    const PRI_COL = { critical:'var(--red)', high:'var(--red)', medium:'var(--amber)', low:'var(--green)' };
    const ts = r.submittedAt ? new Date(r.submittedAt).toLocaleString('en-GB',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'}) : '—';
    return `<tr style="cursor:pointer;" onclick="openRepairByRef('${r.id}')" title="Open ${escHtml(trackingIdOf(r))}">
      <td><span style="color:var(--teal);font-weight:600;">${escHtml(r.vessel||'—')}</span></td>
      <td>${escHtml(r.department||'—')}</td>
      <td style="font-weight:500;">${escHtml(r.item||'—')}</td>
      <td style="color:${PRI_COL[r.priority]||'inherit'};font-weight:700;">${(r.priority||'').charAt(0).toUpperCase()+(r.priority||'').slice(1)}</td>
      <td>${r.safetyRisk?'<span style="color:var(--red);font-weight:700;">⚠️ YES</span>':'—'}</td>
      <td style="font-size:11px;font-family:\'DM Mono\',monospace;color:var(--text-sec);">${ts}</td>
    </tr>`;
  }).join('');

  const section = document.createElement('div');
  section.style.cssText = 'margin-top:0;margin-bottom:24px;';
  section.innerHTML = `
    <div class="alerts-section" style="margin-top:20px;">
      <div class="section-title">
        🛠️ Active Maintenance Alerts
        <span style="font-family:var(--font-mono,'DM Mono',monospace);font-size:11px;color:var(--red);margin-left:6px;">${pending.length} pending</span>
      </div>
      <div class="alerts-panel">
        <table class="alert-table">
          <thead><tr><th>Vessel</th><th>Department</th><th>Item</th><th>Priority</th><th>Safety Risk</th><th>Submitted</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
        <div style="padding:10px 16px;border-top:1px solid var(--border);display:flex;align-items:center;gap:10px;">
          <button class="btn btn-ghost" style="font-size:12px;" onclick="switchView('repairs')">
            View All Repair Requests →
          </button>
          ${pending.length > 8 ? `<span style="font-size:12px;color:var(--text-dim);">+${pending.length - 8} more not shown</span>` : ''}
        </div>
      </div>
    </div>`;
  dv.appendChild(section);
}

// ══════════════════════════════════════════════════════
//  MESSAGES — two-way vessel ↔ office thread per request
//  fleet_repairs/{id}/notes/{key} = { ts, from, author, uid?, text }
//  Append-only (database rules). "Read" state is kept per device.
// ══════════════════════════════════════════════════════
function _notesSeen() { try { return JSON.parse(localStorage.getItem('vt_notes_seen_v1') || '{}'); } catch (e) { return {}; } }
function _lastNoteTs(r, from) {
  return RW.listNotes(r && r.notes).filter(n => !from || n.from === from).reduce((a, n) => Math.max(a, n.ts || 0), 0);
}
function unreadVesselNotes(r) {
  if (!r || !r.notes) return 0;
  try {
    const seen = _notesSeen()[r.id] || 0;
    return RW.listNotes(r.notes).filter(n => n.from === 'vessel' && (n.ts || 0) > seen).length;
  } catch (e) { return 0; }   // called before the module has initialised
}
function _markNotesSeen(id) {
  const r = getRepair(id); if (!r) return;
  const last = _lastNoteTs(r, 'vessel'); if (!last) return;
  const m = _notesSeen(); if ((m[id] || 0) >= last) return;
  m[id] = last;
  try { localStorage.setItem('vt_notes_seen_v1', JSON.stringify(m)); } catch (e) {}
}

function renderRepairNotesBlock(r) {
  const notes = RW.listNotes(r.notes);
  const thread = notes.length
    ? `<div class="note-thread" id="note-thread-${r.id}">${notes.map(n => `
        <div class="note-msg note-${n.from === 'office' ? 'office' : 'vessel'}">
          <div class="note-meta">${n.from === 'office' ? '🏢' : '🚢'} <b>${escHtml(n.author || '')}</b> · ${formatUpdateTimestamp(n.ts || Date.now())}</div>
          <div class="note-text">${escHtml(n.text)}</div>
        </div>`).join('')}</div>`
    : `<div class="status-update-empty">No messages yet. Ask the vessel a question or send an update — they'll see it under <b>Track Status</b> in the vessel portal.</div>`;
  return `
    <div class="rdl-label" style="margin-bottom:6px;">Messages with ${escHtml(r.vessel || 'vessel')}</div>
    ${thread}
    <div class="note-compose" onclick="event.stopPropagation();">
      <textarea class="status-update-input note-input" id="notes-input-${r.id}" rows="2" maxlength="${RW.NOTE_MAX}"
        placeholder="Message to ${escHtml(r.vessel || 'the vessel')}… (Ctrl+Enter to send)"
        onkeydown="if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)){event.preventDefault();sendRepairNote('${r.id}');}"></textarea>
      <button class="btn ract-btn ract-approve" style="padding:6px 14px;align-self:flex-end;" onclick="sendRepairNote('${r.id}')">Send</button>
    </div>`;
}

function sendRepairNote(id) {
  const req = getRepair(id); if (!req) return;
  const input = document.getElementById('notes-input-' + id); if (!input) return;
  const text = input.value.trim(); if (!text) return;
  const a = currentActor();
  const key = newPushKey();
  const note = RW.buildNote('office', a.name, a.uid, text, serverTs());
  _applyLocal(req, { ['notes/' + key]: Object.assign({}, note, { ts: Date.now() }) });
  writeRepair(id, { ['notes/' + key]: note }).catch(() => {});
  input.value = '';
  _openRepairDetailIds.add(id);
  _afterRepairChange(id);
  setTimeout(() => {
    const th = document.getElementById('note-thread-' + id); if (th) th.scrollTop = th.scrollHeight;
    const ta = document.getElementById('notes-input-' + id); if (ta) ta.focus();
  }, 60);
  showRepairToast('💬 Message sent to ' + (req.vessel || 'vessel'), 'teal');
}

// ══════════════════════════════════════════════════════
//  DIRECT LINKS — index.html#REP-6173 opens that request
//  vesselrepair.html?vessel=…#REP-6173 opens it on the vessel portal
// ══════════════════════════════════════════════════════
let _pendingDeepLink = null;

function _baseDir() { return location.origin + location.pathname.replace(/[^/]*$/, ''); }
function repairOfficeLink(r) { return _baseDir() + 'index.html#' + encodeURIComponent(trackingIdOf(r)); }
function repairVesselLink(r) {
  return _baseDir() + 'vesselrepair.html?vessel=' + encodeURIComponent(r.vessel || '') + '#' + encodeURIComponent(trackingIdOf(r));
}

function renderRepairLinksBar(r) {
  return `<div class="repair-links-bar" onclick="event.stopPropagation();">
      <span class="rdl-label" style="margin:0;">Direct links</span>
      <button class="ract-btn ract-edit" onclick="copyRepairLink('${r.id}','office')" title="${escHtml(repairOfficeLink(r))}">🔗 Copy office link</button>
      <button class="ract-btn ract-edit" onclick="copyRepairLink('${r.id}','vessel')" title="${escHtml(repairVesselLink(r))}">🚢 Copy vessel link</button>
    </div>`;
}

function copyRepairLink(id, which) {
  const r = getRepair(id); if (!r) return;
  const url = which === 'vessel' ? repairVesselLink(r) : repairOfficeLink(r);
  const done = () => showRepairToast('🔗 ' + (which === 'vessel' ? 'Vessel' : 'Office') + ' link to ' + trackingIdOf(r) + ' copied', 'teal');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(done).catch(() => window.prompt('Copy this link:', url));
  } else {
    window.prompt('Copy this link:', url);
  }
}

// Open a request by tracking number (REP-6173) or internal id.
function openRepairByRef(ref, opts) {
  const key = String(ref || '').trim().toUpperCase();
  if (!key) return false;
  const r = (state.repairRequests || []).find(x => trackingIdOf(x).toUpperCase() === key || String(x.id).toUpperCase() === key);
  if (!r) {
    if (!_repairsInitialLoaded) { _pendingDeepLink = ref; return false; }
    showRepairToast('Repair request ' + ref + ' was not found.', 'critical');
    return false;
  }
  if (currentView !== 'repairs') switchView('repairs');
  repairFilter.priority = null; repairFilter.search = '';
  const se = document.getElementById('repairSearch'); if (se) se.value = '';
  const vf = document.getElementById('repairVesselFilter'); if (vf) vf.value = 'all';
  if (!repairMatchesFilter(r, repairFilter.status)) repairFilter.status = r.archived ? 'archived' : 'all';
  _openRepairDetailIds.add(r.id);
  _markNotesSeen(r.id);
  renderRepairView();
  setTimeout(() => {
    const row = document.getElementById('rrow-' + r.id);
    if (row) {
      row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      row.classList.add('repair-row-flash');
      setTimeout(() => row.classList.remove('repair-row-flash'), 2600);
    }
    if (opts && opts.focusNotes) { const ta = document.getElementById('notes-input-' + r.id); if (ta) ta.focus(); }
  }, 60);
  return true;
}

function _handleRepairHash() {
  const raw = _pendingDeepLink || decodeURIComponent((location.hash || '').slice(1));
  _pendingDeepLink = null;
  if (!raw) return;
  const ref = raw.replace(/^r=/i, '');
  if (/^REP-/i.test(ref) || /^r=/i.test(raw)) openRepairByRef(ref);
}
window.addEventListener('hashchange', _handleRepairHash);

// Small chip on Fleet View task rows that came from a repair request.
function linkedRepairChip(t) {
  let r = null;
  try { r = getLinkedRepairForTask(t.id); } catch (e) { return ''; }
  if (!r) return '';
  const unread = unreadVesselNotes(r);
  return ` <span class="repair-link-chip" onclick="event.stopPropagation();openRepairByRef('${r.id}')" title="Open repair request ${escHtml(trackingIdOf(r))}">🛠 ${escHtml(trackingIdOf(r))}${unread ? ' · 💬 ' + unread : ''}</span>`;
}

// ══════════════════════════════════════════════════════
//  PHOTOS — stored in the Realtime Database (free Spark plan)
//  See repair-photos.js for the storage layout and size limits.
// ══════════════════════════════════════════════════════
const PHOTO_FREE_TIER_MB = 1024;   // Realtime Database free storage (shared with all tracker data)
let _officePicker = null, _photoModalRepairId = null;

function renderTroubleshootingHtml(r) {
  const t = r.troubleshooting || {};
  const rows = [];
  if (t.status) rows.push(`<div><span class="eq-chip eq-${escHtml(t.status)}">${RW.EQUIP_STATUS[t.status].icon} ${escHtml(RW.EQUIP_STATUS[t.status].label)}</span>${t.workaround ? ' <span style="font-size:12px;color:var(--text-sec);">— Workaround: ' + escHtml(t.workaround) + '</span>' : ''}</div>`);
  const checks = (t.checks || []).map(k => RW.checkLabel(r.department, k));
  if (t.checksOther) checks.push(t.checksOther);
  if (checks.length) rows.push('<div class="ts-checked">' + checks.map(c => '<span>✓ ' + escHtml(c) + '</span>').join('') + '</div>');
  if (t.alarmCode) rows.push('<div><b>Alarm / error code:</b> <code>' + escHtml(t.alarmCode) + '</code></div>');
  if (t.findings) rows.push('<div style="white-space:pre-wrap;line-height:1.55;"><b>Findings:</b> ' + escHtml(t.findings) + '</div>');
  if (t.spares) rows.push('<div><b>Spares on board:</b> ' + escHtml(RW.SPARES[t.spares] || t.spares) + (t.spareParts ? ' — ' + escHtml(t.spareParts) : '') + '</div>');
  return '<div class="ts-block">' + rows.join('') + '</div>';
}

function renderRepairPhotosInto(id) {
  const el = document.getElementById('rphotos-' + id);
  const r = getRepair(id);
  if (!el || !r) return;
  const n = RepairPhotos.count(r.photos);
  const canAdd = n < RepairPhotos.MAX_PER_REQUEST;
  el.innerHTML = `<div class="rdl-label" style="margin-bottom:6px;display:flex;align-items:center;gap:8px;">Photos${n ? ' (' + n + ')' : ''}
      ${canAdd ? `<button class="ract-btn ract-edit" style="text-transform:none;letter-spacing:0;" onclick="event.stopPropagation();openOfficePhotoModal('${r.id}')">📷 Add photos</button>` : ''}</div>`
    + (n ? RepairPhotos.galleryHtml(r.id, r.photos) : '<div class="status-update-empty">No photos yet.</div>');
  RepairPhotos.hydrate(el);
}

function openOfficePhotoModal(id) {
  const r = getRepair(id); if (!r) return;
  _photoModalRepairId = id;
  const room = RepairPhotos.MAX_PER_REQUEST - RepairPhotos.count(r.photos);
  document.getElementById('rpmTitle').textContent = 'Add photos — ' + trackingIdOf(r);
  document.getElementById('rpmErr').textContent = '';
  _officePicker = RepairPhotos.createPicker(document.getElementById('rpmPicker'),
    { max: Math.max(1, Math.min(RepairPhotos.MAX_PER_ACTION, room)), label: 'Choose photos' });
  openModal('repairPhotoModal');
}

function uploadOfficePhotos() {
  const id = _photoModalRepairId; const r = getRepair(id);
  if (!r || !_officePicker) return;
  if (!_officePicker.count()) { document.getElementById('rpmErr').textContent = 'Choose at least one photo.'; return; }
  const btn = document.getElementById('rpmUpload');
  btn.disabled = true; btn.textContent = 'Uploading…';
  _officePicker.getPhotos().then(photos => {
    if (!photos.length) throw new Error('None of the selected files could be read as photos.');
    const a = currentActor();
    const updates = RepairPhotos.buildUpdates(id, photos, { from: 'office', by: a.name, uid: a.uid, stage: 'office' }, newPushKey, serverTs());
    // local copy of the metadata so the gallery updates immediately
    Object.keys(updates).forEach(k => {
      const m = k.match(/^fleet_repairs\/[^/]+\/photos\/(.+)$/);
      if (m) _setPath(r, 'photos/' + m[1], Object.assign({}, updates[k], { ts: Date.now() }));
    });
    return db.ref().update(updates).then(() => photos.length);
  }).then(n => {
    closeModal('repairPhotoModal');
    _openRepairDetailIds.add(id);
    _afterRepairChange(id);
    showRepairToast('📷 ' + n + ' photo' + (n > 1 ? 's' : '') + ' added to ' + trackingIdOf(r), 'teal');
  }).catch(err => {
    document.getElementById('rpmErr').textContent = 'Upload failed: ' + (err.message || err);
  }).finally(() => { btn.disabled = false; btn.textContent = 'Upload'; });
}

// ── Storage usage + clean-up ──────────────────────────
function _photoStats() {
  let photos = 0, kb = 0, fullKb = 0, removed = 0;
  (state.repairRequests || []).forEach(r => RepairPhotos.listMeta(r.photos).forEach(p => {
    photos++;
    if (p.removedAt) { removed++; kb += Math.round((p.kb || 0) * 0.08); }   // thumbnail only
    else { kb += p.kb || 0; fullKb += Math.round((p.kb || 0) * 0.92); }
  }));
  return { photos, kb, fullKb, removed };
}

function _cleanupCandidates(months) {
  const cutoff = Date.now() - months * 30.44 * 86400000;
  const out = [];
  (state.repairRequests || []).forEach(r => {
    const st = repairStatus(r);
    const doneAt = st === 'closed' ? r.closedAt : st === 'cancelled' ? r.cancelledAt : null;
    if (!doneAt || doneAt > cutoff) return;
    RepairPhotos.listMeta(r.photos).forEach(p => { if (!p.removedAt) out.push({ r, p }); });
  });
  return out;
}

function renderPhotoStorageBody() {
  const st = _photoStats();
  const mb = st.kb / 1024;
  const pct = Math.min(100, (mb / PHOTO_FREE_TIER_MB) * 100);
  const months = parseInt(document.getElementById('psMonths')?.value || '12', 10);
  const cands = _cleanupCandidates(months);
  const freeMb = cands.reduce((a, c) => a + (c.p.kb || 0) * 0.92, 0) / 1024;
  document.getElementById('psBody').innerHTML = `
    <div class="ps-usage">
      <div class="ps-row"><span>Photos stored</span><b>${st.photos}${st.removed ? ' <span style="font-weight:400;color:var(--text-dim);">(' + st.removed + ' thumbnail-only)</span>' : ''}</b></div>
      <div class="ps-row"><span>Approx. space used by photos</span><b>${mb < 1 ? Math.round(st.kb) + ' KB' : mb.toFixed(1) + ' MB'}</b></div>
      <div class="ps-bar"><div class="ps-fill${pct > 75 ? ' ps-warn' : ''}" style="width:${Math.max(pct, 0.5)}%"></div></div>
      <div class="ps-note">${pct.toFixed(1)}% of the 1 GB free database allowance (shared with all tracker data). Check exact figures in Firebase → Realtime Database → Usage.</div>
    </div>
    <div class="re-section" style="margin-top:16px;">Clean up</div>
    <div class="ps-note" style="margin-bottom:8px;">Removes the <b>full-size</b> copies of photos on requests that were Closed or Cancelled a while ago. Thumbnails stay on the record, and the clean-up is logged in each request's audit trail. Download any photo you need to keep from its viewer first.</div>
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;">
      <span>Closed / cancelled more than</span>
      <select class="form-control" id="psMonths" style="width:auto;height:32px;" onchange="renderPhotoStorageBody()">
        ${[3, 6, 12, 24].map(m => `<option value="${m}"${m === months ? ' selected' : ''}>${m} months</option>`).join('')}
      </select><span>ago</span>
    </div>
    <div class="ps-note" style="margin-top:8px;" id="psCandidates"><b>${cands.length}</b> photo${cands.length === 1 ? '' : 's'} on ${new Set(cands.map(c => c.r.id)).size} request(s) — frees about <b>${freeMb.toFixed(1)} MB</b>.</div>`;
  const btn = document.getElementById('psCleanBtn');
  btn.disabled = !cands.length;
}

function openPhotoStorageModal() { renderPhotoStorageBody(); openModal('photoStorageModal'); }

function runPhotoCleanup() {
  const months = parseInt(document.getElementById('psMonths').value, 10);
  const cands = _cleanupCandidates(months);
  if (!cands.length) return;
  if (!confirm('Remove the full-size copies of ' + cands.length + ' photo(s) from requests closed or cancelled more than ' + months + ' months ago?\n\nThumbnails are kept. This cannot be undone.')) return;
  const a = currentActor();
  const updates = {};
  const perRepair = {};
  cands.forEach(({ r, p }) => {
    updates['repair_photos/' + r.id + '/' + p.pid] = null;
    updates['fleet_repairs/' + r.id + '/photos/' + p.pid + '/removedAt'] = serverTs();
    updates['fleet_repairs/' + r.id + '/photos/' + p.pid + '/removedBy'] = a.name;
    perRepair[r.id] = (perRepair[r.id] || 0) + 1;
    RepairPhotos.forget(r.id, p.pid);
  });
  Object.keys(perRepair).forEach(id => {
    updates['fleet_repairs/' + id + '/history/' + newPushKey()] = RW.historyEntry(a, 'photos_removed',
      { count: perRepair[id], reason: 'Storage clean-up: full-size copies removed (closed/cancelled > ' + months + ' months)' }, serverTs());
  });
  const btn = document.getElementById('psCleanBtn');
  btn.disabled = true; btn.textContent = 'Removing…';
  db.ref().update(updates).then(() => {
    cands.forEach(({ r, p }) => _setPath(r, 'photos/' + p.pid + '/removedAt', Date.now()));
    showRepairToast('🧹 Removed ' + cands.length + ' full-size photo(s). Thumbnails kept.', 'teal');
    renderPhotoStorageBody();
    _afterRepairChange(null);
  }).catch(err => showRepairToast('⚠️ Clean-up failed: ' + (err.message || err), 'critical'))
    .finally(() => { btn.textContent = 'Remove full-size copies'; });
}

// ── Generate Repair Report (Excel) ───────────────────
function generateRepairReport() {
  const requests = state.repairRequests || [];
  if (!requests.length) {
    showRepairToast('ℹ️ No repair requests to export.', null);
    return;
  }

  const headers = [
    'Tracking #', 'Vessel', 'Department', 'Item / Equipment',
    'Priority', 'Safety Risk', 'Submitted By', 'Date Submitted',
    'Status', 'Hold Category', 'Assigned Owner', 'Owner Type', 'Due Date', 'Overdue',
    'Linked Task ID', 'Completed At', 'Closed At', 'Archived', 'Photos', 'Messages',
    'Equipment Status', 'Workaround', 'Checks Done', 'Alarm / Error Code', 'Findings', 'Spares On Board'
  ];
  const priLabel = { critical:'Critical', high:'High', medium:'Medium', low:'Low' };
  const fmt = ts => ts ? new Date(ts).toLocaleString('en-GB',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) : '—';

  const buildRow = r => {
    const st = repairStatus(r);
    return [
      trackingIdOf(r), r.vessel||'—', r.department||'—', r.item||'—',
      priLabel[r.priority]||r.priority||'—', r.safetyRisk ? 'YES' : 'No',
      r.officer||'—', fmt(r.submittedAt),
      RW.label(st), st === 'hold' ? (RW.HOLD_CATEGORIES[r.holdCategory] || '') : '',
      assigneeName(r)||'—', (r.assignee && RW.ASSIGNEE_TYPES[r.assignee.type]) || '—',
      r.dueDate || '—', isRepairOverdue(r) ? 'YES' : '',
      r.convertedTaskId||'—', fmt(r.completedAt), fmt(r.closedAt), r.archived ? 'Yes' : '',
      RepairPhotos.count(r.photos), RW.listNotes(r.notes).length,
      ...(t => [
        t.status ? RW.EQUIP_STATUS[t.status].label : '', t.workaround || '',
        (t.checks || []).map(k => RW.checkLabel(r.department, k)).concat(t.checksOther ? [t.checksOther] : []).join('; '),
        t.alarmCode || '', t.findings || '',
        t.spares ? (RW.SPARES[t.spares] || t.spares) + (t.spareParts ? ' — ' + t.spareParts : '') : ''
      ])(r.troubleshooting || {})
    ];
  };
  const colWidths = [{wch:16},{wch:20},{wch:14},{wch:32},{wch:10},{wch:11},{wch:22},{wch:20},
                     {wch:30},{wch:24},{wch:22},{wch:22},{wch:12},{wch:9},{wch:24},{wch:20},{wch:20},{wch:9},{wch:8},{wch:10},{wch:26},{wch:28},{wch:50},{wch:20},{wch:50},{wch:30}];

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([headers, ...requests.map(buildRow)]);
  ws['!cols'] = colWidths;
  XLSX.utils.book_append_sheet(wb, ws, 'All Requests');

  const openRows = requests.filter(r => RW.isOpen(repairStatus(r)));
  if (openRows.length) {
    const wsOpen = XLSX.utils.aoa_to_sheet([headers, ...openRows.map(buildRow)]);
    wsOpen['!cols'] = colWidths;
    XLSX.utils.book_append_sheet(wb, wsOpen, 'Open Requests');
  }

  // Audit trail sheet — every recorded change, for ISM / class audits.
  const auditRows = [['Tracking #', 'Vessel', 'Item', 'Date / Time (UTC)', 'By', 'Change']];
  requests.forEach(r => RW.listHistory(r.history).forEach(h => {
    auditRows.push([trackingIdOf(r), r.vessel || '', r.item || '', h.ts ? new Date(h.ts).toISOString().replace('T',' ').slice(0,16) : '', h.actor || '', RW.describeHistory(h)]);
  }));
  const wsAudit = XLSX.utils.aoa_to_sheet(auditRows);
  wsAudit['!cols'] = [{wch:16},{wch:18},{wch:28},{wch:18},{wch:22},{wch:90}];
  XLSX.utils.book_append_sheet(wb, wsAudit, 'Audit Trail');

  const total = requests.length;
  const count = s => requests.filter(r => repairStatus(r) === s).length;
  const today = new Date().toLocaleDateString('en-GB',{day:'2-digit',month:'long',year:'numeric'});
  const vesselBreakdown = Object.entries(
    requests.reduce((acc,r)=>{ if(r.vessel){ acc[r.vessel]=(acc[r.vessel]||0)+1; } return acc; },{})
  ).sort((a,b)=>b[1]-a[1]);

  const summaryData = [
    ['VesselTrack — Repair Requests Report'],
    ['Generated', today],
    ['Generated by', currentActor().name],
    [''],
    ['OVERVIEW'],
    ['Total Requests', total],
    ...RW.STATUSES.map(s => [RW.label(s), count(s)]),
    ['Overdue (open)', requests.filter(isRepairOverdue).length],
    ['Critical Priority', requests.filter(r=>r.priority==='critical').length],
    ['Safety / Op Risk', requests.filter(r=>r.safetyRisk).length],
    [''],
    ['VESSEL BREAKDOWN'],
    ...vesselBreakdown.map(([k,v]) => [k, v])
  ];
  const wsSummary = XLSX.utils.aoa_to_sheet(summaryData);
  wsSummary['!cols'] = [{wch:36},{wch:16}];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

  const filename = 'RepairReport_' + new Date().toISOString().slice(0,10) + '.xlsx';
  XLSX.writeFile(wb, filename);
  showRepairToast('📅 Report exported: ' + filename, 'teal');
}

// Repairs listener starts after sign-in (see _startOfficeSync).

// ── Update badge on init ──
updateRepairBadge();

// ── Init audit findings state + nav badge ──
initAuditState();
updateAuditBadge();

// ── Update completed-tasks badge on init ──
updateCompletedBadge();

// ── Initial view ── (must come AFTER repair module is fully defined)
switchView('dashboard');

// ── Periodic refresh ──
setInterval(()=>{
  if(currentView==='dashboard') renderDashboard();
  checkOverdueAlerts();
  updateRepairBadge();
  updateAuditBadge();
  updateCompletedBadge();
}, 5*60*1000);

// ── Expose form open for "Submit New Request" from topbar if needed ──
// Already wired via onclick="openRepairSubmitForm()" in the button

/* ═══════════════════════════════════════════════════
   SERVICE TICKET / CLOSE DIALOG
═══════════════════════════════════════════════════ */

// ID of the repair currently being closed via the service ticket dialog
let _pendingCloseRepairId = null;

// Open the service ticket close dialog
function openServiceTicketDialog(repairId) {
  const req = getRepair(repairId);
  if (!req) return;
  const st = repairStatus(req);
  if (st !== 'completed') {
    showRepairToast('ℹ️ Only Completed requests can be verified & closed. Mark it Completed first.', null);
    return;
  }
  _pendingCloseRepairId = repairId;

  const priLabel = { critical:'Critical', high:'High', medium:'Medium', low:'Low' };
  document.getElementById('st-trackingNum').textContent = trackingIdOf(req);
  document.getElementById('st-vessel').textContent = req.vessel || '—';
  document.getElementById('st-dept').textContent = req.department || '—';
  document.getElementById('st-item').textContent = req.item || '—';
  document.getElementById('st-priority').textContent = priLabel[req.priority] || (req.priority || '—');
  document.getElementById('st-safety').textContent = req.safetyRisk ? '⚠️ YES — Safety / Op Risk' : 'No';
  document.getElementById('st-submittedBy').textContent = req.officer || '—';
  document.getElementById('st-dateSubmitted').textContent = fmtDateTime(req.submittedAt);
  document.getElementById('st-dateClose').textContent = fmtDateTime(Date.now());
  document.getElementById('st-description').textContent = req.description || '—';
  const tsLines = RW.troubleshootingLines(req.troubleshooting, req.department);
  const tsWrap = document.getElementById('st-troubleshootWrap');
  if (tsWrap) { tsWrap.style.display = tsLines.length ? '' : 'none'; document.getElementById('st-troubleshoot').textContent = tsLines.join('\n'); }
  document.getElementById('st-assignee').textContent = assigneeName(req) || req.officer || '—';

  // Pre-fill "Work Carried Out" with the progress log + the completion report
  // (from the vessel or the office), editable before verification.
  document.getElementById('st-workDone').value = buildWorkCarriedOutText(req);
  document.getElementById('st-partsUsed').value = req.partsUsed || '';
  document.getElementById('st-techName').value = req.completedBy || req.closedByTech || assigneeName(req) || '';
  document.getElementById('st-supervisorName').value = currentActor().name;
  document.getElementById('st-remarks').value = req.closingRemarks || '';

  const overlay = document.getElementById('serviceTicketOverlay');
  if (overlay) overlay.classList.add('open');
}

function closeServiceTicketDialog() {
  const overlay = document.getElementById('serviceTicketOverlay');
  if (overlay) overlay.classList.remove('open');
  _pendingCloseRepairId = null;
}

// Verify & close: Completed → Closed, with the service-ticket fields written
// in the same atomic update as the status change and audit entry.
function confirmCloseRepair() {
  if (!_pendingCloseRepairId) return;
  const id = _pendingCloseRepairId;
  const supervisor = document.getElementById('st-supervisorName').value.trim();
  if (!supervisor) { alert('Enter the name of the person verifying this repair.'); return; }
  const extra = {
    serviceNotes:       document.getElementById('st-workDone').value,
    partsUsed:          document.getElementById('st-partsUsed').value,
    closedByTech:       document.getElementById('st-techName').value,
    closedBySupervisor: supervisor,
    closingRemarks:     document.getElementById('st-remarks').value
  };
  const ok = transitionRepair(id, 'closed', { extra: extra, source: 'repairs' });
  if (ok) closeServiceTicketDialog();
}

// Print service ticket for any repair (by id, or current dialog)
function printRepairTicket(repairId) {
  const id = repairId || _pendingCloseRepairId;
  if (!id) return;
  const req = getRepair(id);
  if (!req) return;

  const priLabel = { critical:'Critical', high:'High', medium:'Medium', low:'Low' };
  const ts = req.submittedAt ? new Date(req.submittedAt).toLocaleString('en-GB',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) : '—';
  const closedAtStr = req.closedAt ? new Date(req.closedAt).toLocaleString('en-GB',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}) : '—';

  // If dialog is open, capture the current editable field values
  // Use the finalized service notes if the repair is closed; otherwise fall back
  // to the live dialog field, or compile the status-update log directly so an
  // in-progress task still prints a chronological "Work Carried Out" section.
  const workDone = (repairId
    ? (req.serviceNotes || buildWorkCarriedOutText(req))
    : (document.getElementById('st-workDone')?.value || req.serviceNotes || buildWorkCarriedOutText(req)));
  const parts    = (repairId ? (req.partsUsed||'')   : (document.getElementById('st-partsUsed')?.value || req.partsUsed||''));
  const techName = (repairId ? (req.closedByTech||'') : (document.getElementById('st-techName')?.value || req.closedByTech||''));
  const supvName = (repairId ? (req.closedBySupervisor||'') : (document.getElementById('st-supervisorName')?.value || req.closedBySupervisor||''));
  const remarks  = (repairId ? (req.closingRemarks||'') : (document.getElementById('st-remarks')?.value || req.closingRemarks||''));

  const printArea = document.getElementById('printTicketArea');
  if (!printArea) return;

  printArea.innerHTML = `
<div style="font-family:var(--font-body,'DM Sans',sans-serif);max-width:700px;margin:0 auto;padding:32px;background:white;color:#111827;">

  <!-- Header -->
  <div style="background:linear-gradient(135deg,#00756a,#00a896);border-radius:10px;padding:22px 26px 18px;color:white;margin-bottom:24px;">
    <div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;opacity:.7;margin-bottom:3px;font-family:monospace;">VesselTrack Fleet Management</div>
    <div style="font-size:26px;font-weight:700;letter-spacing:1px;line-height:1.1;">REPAIR SERVICE TICKET</div>
    <div style="margin-top:8px;display:flex;align-items:center;gap:16px;flex-wrap:wrap;">
      <span style="font-family:monospace;font-size:13px;background:rgba(255,255,255,.2);border:1px solid rgba(255,255,255,.35);border-radius:4px;padding:3px 10px;">${escHtml(trackingIdOf(req))}</span>
      <span style="font-size:12px;opacity:.8;">Status: <strong>${escHtml(RW.label(repairStatus(req)).toUpperCase())}</strong></span>
    </div>
    <div style="display:flex;gap:24px;margin-top:14px;flex-wrap:wrap;">
      <div><div style="font-size:9px;letter-spacing:.1em;text-transform:uppercase;opacity:.65;">Vessel</div><div style="font-size:13px;font-weight:600;">${escHtml(req.vessel||'—')}</div></div>
      <div><div style="font-size:9px;letter-spacing:.1em;text-transform:uppercase;opacity:.65;">Department</div><div style="font-size:13px;font-weight:600;">${escHtml(req.department||'—')}</div></div>
      <div><div style="font-size:9px;letter-spacing:.1em;text-transform:uppercase;opacity:.65;">Priority</div><div style="font-size:13px;font-weight:600;">${priLabel[req.priority]||req.priority||'—'}</div></div>
      <div><div style="font-size:9px;letter-spacing:.1em;text-transform:uppercase;opacity:.65;">Safety Risk</div><div style="font-size:13px;font-weight:600;">${req.safetyRisk ? '⚠️ YES' : 'No'}</div></div>
    </div>
  </div>

  <!-- Request Details -->
  <div style="margin-bottom:6px;font-size:10px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#00a896;display:flex;align-items:center;gap:8px;">REQUEST DETAILS <span style="flex:1;height:1px;background:#dde3ec;display:inline-block;"></span></div>
  <table style="width:100%;border-collapse:collapse;margin-bottom:20px;">
    <tr>
      <td style="padding:7px 10px;background:#f7f8fa;border:1px solid #dde3ec;border-radius:4px;width:50%;vertical-align:top;">
        <div style="font-size:9px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#9ca3af;margin-bottom:3px;">Item / Equipment</div>
        <div style="font-size:13px;font-weight:500;">${escHtml(req.item||'—')}</div>
      </td>
      <td style="width:8px;"></td>
      <td style="padding:7px 10px;background:#f7f8fa;border:1px solid #dde3ec;border-radius:4px;width:50%;vertical-align:top;">
        <div style="font-size:9px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#9ca3af;margin-bottom:3px;">Submitted By</div>
        <div style="font-size:13px;font-weight:500;">${escHtml(req.officer||'—')}</div>
      </td>
    </tr>
    <tr><td colspan="3" style="height:8px;"></td></tr>
    <tr>
      <td style="padding:7px 10px;background:#f7f8fa;border:1px solid #dde3ec;border-radius:4px;vertical-align:top;">
        <div style="font-size:9px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#9ca3af;margin-bottom:3px;">Date Submitted</div>
        <div style="font-size:13px;font-family:monospace;">${ts}</div>
      </td>
      <td style="width:8px;"></td>
      <td style="padding:7px 10px;background:#f7f8fa;border:1px solid #dde3ec;border-radius:4px;vertical-align:top;">
        <div style="font-size:9px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#9ca3af;margin-bottom:3px;">Date Closed</div>
        <div style="font-size:13px;font-family:monospace;">${closedAtStr}</div>
      </td>
    </tr>
    <tr><td colspan="3" style="height:8px;"></td></tr>
    <tr>
      <td colspan="3" style="padding:9px 10px;background:#f7f8fa;border:1px solid #dde3ec;border-radius:4px;vertical-align:top;">
        <div style="font-size:9px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#9ca3af;margin-bottom:4px;">Full Description / Fault Reported</div>
        <div style="font-size:13px;line-height:1.6;white-space:pre-wrap;">${escHtml(req.description||'—')}</div>
      </td>
    </tr>
    ${RW.troubleshootingLines(req.troubleshooting, req.department).length ? `<tr><td colspan="3" style="height:8px;"></td></tr>
    <tr>
      <td colspan="3" style="padding:9px 10px;background:#f7f8fa;border:1px solid #dde3ec;border-radius:4px;vertical-align:top;">
        <div style="font-size:9px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#9ca3af;margin-bottom:4px;">Initial Troubleshooting (Vessel)</div>
        <div style="font-size:12.5px;line-height:1.6;white-space:pre-wrap;">${escHtml(RW.troubleshootingLines(req.troubleshooting, req.department).join('\n'))}</div>
      </td>
    </tr>` : ''}
  </table>

  <!-- Work Carried Out -->
  <div style="margin-bottom:6px;font-size:10px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#00a896;display:flex;align-items:center;gap:8px;">WORK CARRIED OUT <span style="flex:1;height:1px;background:#dde3ec;display:inline-block;"></span></div>
  <div style="padding:10px;background:#f7f8fa;border:1px solid #dde3ec;border-radius:6px;min-height:80px;font-size:13px;line-height:1.6;white-space:pre-wrap;margin-bottom:16px;">${escHtml(workDone||'')}</div>

  <!-- Parts Used -->
  <div style="margin-bottom:6px;font-size:10px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#00a896;display:flex;align-items:center;gap:8px;">PARTS / MATERIALS USED <span style="flex:1;height:1px;background:#dde3ec;display:inline-block;"></span></div>
  <div style="padding:10px;background:#f7f8fa;border:1px solid #dde3ec;border-radius:6px;min-height:60px;font-size:13px;line-height:1.6;white-space:pre-wrap;margin-bottom:16px;">${escHtml(parts||'')}</div>

  <!-- Remarks -->
  ${remarks ? `<div style="margin-bottom:6px;font-size:10px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#00a896;display:flex;align-items:center;gap:8px;">ADDITIONAL REMARKS <span style="flex:1;height:1px;background:#dde3ec;display:inline-block;"></span></div>
  <div style="padding:10px;background:#f7f8fa;border:1px solid #dde3ec;border-radius:6px;font-size:13px;line-height:1.6;white-space:pre-wrap;margin-bottom:16px;">${escHtml(remarks)}</div>` : ''}

  <!-- Signatures -->
  <div style="margin-bottom:6px;font-size:10px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#00a896;display:flex;align-items:center;gap:8px;">SIGN-OFF <span style="flex:1;height:1px;background:#dde3ec;display:inline-block;"></span></div>
  <table style="width:100%;border-collapse:collapse;">
    <tr>
      <td style="width:48%;padding:10px 0 4px;vertical-align:bottom;">
        <div style="border-bottom:1.5px solid #6b7280;min-height:48px;margin-bottom:5px;padding-bottom:4px;font-size:13px;color:#374151;">${escHtml(techName)}</div>
        <div style="font-size:10px;color:#9ca3af;font-family:monospace;letter-spacing:.06em;">TECHNICIAN / ENGINEER</div>
      </td>
      <td style="width:4%;"></td>
      <td style="width:48%;padding:10px 0 4px;vertical-align:bottom;">
        <div style="border-bottom:1.5px solid #6b7280;min-height:48px;margin-bottom:5px;padding-bottom:4px;font-size:13px;color:#374151;">${escHtml(supvName)}</div>
        <div style="font-size:10px;color:#9ca3af;font-family:monospace;letter-spacing:.06em;">SUPERVISOR / CHIEF OFFICER</div>
      </td>
    </tr>
  </table>

  <!-- Footer -->
  <div style="margin-top:28px;padding-top:12px;border-top:1px solid #dde3ec;display:flex;justify-content:space-between;align-items:center;font-size:10px;color:#9ca3af;font-family:monospace;">
    <span>VesselTrack Fleet Management System</span>
    <span>Printed: ${new Date().toLocaleString('en-GB',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'})}</span>
  </div>
</div>`;

  printArea.style.display = 'block';
  printArea.style.position = 'static';
  printArea.style.left = '';
  window.print();
  printArea.style.display = 'none';
  printArea.style.position = 'absolute';
  printArea.style.left = '-9999px';
}

// Close dialog on overlay click
document.addEventListener('DOMContentLoaded', function() {
  const st = document.getElementById('serviceTicketOverlay');
  if (st) st.addEventListener('click', function(e){ if(e.target === st) closeServiceTicketDialog(); });
});