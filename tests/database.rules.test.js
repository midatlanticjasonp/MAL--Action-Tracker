// Run: npm install && npm run test:rules   (offline evaluator — also run against the Firebase emulator before production changes)
const assert = require('assert');
const targaryen = require('targaryen');
const rules = require('../database.rules.json');
const SV = { '.sv': 'timestamp' };
const data = {
  users: {
    office1: { role: 'office', name: 'Jason P' },
    endeavor: { role: 'vessel', vessel: 'MV Endeavor' },
    mariner: { role: 'vessel', vessel: 'MV Mariner' },
    rando: { role: 'guest' }
  },
  vesseltrack: { 'MAL-Fleet-Tracker': { vessels: [] }, suppliers: { a: { name: 'Acme' } } },
  fleet_repairs: {
    r1: { id: 'r1', vessel: 'MV Endeavor', item: 'Pump', status: 'approved',
          history: { h0: { ts: 1, uid: 'endeavor', actor: 'x', type: 'create' } } },
    r2: { id: 'r2', vessel: 'MV Mariner', item: 'Winch', status: 'pending' }
  }
};
const db = targaryen.database(rules, data).with({ debug: false });
const as = uid => db.as(uid ? { uid } : null);
let pass = 0;
function check(name, res, expected) {
  assert.strictEqual(res.allowed, expected, name + ' → expected ' + (expected ? 'ALLOW' : 'DENY') + '\n' + (res.info || ''));
  pass++; console.log((expected ? 'ALLOW ' : 'DENY  ') + '✓ ' + name);
}
const hist = (uid, extra) => Object.assign({ ts: SV, uid, actor: 'x', type: 'status' }, extra || {});

// ── Reads ──
check('anonymous cannot read repairs', as(null).read('/fleet_repairs/r1'), false);
check('anonymous cannot read office data', as(null).read('/vesseltrack'), false);
check('office reads all repairs', as('office1').read('/fleet_repairs'), true);
check('vessel reads its own repair', as('endeavor').read('/fleet_repairs/r1'), true);
check('vessel cannot read another vessel\'s repair', as('endeavor').read('/fleet_repairs/r2'), false);
check('vessel cannot read the office blob / suppliers', as('endeavor').read('/vesseltrack/suppliers'), false);
check('user without a role cannot read', as('rando').read('/fleet_repairs/r1'), false);
check('user can read own profile', as('endeavor').read('/users/endeavor'), true);
check('vessel cannot read other profiles', as('endeavor').read('/users/office1'), false);
check('nobody can write roles from the app', as('office1').write('/users/office1/role', 'office'), false);

// ── Office status transition (multi-path, atomic) ──
check('office: approved → hold with audit entry', as('office1').update('/fleet_repairs/r1', {
  status: 'hold', holdCategory: 'parts', holdReason: 'Backorder', statusChangedAt: SV,
  'history/h1': hist('office1', { from: 'approved', to: 'hold', reason: 'Backorder' }) }), true);
check('office: invalid status value rejected', as('office1').update('/fleet_repairs/r1', { status: 'done' }), false);
check('audit entry must carry the writer\'s own uid', as('office1').update('/fleet_repairs/r1', {
  status: 'hold', 'history/h2': hist('somebody-else') }), false);
check('audit entry must use the server timestamp', as('office1').update('/fleet_repairs/r1', {
  'history/h3': Object.assign(hist('office1'), { ts: 12345 }) }), false);
check('existing audit entry cannot be overwritten', as('office1').write('/fleet_repairs/r1/history/h0', hist('office1')), false);
check('existing audit entry cannot be deleted', as('office1').write('/fleet_repairs/r1/history/h0', null), false);
check('whole history cannot be wiped', as('office1').write('/fleet_repairs/r1/history', null), false);
check('whole record cannot be deleted (would erase history)', as('office1').write('/fleet_repairs/r1', null), false);
check('office can edit assignee', as('office1').update('/fleet_repairs/r1', {
  assignee: { name: 'Bob', type: 'contractor', company: 'Acme' }, 'history/h4': hist('office1', { type: 'assign' }) }), true);
check('office can retract a progress note', as('office1').write('/fleet_repairs/r1/statusUpdates/k1/retracted', { by: 'x', reason: 'typo' }), true);

// ── Vessel create ──
check('vessel creates a pending request for itself', as('endeavor').update('/fleet_repairs/new1', {
  id: 'new1', vessel: 'MV Endeavor', item: 'Light', status: 'pending', submittedAt: 1, trackingId: 'REP-2611-AAAAA',
  'history/c1': hist('endeavor', { type: 'create' }) }), true);
check('vessel cannot create for another vessel', as('endeavor').update('/fleet_repairs/new2', {
  id: 'new2', vessel: 'MV Mariner', item: 'Light', status: 'pending', 'history/c1': hist('endeavor', { type: 'create' }) }), false);
check('vessel cannot create an already-approved request', as('endeavor').update('/fleet_repairs/new3', {
  id: 'new3', vessel: 'MV Endeavor', item: 'Light', status: 'approved' }), false);
check('id must match the key', as('endeavor').update('/fleet_repairs/new4', { id: 'other', vessel: 'MV Endeavor', status: 'pending' }), false);

// ── Vessel completion ──
check('vessel reports completion on its approved item', as('endeavor').update('/fleet_repairs/r1', {
  status: 'completed', completedAt: SV, statusChangedAt: SV, statusChangedBy: 'MV Endeavor — 2/E',
  serviceNotes: 'Replaced seal', completedBy: '2/E', completedFromVessel: true,
  'history/v1': hist('endeavor', { from: 'approved', to: 'completed', source: 'vessel' }) }), true);
check('vessel cannot close (verify) its own item', as('endeavor').update('/fleet_repairs/r1', { status: 'closed' }), false);
check('vessel cannot reopen / revert status', as('endeavor').update('/fleet_repairs/r1', { status: 'pending' }), false);
check('vessel cannot change priority after submission', as('endeavor').write('/fleet_repairs/r1/priority', 'low'), false);
check('vessel cannot reassign', as('endeavor').write('/fleet_repairs/r1/assignee', { name: 'me' }), false);
check('vessel cannot move a request to another vessel', as('endeavor').write('/fleet_repairs/r1/vessel', 'MV Mariner'), false);
check('vessel cannot touch another vessel\'s request', as('endeavor').update('/fleet_repairs/r2', {
  status: 'completed', serviceNotes: 'x' }), false);
check('vessel cannot write office data', as('endeavor').write('/vesseltrack/MAL-Fleet-Tracker/vessels', []), false);
check('office writes Fleet View blob', as('office1').write('/vesseltrack/MAL-Fleet-Tracker/_ts', 5), true);
console.log('\n' + pass + ' rule checks passed');
