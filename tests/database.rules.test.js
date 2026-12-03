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

// The vessel portal uses the PIN screen and is NOT signed in (auth == null).
const portal = as(null);
const vhist = extra => Object.assign({ ts: SV, actor: 'MV Endeavor — 2/E', type: 'status', source: 'vessel' }, extra || {});

// ── Reads ──
check('portal cannot read office data', portal.read('/vesseltrack'), false);
check('portal cannot read suppliers', portal.read('/vesseltrack/suppliers'), false);
check('portal cannot dump all repairs', portal.read('/fleet_repairs'), false);
check('portal cannot read a single repair directly', portal.read('/fleet_repairs/r1'), false);
check('office reads all repairs', as('office1').read('/fleet_repairs'), true);
check('signed-in user without a role cannot read repairs', as('rando').read('/fleet_repairs/r1'), false);
check('user can read own profile', as('office1').read('/users/office1'), true);
check('anonymous cannot read profiles', portal.read('/users/office1'), false);
check('nobody can write roles from the app', as('office1').write('/users/office1/role', 'office'), false);

// ── Office status transition (multi-path, atomic) ──
check('office: approved → hold with audit entry', as('office1').update('/fleet_repairs/r1', {
  status: 'hold', holdCategory: 'parts', holdReason: 'Backorder', statusChangedAt: SV,
  'history/h1': hist('office1', { from: 'approved', to: 'hold', reason: 'Backorder' }) }), true);
check('office: invalid status value rejected', as('office1').update('/fleet_repairs/r1', { status: 'done' }), false);
check('office audit entry must carry the writer\'s own uid', as('office1').update('/fleet_repairs/r1', {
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

// ── Vessel portal: create ──
check('portal creates a pending request', portal.update('/fleet_repairs/new1', {
  id: 'new1', vessel: 'MV Endeavor', item: 'Light', status: 'pending', submittedAt: 1, trackingId: 'REP-2611-AAAAA',
  'history/c1': vhist({ type: 'create' }) }), true);
check('portal cannot create an already-approved request', portal.update('/fleet_repairs/new3', {
  id: 'new3', vessel: 'MV Endeavor', item: 'Light', status: 'approved' }), false);
check('id must match the key', portal.update('/fleet_repairs/new4', { id: 'other', vessel: 'MV Endeavor', status: 'pending' }), false);
check('portal history entry cannot pretend to be a signed-in user', portal.update('/fleet_repairs/new5', {
  id: 'new5', vessel: 'MV Endeavor', status: 'pending', 'history/c1': Object.assign(vhist(), { uid: 'office1' }) }), false);

// ── Vessel portal: completion ──
check('portal reports completion on an approved item', portal.update('/fleet_repairs/r1', {
  status: 'completed', completedAt: SV, statusChangedAt: SV, statusChangedBy: 'MV Endeavor — 2/E',
  serviceNotes: 'Replaced seal', completedBy: '2/E', completedFromVessel: true,
  'history/v1': vhist({ from: 'approved', to: 'completed' }) }), true);
check('portal cannot close (verify)', portal.update('/fleet_repairs/r1', { status: 'closed' }), false);
check('portal cannot reopen / revert status', portal.update('/fleet_repairs/r1', { status: 'pending' }), false);
check('portal cannot change priority', portal.write('/fleet_repairs/r1/priority', 'low'), false);
check('portal cannot reassign', portal.write('/fleet_repairs/r1/assignee', { name: 'me' }), false);
check('portal cannot move a request to another vessel', portal.write('/fleet_repairs/r1/vessel', 'MV Mariner'), false);
check('portal cannot rewrite a work report without completing', portal.write('/fleet_repairs/r1/serviceNotes', 'edited'), false);
check('portal cannot touch audit entries', portal.write('/fleet_repairs/r1/history/h0', null), false);
check('portal cannot write office data', portal.write('/vesseltrack/MAL-Fleet-Tracker/vessels', []), false);
// ── Messages (notes) ──
const note = (from, extra) => Object.assign({ ts: SV, from, author: from === 'office' ? 'Jason P' : 'MV Endeavor — 2/E', text: 'Which pump, port or stbd?' }, extra || {});
check('office posts a message', as('office1').write('/fleet_repairs/r1/notes/n1', note('office', { uid: 'office1' })), true);
check('portal posts a message', portal.write('/fleet_repairs/r1/notes/n2', note('vessel')), true);
check('portal cannot post as the office', portal.write('/fleet_repairs/r1/notes/n3', note('office')), false);
check('office message must carry own uid', as('office1').write('/fleet_repairs/r1/notes/n4', note('office', { uid: 'someone' })), false);
check('empty message rejected', portal.write('/fleet_repairs/r1/notes/n5', note('vessel', { text: '' })), false);
check('message on a non-existent request rejected', portal.write('/fleet_repairs/nope/notes/n6', note('vessel')), false);
const db2 = targaryen.database(rules, Object.assign({}, data, { fleet_repairs: Object.assign({}, data.fleet_repairs,
  { r1: Object.assign({}, data.fleet_repairs.r1, { notes: { n0: { ts: 1, from: 'vessel', author: 'x', text: 'hi' } } }) }) }));
check('messages cannot be edited', db2.as(null).write('/fleet_repairs/r1/notes/n0/text', 'changed'), false);
check('messages cannot be deleted (office)', db2.as({ uid: 'office1' }).write('/fleet_repairs/r1/notes/n0', null), false);
// ── Photos ──
const JPG = 'data:image/jpeg;base64,' + 'A'.repeat(1000);
const pmeta = (from, extra) => Object.assign({ ts: SV, from, by: 'x', stage: from === 'office' ? 'office' : 'before', kb: 200 }, extra || {});
check('portal adds photo (meta + thumb + full in one update)', portal.update('/', {
  'fleet_repairs/r1/photos/p1': pmeta('vessel'), 'repair_thumbs/r1/p1': JPG, 'repair_photos/r1/p1': JPG }), true);
check('portal submits new request with photos in one update', portal.update('/', {
  'fleet_repairs/new9/id': 'new9', 'fleet_repairs/new9/vessel': 'MV Endeavor', 'fleet_repairs/new9/status': 'pending',
  'fleet_repairs/new9/photos/p1': pmeta('vessel'), 'repair_thumbs/new9/p1': JPG, 'repair_photos/new9/p1': JPG }), true);
check('photo data without its metadata rejected', portal.write('/repair_photos/r1/px', JPG), false);
check('photo for a non-existent request rejected', portal.update('/', {
  'fleet_repairs/ghost/photos/p1': pmeta('vessel'), 'repair_photos/ghost/p1': JPG }), false);
check('non-JPEG data rejected', portal.update('/', {
  'fleet_repairs/r1/photos/p2': pmeta('vessel'), 'repair_photos/r1/p2': 'data:text/html;base64,AAAA' }), false);
check('oversized photo rejected', portal.update('/', {
  'fleet_repairs/r1/photos/p3': pmeta('vessel'), 'repair_photos/r1/p3': 'data:image/jpeg;base64,' + 'A'.repeat(460000) }), false);
check('portal cannot post a photo as the office', portal.update('/', {
  'fleet_repairs/r1/photos/p4': pmeta('office'), 'repair_photos/r1/p4': JPG }), false);
check('office adds photo with own uid', as('office1').update('/', {
  'fleet_repairs/r1/photos/p5': pmeta('office', { uid: 'office1' }), 'repair_thumbs/r1/p5': JPG, 'repair_photos/r1/p5': JPG }), true);
const db3 = targaryen.database(rules, Object.assign({}, data, {
  fleet_repairs: Object.assign({}, data.fleet_repairs, { r1: Object.assign({}, data.fleet_repairs.r1, { photos: { p0: { ts: 1, from: 'vessel', by: 'x', stage: 'before', kb: 200 } } }) }),
  repair_photos: { r1: { p0: JPG } }, repair_thumbs: { r1: { p0: JPG } } }));
check('anyone can view a request\'s photos by id', db3.as(null).read('/repair_photos/r1/p0'), true);
check('photos cannot be listed across all requests', db3.as(null).read('/repair_photos'), false);
check('portal cannot delete or replace a photo', db3.as(null).write('/repair_photos/r1/p0', null), false);
check('portal cannot delete photo metadata', db3.as(null).write('/fleet_repairs/r1/photos/p0', null), false);
check('office clean-up: remove full-size copy + mark metadata', db3.as({ uid: 'office1' }).update('/', {
  'repair_photos/r1/p0': null, 'fleet_repairs/r1/photos/p0/removedAt': SV, 'fleet_repairs/r1/photos/p0/removedBy': 'Jason P' }), true);
check('office cannot delete photo metadata (record kept)', db3.as({ uid: 'office1' }).write('/fleet_repairs/r1/photos/p0', null), false);
check('office writes Fleet View blob', as('office1').write('/vesseltrack/MAL-Fleet-Tracker/_ts', 5), true);
console.log('\n' + pass + ' rule checks passed');
