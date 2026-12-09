# Repair Workflow v2: setup and rollout

This release changes three things:

1. **Repair state machine.** Approved requests are no longer locked. Status changes can now go back, sideways and forward. A reason is required when an item is reverted, put on hold, cancelled or reopened.
2. **Permanent audit trail.** Every status change, reassignment, edit and progress note is written to `fleet_repairs/{id}/history`. Each entry records the signed-in user's name and ID and a server timestamp. The database rules make this history append-only, so entries can be added but never changed or deleted.
3. **Office sign-in (Firebase Authentication).** Office staff sign in with their own email and password, so every office action is recorded against a real person. **The vessel portal is unchanged:** it still uses the vessel picker and PIN screen in `vesselrepair.html`.

---

## 1. Status flow

```
            ┌──────── Revert* ───────┐
            ▼                        │
 Pending ──Approve──► Approved ──Start──► In Progress ──Complete──► Completed ──Verify & Close──► Closed
   │  ▲                 │  ▲               │                          │                           │
   │  └── Reinstate* ── │  └── Revert* ────┘                          └── Reopen for rework* ◄────┘ Reopen*
   │        Cancelled ◄─┴──── Cancel* (from any open status)
   └──────► On Hold* ◄──────── Hold* (from Pending / Approved / In Progress)
             └── Resume ──► In Progress / Approved
```
`*` = a reason is required, and it is stored in the audit trail.
On Hold also requires a category: Parts / Ops schedule / Vendor / Budget / Class-flag-PSC / Other.

| From → To | Pending | Approved | In Progress | On Hold | Completed | Closed | Cancelled |
|---|---|---|---|---|---|---|---|
| **Pending** | – | ✓ | – | ✱ | ✓ | – | ✱ |
| **Approved** | ✱ | – | ✓ | ✱ | ✓ | – | ✱ |
| **In Progress** | ✱ | ✱ | – | ✱ | ✓ | – | ✱ |
| **On Hold** | ✱ | ✓ | ✓ | – | ✓ | – | ✱ |
| **Completed** | – | – | ✱ | – | – | ✓ (service ticket) | – |
| **Closed** | – | – | ✱ | – | – | – | – |
| **Cancelled** | ✱ | – | – | – | – | – | – |

The rules live in **`repair-workflow.js`**. Both the office app and the vessel portal load that one file, so the two can't disagree about which moves are allowed.

**Two-step close-out.** Crew (in the vessel portal, via *Complete & Report*) or the office mark the work *Completed* and attach a work report. The office then verifies it with *Verify & Close*, which fills in the service ticket and sets the status to *Closed*.

**Fleet View sync.** A repair and its linked tracker task stay in step, in both directions:

| Repair status | Linked task status |
|---|---|
| Pending / Approved | Not Started |
| In Progress | In Progress |
| On Hold | On Hold |
| Completed / Closed | Complete |
| Cancelled | On Hold, with the task name prefixed `[CANCELLED]` |

Owner, priority and due date also stay in sync both ways. A task change that would need a reason on the repair side (for example, setting the task to On Hold) opens the reason box. If you press Cancel there, the task change is undone.

**No deletes.** The office can't delete a request, because that would erase its audit trail. Use **More… → Cancel Request** and then **Archive**. Progress notes are *retracted* (shown struck through, with the reason) instead of being deleted.

**Repair Requests page layout.**
- **Summary line:** clickable counts of what needs attention (Needs review, Approved / in progress, On hold, Awaiting verification, Critical, Out of service, Overdue, Unread messages, Not in Fleet View). Zero counts are hidden, and clicking a count filters the list.
- **Filter bar:** search, status, vessel and priority.
- **Sort order:** *Newest first* by default. The sort dropdown also offers *Oldest first* and *Most urgent first*. Most urgent means critical, safety-risk or out-of-service items, then overdue, then needs review, then unread messages, then awaiting verification. Clicking the **Age** column header flips between newest and oldest. Each computer remembers the last choice.
- **Actions:** each row shows one main action. Everything else (edit/reassign, other status changes, archive, print, copy links) is in the row's **⋯** menu.
- **Header ⋯ menu:** *Copy vessel portal link* and *Photo storage*.

**Messages.** Each request has a message thread between the office and the vessel, so questions like "port or starboard pump?" get answered inside the app. In the office it's under the request's detail panel; on the vessel it's the **💬 Messages** button on each card in *Track Status*. Unread messages show as badges on both sides, and the office also gets a toast, a 💬 marker on the Repair Requests tab, an *Unread* filter and an *Unread Vessel Messages* count. Messages can't be edited or deleted. Vessel messages typed offline are queued and sent on reconnect.

**Direct links.** Every request has its own link:
- Office: `…/index.html#REP-6173` opens Repair Requests with that request expanded and highlighted.
- Vessel: `…/vesselrepair.html?vessel=MV%20Endeavor#REP-6173` opens *Track Status* on that card with its messages open, after the PIN screen.

Use **Copy office link** or **Copy vessel link** in the request's detail panel to paste them into emails. Dashboard alerts and the 🛠 REP chip on Fleet View tasks also open the request directly.

**Initial troubleshooting.** The vessel request form has an optional *Initial Troubleshooting* section, so the office can see what was already tried before the request reaches them:
- equipment status now (Operational / Working with limitations / Out of service), plus any backup or workaround in use
- tick boxes for the usual checks for the selected department, and an "Other checks" field
- the alarm or error code shown, any spares on board (with part numbers), and free-text findings

The office sees this in the request details, on the printed service ticket and in the Excel report. Open requests that are *Out of service* or *Limited* are flagged on their row. To change the tick-box lists, edit `TROUBLESHOOT_CHECKS` in `repair-workflow.js`.

**Photos.** Vessels can attach up to 3 photos when submitting a request and up to 3 "after" photos when reporting completion. The office can add photos to any request (📷 Add photos in the detail panel). A request holds at most 9.
- **Shrunk before upload:** every photo is resized in the browser to a full-size copy of about 1280px (roughly 150–250 KB) and a thumbnail of about 240px (10–20 KB). An 8 MB phone photo becomes about 0.25 MB.
- **Stored separately:** photos go in the Realtime Database under `repair_photos/` and `repair_thumbs/`, not in the repair record, and load only when someone opens a request. Cloud Storage would need the paid Blaze plan, so this keeps everything on the free Spark plan (1 GB stored, 10 GB/month downloaded).
- **Capacity:** about 4,000 photos fit in 1 GB. **Repair Requests → Photo Storage** shows the space used and can remove the *full-size* copies from requests closed or cancelled more than 3/6/12/24 months ago. Thumbnails and the record stay, and the clean-up is logged in the audit trail.
- **Offline:** photos taken offline are queued on the device with the report. If the device runs out of storage space, the report is still saved, the photos are dropped, and the user is told to add them again once back online.

---

## 2. One-time Firebase setup

Do these steps in order. Steps 1–4 don't affect anyone who is using the app today.

### Step 1: Turn on email/password sign-in
Firebase Console → **Authentication** → **Sign-in method** → enable **Email/Password**.

### Step 2: Create the office accounts
Firebase Console → **Authentication** → **Users** → **Add user**. Create one account per office user, using their real email address so that password reset works.

Copy each user's **User UID** from the Users list. You need it in the next step.

Vessels need no accounts. They keep using the PIN screen, and the PINs are still set in `VESSEL_PINS` in `vesselrepair.html`.

### Step 3: Give each office account a role
Firebase Console → **Realtime Database** → **Data**. Add a `users` node; you can use ⋮ → *Import JSON* on a new `users` key. Replace the keys below with the real UIDs:

```json
{
  "users": {
    "UID_OF_JASON": { "role": "office", "name": "Jason P" },
    "UID_OF_SUPT":  { "role": "office", "name": "Capt. R. Singh (Supt.)" }
  }
}
```
- `name` is the name that appears in the audit trail.
- The app can't change roles. They are set here only, by an administrator.

### Step 4: Deploy the new site
```bash
firebase deploy --only hosting
```
Then ask the office to refresh. Office users will see the sign-in screen. Vessels will see no difference at sign-in.

**The first time an office user signs in, a one-time data upgrade runs automatically:**
- Requests that only ever existed in an office PC's local data are copied into `fleet_repairs/`.
- Records with the old `archived` status become `closed` or `cancelled`, with the archive flag set.
- The old `convertedAssignee` becomes a proper `assignee`. The due date and the task's vessel are picked up from the linked task.
- Existing `REP-####` tracking numbers are saved, so printed tickets still match.
- The duplicate copy of repairs is removed from the shared `vesseltrack/` data.

When it finishes, a toast reports how many records it imported and updated. It runs only once, and the marker is `vesseltrack/<room>/_migrations/repairs_v2`.

### Step 5: Deploy the security rules (do this last)
Deploy these only after all office PCs and vessels are on the new version, and after the upgrade in Step 4 has run:
```bash
firebase deploy --only database
```
Until you do, the database keeps whatever rules it has now. The config committed to the repository is public, so if your current rules are open, anyone can read and write your repair data. Don't leave this step for long.

What `database.rules.json` enforces (see `tests/database.rules.test.js`; all 33 checks pass):

| Who | Can |
|---|---|
| Office (signed in, `role: office`) | read and write Fleet View data, suppliers and all repairs; can't delete a repair record or change or delete any history entry |
| Vessel portal (PIN screen, not signed in) | list repairs for a vessel; create new *Pending* requests; report *Completed* on an open item, with the work report written in the same save. It can't approve, close, reopen, reassign, change priority, edit a work report afterwards, delete anything, or read office data and suppliers |
| Everyone | history entries are append-only and use the server time. Office entries must carry the signed-in user's UID. Vessel-portal entries are marked as coming from the vessel |

Because vessels don't sign in, the database can't tell vessels apart. As before, anyone with the portal link can view any vessel's request list and submit or report completion for any vessel. What they can't do is approve, close or reassign work, or erase or alter the audit trail.

---

## 3. Testing

```bash
npm install
npm test                 # state-machine unit tests (13) + security-rule checks (33)
pip install playwright openpyxl && playwright install chromium
npm run test:e2e         # 55 browser checks: office + vessel portal + suppliers, using an in-memory Firebase stand-in
```
`tests/database.rules.test.js` uses an offline rules evaluator (targaryen). Before changing production rules, also run your changes through the Firebase Emulator Suite or the Rules Playground in the console. The evaluator doesn't cover the query-based read rule that lets the portal list a vessel's requests with `orderByChild('vessel').equalTo(...)`.

---

## 4. Known limits and next steps
- **Vessel names are matched as text** between Fleet View and repair requests. If you rename a vessel in Fleet View, also rename it in `VESSEL_PINS` (vessel portal) and in existing requests.
- **Vessel entries aren't authenticated.** The audit trail records "MV Endeavor — 2/E Smith" exactly as it was typed on the PIN-protected portal. Office entries are tied to a signed-in account.
- **Offline use.** The vessel portal now queues both new requests *and* completion reports on the device, and sends them when the connection returns. The office app keeps a read-only cache of the last data it saw. The first sign-in on any device needs internet.
- **Contractors are free text.** The Supplier & Technician database isn't linked to assignments yet.
