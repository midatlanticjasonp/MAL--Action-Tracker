# End-to-end test of the repair workflow in a real browser, against an in-memory
# Firebase stand-in (tests/e2e/fake-firebase.js). No network or real project needed.
#   pip install playwright openpyxl && playwright install chromium
#   python tests/e2e/run_e2e.py
import json, subprocess, time, sys, os
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
FAKE = open(os.path.join(HERE, 'fake-firebase.js')).read()
BASE = 'http://127.0.0.1:8765'
OUT = os.path.join(HERE, 'out')
os.makedirs(OUT, exist_ok=True)

srv = subprocess.Popen([sys.executable, '-m', 'http.server', '8765', '--bind', '127.0.0.1'], cwd=ROOT,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1)

ROOM = 'MAL-Fleet-Tracker'
SEED = {
  'users': {
    'office1': {'role': 'office', 'name': 'Jason P'},
    'v_endeavor': {'role': 'vessel', 'vessel': 'MV Endeavor'},
  },
  'vesseltrack': {ROOM: {
    '_ts': 1, 'vessels': [{'id': 'vE', 'name': 'MV Endeavor', 'status': 'active', 'tasks': []},
                          {'id': 'vM', 'name': 'MV Mariner', 'status': 'active', 'tasks': []}],
    # v1 data: a repair that only ever existed in the office blob
    'repairRequests': [{'id': 'blobonly1', 'vessel': 'MV Mariner', 'item': 'Old office-only item', 'description': 'x',
                        'priority': 'low', 'status': 'pending', 'submittedAt': 1700000000000, 'officer': 'Bosun'}]
  }},
  'fleet_repairs': {
    'r1': {'id': 'r1', 'vessel': 'MV Endeavor', 'department': 'Engine', 'item': 'Fuel pump #2', 'description': 'Leaking seal',
           'priority': 'high', 'safetyRisk': True, 'officer': '2/E Smith', 'status': 'pending', 'submittedAt': 1764500000000,
           'trackingId': 'REP-2611-TEST1'},
    'r2': {'id': 'r2', 'vessel': 'MV Endeavor', 'department': 'Deck', 'item': 'Mooring winch brake', 'description': 'Brake slipping',
           'priority': 'medium', 'officer': 'C/O', 'status': 'approved', 'submittedAt': 1764400000000,
           'convertedAssignee': 'Bosun Lee'},
    'r5': {'id': 'r5', 'vessel': 'M/V ENDEAVOR', 'department': 'Engine', 'item': 'Gen #1 governor', 'description': 'Hunting',
           'priority': 'high', 'officer': 'C/E', 'status': 'hold', 'holdCategory': 'parts', 'submittedAt': 1764300000000,
           'trackingId': 'REP-6173'},
    'r6': {'id': 'r6', 'vessel': 'MV Ghost', 'item': 'Radar', 'description': 'No picture', 'priority': 'medium',
           'officer': '2/O', 'status': 'approved', 'submittedAt': 1764200000000},
    'r3': {'id': 'r3', 'vessel': 'MV Mariner', 'item': 'Galley fan', 'description': 'Noisy', 'priority': 'low',
           'officer': 'Cook', 'status': 'archived', 'closedAt': 1764000000000, 'submittedAt': 1763000000000,
           'photos': {'oldp1': {'ts': 1763000000000, 'from': 'vessel', 'by': 'Cook', 'stage': 'before', 'kb': 210}}},
  },
  'repair_photos': {'r3': {'oldp1': 'data:image/jpeg;base64,' + 'A' * 2000}},
  'repair_thumbs': {'r3': {'oldp1': 'data:image/jpeg;base64,' + 'A' * 200}},
}
FIX = os.path.join(HERE, 'fixtures')
ACCOUNTS = {'jason@mal.test': {'uid': 'office1', 'password': 'office-pass'},
            'mv-endeavor@vessels.vesseltrack.app': {'uid': 'v_endeavor', 'password': 'ship-pass'}}

results = []
def check(name, cond, detail=''):
    results.append((name, bool(cond)))
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else '  ' + str(detail)))

with sync_playwright() as p:
    chrome = os.environ.get('CHROME_PATH')
    browser = p.chromium.launch(executable_path=chrome, args=['--no-sandbox']) if chrome else p.chromium.launch()
    ctx = browser.new_context(viewport={'width': 1500, 'height': 950})
    def route(r):
        url = r.request.url
        if 'firebase-auth-compat' in url and r.request.frame.url.endswith('index.html'):
            return r.fulfill(body=FAKE, content_type='application/javascript')
        if 'firebase-app-compat' in url:
            return r.fulfill(body=FAKE, content_type='application/javascript')
        if 'gstatic.com' in url or 'fonts.g' in url:
            return r.fulfill(body='', content_type='application/javascript')
        return r.continue_()
    ctx.route('**/*', route)
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('dialog', lambda d: d.accept())

    page.goto(BASE + '/404.html')
    page.evaluate('([db, acc]) => { localStorage.clear(); localStorage.setItem("__fakedb_v1", JSON.stringify(db)); localStorage.setItem("__fake_accounts", JSON.stringify(acc)); }', [SEED, ACCOUNTS])

    # ── OFFICE: sign-in gate ──
    page.goto(BASE + '/index.html')
    page.wait_for_selector('#vtAuthOverlay:not(.hidden)')
    check('sign-in overlay blocks the app before login', page.is_visible('#vtAuthOverlay'))
    page.fill('#vtAuthEmail', 'jason@mal.test'); page.fill('#vtAuthPass', 'wrong'); page.click('#vtAuthBtn')
    page.wait_for_selector('#vtAuthErr.show')
    check('wrong password rejected', 'Incorrect' in page.inner_text('#vtAuthErr'))
    page.fill('#vtAuthPass', 'office-pass'); page.click('#vtAuthBtn')
    page.wait_for_selector('#vtAuthOverlay.hidden', state='attached')
    page.wait_for_timeout(600)
    check('user chip shows signed-in name', page.inner_text('#userChipName') == 'Jason P')

    db = lambda path: page.evaluate('p => window.__fake.get(p)', path)
    check('migration: legacy archived → closed + archived', db('fleet_repairs/r3/status') == 'closed' and db('fleet_repairs/r3/archived') is True)
    check('migration: blob-only request imported to fleet_repairs', (db('fleet_repairs/blobonly1') or {}).get('item') == 'Old office-only item')
    check('migration: blob no longer holds repairs', db('vesseltrack/' + ROOM + '/repairRequests') is None)
    check('migration: legacy assignee upgraded', (db('fleet_repairs/r2/assignee') or {}).get('name') == 'Bosun Lee')
    check('migration: legacy tracking IDs persisted', bool(db('fleet_repairs/r2/trackingId')))
    check('migration flag set', bool(db('vesseltrack/' + ROOM + '/_migrations/repairs_v2/completedAt')))

    page.evaluate("switchView('repairs')"); page.wait_for_timeout(300)
    act = lambda rid, to: page.evaluate('([r,t]) => repairDoAction(r,t)', [rid, to])
    st = lambda rid: db('fleet_repairs/' + rid + '/status')
    tasks = lambda: (db('vesseltrack/' + ROOM + '/vessels/0/tasks') or [])

    # ── Decluttered layout ──
    check('layout: no zero-count summary chips', page.locator("#repairKpiStrip .rq-chip b:text-is('0')").count() == 0)
    check('layout: table fits without sideways scrolling', page.evaluate("(() => { const w = document.querySelector('.rq-table-wrap'); return w.scrollWidth <= w.clientWidth + 1; })()"))
    page.screenshot(path=OUT + '/13_repairs_clean.png')
    page.click("#repairKpiStrip .rq-chip[data-filter='pending']"); page.wait_for_timeout(200)
    check('layout: summary chip filters the table', page.input_value('#repairStatusFilter') == 'pending'
          and page.evaluate("[...document.querySelectorAll('#repairTableBody tr.rq-row .rstat')].every(e => e.textContent.trim() === 'Pending')"))
    page.click("#repairKpiStrip .rq-chip[data-filter='pending']"); page.wait_for_timeout(200)
    check('layout: clicking the chip again goes back to open requests', page.input_value('#repairStatusFilter') == 'open')
    page.fill('#repairSearch', 'winch'); page.wait_for_timeout(400)
    check('layout: search narrows to matching requests', page.locator('#repairTableBody tr.rq-row').count() == 1 and 'Mooring winch' in page.inner_text('#repairTableBody'))
    page.click('#repairClearFilters'); page.wait_for_timeout(200)
    check('layout: clear filters resets search', page.input_value('#repairSearch') == '' and page.locator('#repairTableBody tr.rq-row').count() > 1)
    page.evaluate("document.getElementById('rrow-r1').querySelector('.rq-more').click()"); page.wait_for_selector('.rq-menu')
    menu = page.inner_text('.rq-menu')
    check('layout: ⋯ menu holds the secondary actions', all(x in menu for x in ['Put on Hold', 'Cancel Request', 'Print service ticket', 'Copy office link']))
    page.keyboard.press('Escape')
    check('layout: Escape closes the menu', page.locator('.rq-menu').count() == 0)
    rows_ts = lambda: page.evaluate("[...document.querySelectorAll('#repairTableBody tr.rq-row')].map(r => getRepair(r.id.slice(5)).submittedAt)")
    ts = rows_ts()
    check('sort: newest first by default', page.input_value('#repairSortSelect') == 'newest' and ts == sorted(ts, reverse=True), ts)
    page.click('#repairAgeHeader'); page.wait_for_timeout(200)
    ts = rows_ts()
    check('sort: clicking Age flips to oldest first', page.input_value('#repairSortSelect') == 'oldest' and ts == sorted(ts) and 'oldest' in page.inner_text('#repairAgeHeader').lower(), ts)
    page.select_option('#repairSortSelect', 'urgent'); page.wait_for_timeout(200)
    order = page.evaluate("[...document.querySelectorAll('#repairTableBody tr.rq-row')].map(r => r.id)")
    check('sort: most urgent first option', order and order[0] == 'rrow-r1', order)
    page.reload(); page.wait_for_timeout(1500); page.evaluate("switchView('repairs')"); page.wait_for_timeout(300)
    check('sort: choice remembered after reload', page.input_value('#repairSortSelect') == 'urgent')
    page.select_option('#repairSortSelect', 'newest'); page.wait_for_timeout(200)

    # ── Approved before v2 / no task → "Add to Fleet View" ──
    page.wait_for_selector("tr:has-text('Mooring winch brake') button:has-text('Add to Fleet View')", timeout=3000)
    n_btn = page.locator("tr:has-text('Mooring winch brake') button:has-text('Add to Fleet View')").count()
    check('approved request without task shows Add to Fleet View', n_btn >= 1, n_btn)
    page.click("tr:has-text('Mooring winch brake') button:has-text('Add to Fleet View')"); page.wait_for_selector('#taskModal.open')
    check('vessel pre-selected for exact name', page.input_value('#rabVessel') == 'vE')
    page.click("#taskModal button:has-text('Save Task')"); page.wait_for_timeout(500)
    r2 = db('fleet_repairs/r2')
    check('task created + linked, status unchanged', r2['status'] == 'approved' and any(t['id'] == r2.get('convertedTaskId') for t in tasks()))
    check('link recorded in audit trail', any(h['type'] == 'link' for h in r2['history'].values()))
    page.click("tr:has-text('REP-6173') button:has-text('Add to Fleet View')"); page.wait_for_selector('#taskModal.open')
    check('tolerant match: "M/V ENDEAVOR" → MV Endeavor', page.input_value('#rabVessel') == 'vE')
    check('task status pre-set from repair (On Hold)', page.input_value('#tStatus') == 'onhold')
    page.click("#taskModal button:has-text('Save Task')"); page.wait_for_timeout(500)
    r5 = db('fleet_repairs/r5'); t5 = next((t for t in tasks() if t['id'] == r5.get('convertedTaskId')), None)
    check('REP-6173 now in Endeavor Fleet View, still On Hold', t5 is not None and t5['status'] == 'onhold' and r5['status'] == 'hold')
    page.click("tr:has-text('Radar') button:has-text('Add to Fleet View')"); page.wait_for_selector('#taskModal.open')
    check('unknown vessel asks you to choose', page.input_value('#rabVessel') == '' and 'choose one' in page.inner_text('#repairApprovalBanner'))
    page.click("#taskModal button:has-text('Save Task')"); page.wait_for_timeout(200)
    check('save blocked until a vessel is chosen', page.is_visible('#taskModal.open') and not db('fleet_repairs/r6/convertedTaskId'))
    page.select_option('#rabVessel', 'vM'); page.click("#taskModal button:has-text('Save Task')"); page.wait_for_timeout(500)
    check('task added to chosen vessel', db('fleet_repairs/r6/convertedVesselId') == 'vM')
    check('button gone once linked', page.locator("tr:has-text('Mooring winch brake') button:has-text('Add to Fleet View')").count() == 0)
    page.evaluate("state.activeVesselId='vE'")

    # ── Approve flow: cancel leaves it pending (old bug) ──
    page.click("tr:has-text('REP-2611-TEST1') button.ract-approve")
    page.wait_for_selector('#taskModal.open')
    check('approve opens task modal with banner', page.is_visible('#repairApprovalBanner'))
    page.click("#taskModal button:has-text('Cancel')"); page.wait_for_timeout(300)
    check('cancelling approval leaves request Pending (was: Approved with no task)', st('r1') == 'pending')

    page.click("tr:has-text('REP-2611-TEST1') button.ract-approve"); page.wait_for_selector('#taskModal.open')
    page.fill('#tAssign', 'Chief Eng Brown'); page.fill('#tAssignEmail', 'ce@mal.test'); page.fill('#tEnd', '2026-12-10')
    page.click("#taskModal button:has-text('Save Task')"); page.wait_for_timeout(500)
    r1 = db('fleet_repairs/r1')
    check('approve + save → Approved', r1['status'] == 'approved')
    check('linked to the exact new task', r1.get('convertedTaskId') and any(t['id'] == r1['convertedTaskId'] for t in tasks()))
    check('owner + due date copied to repair', r1['assignee']['name'] == 'Chief Eng Brown' and r1['dueDate'] == '2026-12-10')
    h = list(r1['history'].values())
    check('approval recorded with actor + uid', any(x['type'] == 'status' and x['to'] == 'approved' and x['actor'] == 'Jason P' and x['uid'] == 'office1' for x in h))
    task_id = r1['convertedTaskId']

    # ── Issue 1: Approved → On Hold needs category + reason ──
    act('r1', 'hold'); page.wait_for_selector('#repairCommentModal.open')
    page.click('#rcmConfirm'); page.wait_for_timeout(150)
    check('hold refuses without category', 'category' in page.inner_text('#rcmErr') and st('r1') == 'approved')
    page.select_option('#rcmHoldCat', 'parts'); page.click('#rcmConfirm'); page.wait_for_timeout(150)
    check('hold refuses without reason', 'reason' in page.inner_text('#rcmErr').lower() and st('r1') == 'approved')
    page.fill('#rcmReason', 'Seal kit on backorder, ETA 5 Dec'); page.click('#rcmConfirm'); page.wait_for_timeout(400)
    r1 = db('fleet_repairs/r1')
    check('Approved → On Hold works', r1['status'] == 'hold' and r1['holdCategory'] == 'parts')
    check('linked task followed to On Hold', next(t for t in tasks() if t['id'] == task_id)['status'] == 'onhold')
    page.screenshot(path=OUT + '/01_hold.png')

    # ── Revert to Pending (reason) then re-approve without duplicating the task ──
    act('r1', 'pending'); page.wait_for_selector('#repairCommentModal.open')
    page.fill('#rcmReason', 'Scope needs re-review by superintendent'); page.click('#rcmConfirm'); page.wait_for_timeout(300)
    check('On Hold → Pending (revert) works', st('r1') == 'pending' and db('fleet_repairs/r1/holdCategory') is None)
    n_tasks = len(tasks())
    act('r1', 'approved'); page.wait_for_timeout(400)
    check('re-approve reuses existing task (no duplicate)', st('r1') == 'approved' and len(tasks()) == n_tasks and not page.is_visible('#taskModal.open'))

    # ── Issue 2: reassign after approval ──
    page.evaluate("openRepairEditModal('r1')"); page.wait_for_selector('#repairEditModal.open')
    page.fill('#reAssignName', 'Mike Torres'); page.select_option('#reAssignType', 'contractor')
    page.fill('#reAssignCompany', 'ACME Marine Services'); page.fill('#reAssignEmail', 'mike@acme.test')
    page.fill('#reDue', '2026-12-20'); page.select_option('#rePriority', 'critical')
    page.fill('#reParts', 'Seal kit P/N 123-456 x1'); page.fill('#reReason', 'C/E on leave — contractor attending')
    page.click("#repairEditModal button:has-text('Save Changes')"); page.wait_for_timeout(400)
    r1 = db('fleet_repairs/r1'); t = next(t for t in tasks() if t['id'] == task_id)
    check('reassigned to contractor after approval', r1['assignee'] == {'name': 'Mike Torres', 'type': 'contractor', 'company': 'ACME Marine Services', 'email': 'mike@acme.test'})
    check('Issue 3: due date / priority / parts editable post-approval', r1['dueDate'] == '2026-12-20' and r1['priority'] == 'critical' and r1['partsRequired'].startswith('Seal'))
    check('edits pushed to linked task', t['assignee'] == 'Mike Torres' and t['endDate'] == '2026-12-20' and t['priority'] == 'critical')
    edit = [x for x in db('fleet_repairs/r1/history').values() if x['type'] == 'edit']
    check('edit logged field-by-field with reason', edit and 'assignee' in edit[-1]['changes'] and edit[-1]['reason'].startswith('C/E'))

    # ── Task → repair sync from Fleet View ──
    page.evaluate("switchView('fleet')"); page.evaluate("state.activeVesselId='vE'; renderSidebar(); renderContent();")
    page.evaluate(f"openEditTaskModal('{task_id}')"); page.wait_for_selector('#taskModal.open')
    check('task modal shows linked-repair note', page.is_visible('.linked-repair-note'))
    page.select_option('#tStatus', 'onhold'); page.click("#taskModal button:has-text('Save Task')")
    page.wait_for_selector('#repairCommentModal.open')
    page.click("#repairCommentModal button:has-text('Cancel')"); page.wait_for_timeout(300)
    check('cancelling reason undoes the task change', next(t for t in tasks() if t['id'] == task_id)['status'] == 'notstarted' and st('r1') == 'approved')
    page.evaluate(f"openEditTaskModal('{task_id}')"); page.select_option('#tStatus', 'inprogress'); page.click("#taskModal button:has-text('Save Task')")
    page.wait_for_timeout(400)
    check('task In Progress → repair In Progress (no reason needed)', st('r1') == 'in_progress')
    hist = list(db('fleet_repairs/r1/history').values())
    check('task-driven change tagged in audit', any(x.get('source') == 'task' and x.get('to') == 'in_progress' for x in hist))
    page.evaluate(f"toggleCheck('{task_id}', {{checked:true}})"); page.wait_for_timeout(400)
    check('ticking task complete → repair Completed', st('r1') == 'completed')

    # ── progress note + retract ──
    page.evaluate("switchView('repairs')"); page.evaluate("_openRepairDetailIds.add('r1'); renderRepairTable()")
    page.fill('#su-input-r1', 'Seal replaced, pressure test OK'); page.click("#rdetail-r1 button:has-text('+ Add Update')"); page.wait_for_timeout(300)
    page.fill('#su-input-r1', 'Wrong entry'); page.click("#rdetail-r1 button:has-text('+ Add Update')"); page.wait_for_timeout(300)
    upd = db('fleet_repairs/r1/statusUpdates'); wrong = [k for k, v in upd.items() if v['text'] == 'Wrong entry'][0]
    page.evaluate(f"retractStatusUpdate('r1','{wrong}')"); page.fill('#rcmReason', 'Logged against wrong job'); page.click('#rcmConfirm'); page.wait_for_timeout(300)
    upd = db('fleet_repairs/r1/statusUpdates')
    check('progress note retracted, not deleted', upd[wrong].get('retracted', {}).get('reason') == 'Logged against wrong job' and len(upd) == 2)

    # ── Verify & close, then reopen ──
    act('r1', 'closed'); page.wait_for_selector('#serviceTicketOverlay.open')
    wd = page.input_value('#st-workDone')
    check('ticket pre-fills work log without retracted entry', 'Seal replaced' in wd and 'Wrong entry' not in wd)
    check('supervisor pre-filled with signed-in user', page.input_value('#st-supervisorName') == 'Jason P')
    page.click("#serviceTicketOverlay button:has-text('Verify')"); page.wait_for_timeout(400)
    r1 = db('fleet_repairs/r1')
    check('Completed → Closed via service ticket', r1['status'] == 'closed' and r1['closedBySupervisor'] == 'Jason P' and r1.get('closedAt'))
    act('r1', 'in_progress'); page.wait_for_selector('#repairCommentModal.open'); page.fill('#rcmReason', 'Leak returned after 2 days'); page.click('#rcmConfirm'); page.wait_for_timeout(300)
    r1 = db('fleet_repairs/r1')
    check('Closed → reopened (reason) clears closedAt', r1['status'] == 'in_progress' and 'closedAt' not in r1)
    check('cannot jump In Progress → Closed directly', page.evaluate("transitionRepair('r1','closed')") is False and st('r1') == 'in_progress')

    # ── Cancel + archive (no delete) ──
    act('r2', 'cancelled'); page.wait_for_selector('#repairCommentModal.open'); page.fill('#rcmReason', 'Duplicate of REP-2611-TEST1'); page.click('#rcmConfirm'); page.wait_for_timeout(300)
    page.evaluate("repairSetArchived('r2', true)"); page.wait_for_timeout(300)
    check('cancel with reason, then archive', st('r2') == 'cancelled' and db('fleet_repairs/r2/archived') is True and db('fleet_repairs/r2/cancelReason').startswith('Duplicate'))

    # ── Failed write is surfaced (simulated rules rejection) ──
    page.evaluate("window.__fakeDeny = /fleet_repairs\\/blobonly1/"); act('blobonly1', 'cancelled')
    page.fill('#rcmReason', 'x'); page.click('#rcmConfirm'); page.wait_for_timeout(300)
    check('rejected write shows an error toast', 'NOT saved' in page.inner_text('#toast'))
    check('rejected write rolled back on screen', page.evaluate("getRepair('blobonly1').status") == 'pending')
    page.evaluate("window.__fakeDeny = null")

    # ── Excel export includes audit trail ──
    with page.expect_download() as dl:
        page.evaluate("generateRepairReport()")
    path = OUT + '/report.xlsx'; dl.value.save_as(path)
    import openpyxl
    wb = openpyxl.load_workbook(path)
    check('report has Audit Trail sheet with entries', 'Audit Trail' in wb.sheetnames and wb['Audit Trail'].max_row > 10)

    # screenshots for review
    page.evaluate("setRepairFilter('status','all',document.querySelector('#repairStatusPills .repair-pill:nth-child(2)'))")
    page.evaluate("_openRepairDetailIds.clear(); _openRepairDetailIds.add('r1'); renderRepairTable()")
    page.wait_for_timeout(300)
    page.screenshot(path=OUT + '/02_repairs_table.png', full_page=False)
    page.locator('#rdetail-r1').screenshot(path=OUT + '/03_detail_audit.png')
    act('r1', 'hold'); page.wait_for_selector('#repairCommentModal.open'); page.select_option('#rcmHoldCat', 'vendor')
    page.fill('#rcmReason', 'Waiting for ACME technician availability'); page.wait_for_timeout(200)
    page.locator('#repairCommentModal .modal').screenshot(path=OUT + '/04_reason_modal.png')
    page.click("#repairCommentModal button:has-text('Cancel')")
    page.evaluate("openRepairEditModal('r1')"); page.wait_for_timeout(200)
    page.locator('#repairEditModal .modal').screenshot(path=OUT + '/05_edit_modal.png')
    page.click("#repairEditModal button:has-text('Cancel')")
    # ── Direct links + messages (office) ──
    page.evaluate("setRepairFilter('status','pending',document.querySelector('#repairStatusPills .repair-pill:nth-child(3)'))")
    page.evaluate("_openRepairDetailIds.clear(); openRepairByRef('REP-2611-TEST1')"); page.wait_for_timeout(300)
    check('link: opens request even when filtered out', page.is_visible('#rdetail-r1') and page.evaluate("repairFilter.status") == 'all')
    page.fill('#notes-input-r1', 'Which pump is leaking — port or stbd?'); page.click("#rdetail-r1 button:has-text('Send')"); page.wait_for_timeout(300)
    n1 = list((db('fleet_repairs/r1/notes') or {}).values())
    check('office message saved with uid + author', len(n1) == 1 and n1[0]['from'] == 'office' and n1[0]['uid'] == 'office1' and n1[0]['author'] == 'Jason P')
    page.locator('#rdetail-r1').screenshot(path=OUT + '/07_office_messages.png')
    page.evaluate("switchView('fleet'); state.activeVesselId='vE'; renderSidebar(); renderContent();"); page.wait_for_timeout(200)
    chip = page.locator(".repair-link-chip:has-text('REP-2611-TEST1')")
    check('Fleet View task shows repair chip', chip.count() == 1)
    chip.click(); page.wait_for_timeout(300)
    check('chip opens the repair request', page.evaluate('currentView') == 'repairs' and page.is_visible('#rdetail-r1'))
    page.evaluate("switchView('dashboard')"); page.wait_for_timeout(200)
    page.goto(BASE + '/index.html#REP-6173'); page.wait_for_timeout(1200)
    check('link: index.html#REP-6173 opens that request after reload', page.evaluate('currentView') == 'repairs' and page.is_visible('#rdetail-r5'))
    page.evaluate("_openRepairDetailIds.clear(); renderRepairTable()")

    # ── Photos (office) ──
    page.evaluate("openRepairByRef('REP-2611-TEST1')"); page.wait_for_timeout(300)
    page.click("#rphotos-r1 button:has-text('Add photos')"); page.wait_for_selector('#repairPhotoModal.open')
    page.set_input_files('#rpmPicker input[type=file]', os.path.join(FIX, 'defect-2.png')); page.wait_for_timeout(1200)
    check('office: photo preview shown', page.locator('#rpmPicker .rp-preview img').count() == 1)
    page.click('#rpmUpload'); page.wait_for_timeout(800)
    pm = list((db('fleet_repairs/r1/photos') or {}).items())
    full = db('repair_photos/r1/' + pm[0][0]) if pm else ''
    check('office: photo stored as compressed JPEG with metadata', len(pm) == 1 and pm[0][1]['from'] == 'office' and pm[0][1]['uid'] == 'office1'
          and full.startswith('data:image/jpeg;base64,') and len(full) < 330000, (len(pm), len(full or '')))
    check('office: PNG converted, long side ≤ 1280px', pm and max(pm[0][1]['w'], pm[0][1]['h']) == 1280)
    check('office: thumbnail ≤ 60k chars', len(db('repair_thumbs/r1/' + pm[0][0]) or '') < 60000)
    page.wait_for_selector('#rphotos-r1 .rp-thumb img', timeout=3000)
    check('office: thumbnail shown in detail panel', page.locator('#rphotos-r1 .rp-thumb img').count() == 1)
    check('office: photo count on row', '📷 1' in page.inner_text('#rrow-r1'))
    page.click('#rphotos-r1 .rp-thumb'); page.wait_for_selector('.rp-viewer.open img', timeout=3000)
    check('office: viewer opens full-size photo', page.evaluate("document.querySelector('.rp-viewer img').naturalWidth") == 1280 or page.evaluate("document.querySelector('.rp-viewer img').naturalHeight") == 1280)
    page.keyboard.press('Escape')
    page.evaluate("openPhotoStorageModal()"); page.wait_for_selector('#photoStorageModal.open')
    page.select_option('#psMonths', '6'); page.wait_for_timeout(200)
    check('storage: shows usage and clean-up candidates', 'Photos stored' in page.inner_text('#psBody') and '1</b> photo' in page.inner_html('#psCandidates'))
    page.locator('#photoStorageModal .modal').screenshot(path=OUT + '/10_photo_storage.png')
    page.click('#psCleanBtn'); page.wait_for_timeout(600)
    check('storage: full-size removed, thumbnail + record kept', db('repair_photos/r3/oldp1') is None and db('repair_thumbs/r3/oldp1')
          and db('fleet_repairs/r3/photos/oldp1/removedAt') and any(h['type'] == 'photos_removed' for h in (db('fleet_repairs/r3/history') or {}).values()))
    page.click("#photoStorageModal button:has-text('Close')")
    page.evaluate("_openRepairDetailIds.clear(); renderRepairTable()")
    office_errors = list(errors)

    # ── VESSEL PORTAL ──
    errors.clear()
    vp = ctx.new_page(); vp.on('pageerror', lambda e: errors.append(str(e))); vp.on('dialog', lambda d: d.accept())
    vp.goto(BASE + '/vesselrepair.html')
    vp.wait_for_selector('#lockOverlay:not(.hidden)')
    vp.select_option('#lockVesselSelect', 'MV Endeavor'); vp.fill('#lockPinInput', '0000'); vp.click('.lock-btn'); vp.wait_for_timeout(300)
    check('vessel: wrong PIN rejected (original PIN screen)', 'Incorrect PIN' in vp.inner_text('#lockError'))
    vp.fill('#lockPinInput', '1471'); vp.click('.lock-btn'); vp.wait_for_timeout(700)
    check('vessel: unlocked with PIN and locked to its vessel', vp.input_value('#rfVessel') == 'MV Endeavor' and vp.is_disabled('#rfVessel'))
    vdb = lambda path: vp.evaluate('p => window.__fake.get(p)', path)
    def fill_form(item):
        vp.select_option('#rfDept', 'Engine'); vp.fill('#rfItem', item); vp.fill('#rfDesc', 'Test description'); vp.fill('#rfOfficer', '3/E Kim')
    fill_form('Bilge alarm sensor')
    check('vessel: Engine checklist shown for Engine dept', 'Restart attempted' in vp.inner_text('#tsChecks'))
    vp.check("input[name=tsStatus][value=down]")
    check('vessel: workaround field appears for Out of service', vp.is_visible('#tsWorkaround'))
    vp.fill('#tsWorkaround', 'Bilge levels checked manually every 2h')
    vp.check("#tsChecks input[value=power]"); vp.check("#tsChecks input[value=restart]")
    vp.fill('#tsChecksOther', 'Float switch cleaned')
    vp.fill('#tsAlarm', 'BA-02 sensor fault'); vp.check("input[name=tsSpares][value=yes]")
    check('vessel: spare parts field appears for Yes', vp.is_visible('#tsSpareParts'))
    vp.fill('#tsSpareParts', 'Float switch P/N FS-200 x1'); vp.fill('#tsFindings', 'Alarm stays on with dry bilge. Cleaned float, no change.')
    vp.screenshot(path=OUT + '/11_vessel_troubleshooting.png', full_page=True)
    vp.set_input_files('#rfPhotos input[type=file]', [os.path.join(FIX, 'defect-1.jpg'), os.path.join(FIX, 'defect-2.png')])
    vp.wait_for_timeout(1500)
    check('vessel: 2 photo previews on the form', vp.locator('#rfPhotos .rp-preview img').count() == 2)
    vp.click('#submitBtn'); vp.wait_for_timeout(800)
    recs = [r for r in (vdb('fleet_repairs') or {}).values() if r.get('item') == 'Bilge alarm sensor']
    check('vessel: request created with tracking ID + create history', recs and recs[0]['trackingId'].startswith('REP-') and any(h['type'] == 'create' for h in recs[0]['history'].values()))
    check('vessel: receipt shows tracking ID', recs and recs[0]['trackingId'] in vp.inner_text('#successRef'))
    ts = (recs[0].get('troubleshooting') or {}) if recs else {}
    check('vessel: troubleshooting saved with request', ts.get('status') == 'down' and ts.get('checks') == ['power', 'restart']
          and ts.get('spareParts', '').startswith('Float') and ts.get('alarmCode') == 'BA-02 sensor fault' and 'cleaned float' in ts.get('findings', '').lower(), ts)
    check('vessel: receipt lists troubleshooting', 'Out of service' in vp.inner_text('#receiptTable') and 'Restart attempted' in vp.inner_text('#receiptTable'))
    bilge_tid = recs[0]['trackingId'] if recs else ''
    ph = (recs[0].get('photos') or {}) if recs else {}
    check('vessel: photos saved with the request (stage "before", no uid)', len(ph) == 2 and all(p['stage'] == 'before' and 'uid' not in p for p in ph.values()))
    sizes = [len(vdb('repair_photos/' + recs[0]['id'] + '/' + k) or '') for k in ph]
    check('vessel: 4000x3000 photo shrunk below 330k chars', sizes and all(0 < x < 330000 for x in sizes), sizes)
    check('vessel: big photos are NOT inside the repair record', all('data:image' not in json.dumps(v) for v in [recs[0]]))

    # offline submit → queued → flushed on reconnect
    vp.evaluate("resetForm(); window.__fake.setOnline(false)"); vp.wait_for_timeout(200)
    fill_form('Offline item'); vp.click('#submitBtn'); vp.wait_for_timeout(300)
    queued = vp.evaluate("JSON.parse(localStorage.getItem('vt_repair_queue_v2')||'[]').length")
    check('vessel: offline submission queued on device', queued == 1 and not any(r.get('item') == 'Offline item' for r in (vdb('fleet_repairs') or {}).values()))
    vp.evaluate("window.__fake.setOnline(true)"); vp.wait_for_timeout(700)
    offline_rec = [r for r in (vdb('fleet_repairs') or {}).values() if r.get('item') == 'Offline item']
    check('vessel: blank troubleshooting section stores nothing', offline_rec and 'troubleshooting' not in offline_rec[0])
    check('vessel: form reset clears troubleshooting', vp.evaluate("document.querySelectorAll('input[name=tsStatus]:checked').length") == 0)
    check('vessel: queue flushed on reconnect', any(r.get('item') == 'Offline item' for r in (vdb('fleet_repairs') or {}).values())
          and vp.evaluate("JSON.parse(localStorage.getItem('vt_repair_queue_v2')||'[]').length") == 0)

    # status tab: r1 in progress (from office) → crew completes it
    vp.evaluate("switchPortalTab('status')"); vp.wait_for_timeout(500)
    cards = vp.inner_text('#requestListWrap')
    check('vessel: sees In Progress status + contractor owner', 'in progress' in cards.lower() and 'Mike Torres' in cards)
    check('vessel: does not see other vessels\' requests', 'Galley fan' not in cards and 'Old office-only' not in cards)
    vp.click(".request-card:has-text('Fuel pump #2') .close-report-btn"); vp.wait_for_selector('#crmOverlay.open')
    vp.fill('#crmWorkDone', 'Fitted new seal kit; ran pump 2h, no leaks'); vp.fill('#crmClosedBy', '2/E Smith'); vp.fill('#crmPartsUsed', 'Seal kit 123-456')
    vp.set_input_files('#crmPhotos input[type=file]', os.path.join(FIX, 'after-1.jpg')); vp.wait_for_timeout(1200)
    vp.click('#crmConfirmBtn'); vp.wait_for_timeout(800)
    after = [p for p in (vdb('fleet_repairs/r1/photos') or {}).values() if p['stage'] == 'after']
    check('vessel: after photo saved with completion', len(after) == 1 and after[0]['by'] == 'MV Endeavor — 2/E Smith')
    r1 = vdb('fleet_repairs/r1')
    check('vessel: completion → Completed (not Closed)', r1['status'] == 'completed' and r1['completedBy'] == '2/E Smith' and r1.get('completedFromVessel'))
    check('vessel: completion logged in audit trail', any(h.get('source') == 'vessel' and h.get('to') == 'completed' for h in r1['history'].values()))
    vp.wait_for_timeout(300)
    vp.click(".request-card:has-text('Fuel pump #2') button:has-text('Photos')"); vp.wait_for_timeout(800)
    check('vessel: card photo gallery shows office + after photos', vp.locator(".request-card:has-text('Fuel pump #2') .rp-thumb img").count() == 2)
    vp.locator(".request-card:has-text('Fuel pump #2')").screenshot(path=OUT + '/09_vessel_photos.png')
    vp.click(".request-card:has-text('Fuel pump #2') button:has-text('Hide photos')"); vp.wait_for_timeout(200)
    vp.screenshot(path=OUT + '/06_vessel_status.png', full_page=True)

    # ── Messages (vessel) ──
    card = ".request-card:has-text('Fuel pump #2')"
    vp.evaluate("setStatusFilter('open')"); vp.wait_for_timeout(200)
    check('vessel: new office message flagged', vp.locator(card + " .msg-new").count() == 1 and 'new message' in vp.inner_text('#requestListWrap'))
    vp.click(card + " .msg-btn"); vp.wait_for_timeout(200)
    check('vessel: sees office message', 'port or stbd' in vp.inner_text(card))
    vp.fill('#msg-input-r1', 'Port side pump. Seal kit fitted, monitoring.'); vp.fill('#msg-name-r1', '2/E Smith')
    vp.click(card + " .msg-send"); vp.wait_for_timeout(400)
    vn = [n for n in (vdb('fleet_repairs/r1/notes') or {}).values() if n['from'] == 'vessel']
    check('vessel: reply saved (no uid, vessel + name)', len(vn) == 1 and 'uid' not in vn[0] and vn[0]['author'] == 'MV Endeavor — 2/E Smith')
    check('vessel: officer name remembered', vp.evaluate("localStorage.getItem('vt_officer_name')") == '2/E Smith')
    vp.evaluate("window.__fake.setOnline(false)"); vp.wait_for_timeout(200)
    vp.fill('#msg-input-r1', 'Sent while offline'); vp.click(card + " .msg-send"); vp.wait_for_timeout(300)
    check('vessel: offline message shown as waiting', 'waiting to send' in vp.inner_text(card))
    vp.evaluate("window.__fake.setOnline(true)"); vp.wait_for_timeout(800)
    check('vessel: offline message delivered on reconnect', any(n['text'] == 'Sent while offline' for n in (vdb('fleet_repairs/r1/notes') or {}).values()))
    vp.locator(card).screenshot(path=OUT + '/08_vessel_messages.png')
    vp.goto(BASE + '/vesselrepair.html?vessel=MV%20Endeavor#REP-2611-TEST1'); vp.wait_for_timeout(1200)
    check('vessel link: opens Track Status on that card with messages', vp.is_visible('#statusView') and vp.is_visible('#msg-input-r1'))
    vessel_errors = list(errors)

    # office sees the vessel completion live
    page.bring_to_front(); page.wait_for_timeout(800)
    check('office: vessel completion arrives live (child_changed)', page.evaluate("getRepair('r1').status") == 'completed')
    page.evaluate("switchView('repairs')"); page.wait_for_timeout(300)
    check('office: unread badge on row + tab marker', page.locator('#rnb-r1').count() == 1 and 'has-unread-notes' in page.get_attribute('#navRepairs', 'class'))
    page.evaluate("toggleRepairDetail('r1')"); page.wait_for_timeout(200)
    check('office: opening the request clears unread', page.locator('#rnb-r1').count() == 0 and page.evaluate("unreadVesselNotes(getRepair('r1'))") == 0)

    sp = ctx.new_page(); sp_err = []; sp.on('pageerror', lambda e: sp_err.append(str(e)))
    sp.goto(BASE + '/suppliers.html'); sp.wait_for_timeout(400)
    gate = sp.is_visible('#vtAuthOverlay')
    sp.fill('#vtAuthEmail', 'mv-endeavor@vessels.vesseltrack.app'); sp.fill('#vtAuthPass', 'ship-pass'); sp.click('#vtAuthBtn'); sp.wait_for_timeout(500)
    check('suppliers: vessel account refused (office only)', sp.is_visible('#vtAuthOverlay') and 'office' in sp.inner_text('#vtAuthErr'))
    sp.fill('#vtAuthEmail', 'jason@mal.test'); sp.fill('#vtAuthPass', 'office-pass'); sp.click('#vtAuthBtn'); sp.wait_for_timeout(600)
    check('suppliers: sign-in gate then loads for office user', gate and not sp.is_visible('#vtAuthOverlay') and 'Live' in sp.inner_text('#connLabel') and not sp_err, sp_err)
    page.evaluate(f"openRepairByRef('{bilge_tid}')"); page.wait_for_timeout(400)
    rid = page.evaluate(f"(state.repairRequests.find(r => r.trackingId === '{bilge_tid}')||{{}}).id")
    blk = page.inner_text(f'#rdetail-{rid} .ts-block') if rid else ''
    check('office: troubleshooting shown in request details', 'Out of service' in blk and 'Restart attempted' in blk and 'Float switch cleaned' in blk and 'BA-02' in blk, blk)
    check('office: Out of service chip on row', 'Out of service' in page.inner_text(f'#rrow-{rid}'))
    page.locator(f'#rdetail-{rid} .ts-block').screenshot(path=OUT + '/12_office_troubleshooting.png')
    check('no uncaught JS errors (office)', not office_errors, office_errors)
    check('no uncaught JS errors (vessel)', not vessel_errors, vessel_errors)
    browser.close()

srv.terminate()
failed = [n for n, ok in results if not ok]
print('\n%d/%d checks passed' % (len(results) - len(failed), len(results)))
sys.exit(1 if failed else 0)
