# Repair Workflow v2: setup and rollout

This release changes three things:

1. **Repair state machine.** Approved requests are no longer locked. Status changes can now go back, sideways and forward. A reason is required when an item is reverted, put on hold, cancelled or reopened.
2. **Permanent audit trail.** Every status change, reassignment, edit and progress note is written to `fleet_repairs/{id}/history`. Each entry records the signed-in user's name and ID and a server timestamp. The database rules make this history append-only, so entries can be added but never changed or deleted.
3. **Firebase Authentication.** Office staff sign in with their own email and password. Each vessel signs in with its own vessel account. The vessel PINs that were written into `vesselrepair.html` have been removed.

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

**Two-step close-out.** Crew (or the office) mark the work *Completed* and attach a work report. The office then verifies it with *Verify & Close*, which fills in the service ticket and sets the status to *Closed*.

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

---

## 2. One-time Firebase setup

Do these steps in order. Steps 1–4 don't affect anyone who is using the app today.

### Step 1: Turn on email/password sign-in
Firebase Console → **Authentication** → **Sign-in method** → enable **Email/Password**.

### Step 2: Create the accounts
Firebase Console → **Authentication** → **Users** → **Add user**:

- **One account per office user**, using their real email address so that password reset works.
- **One account per vessel.** The email must match the vessel's entry in `VESSEL_ACCOUNTS` near the top of the script in `vesselrepair.html`:
  ```js
  const VESSEL_ACCOUNTS = {
    'MV Endeavor':  'mv-endeavor@vessels.vesseltrack.app',
    ...
  };
  ```
  Edit that list so it matches your real vessel names, exactly as they appear in Fleet View. The email addresses don't need real mailboxes. Give each vessel a strong password and share it with that vessel only.

Copy each user's **User UID** from the Users list. You need it in the next step.

### Step 3: Give each account a role
Firebase Console → **Realtime Database** → **Data**. Add a `users` node; you can use ⋮ → *Import JSON* on a new `users` key. Replace the keys below with the real UIDs:

```json
{
  "users": {
    "UID_OF_JASON":   { "role": "office", "name": "Jason P" },
    "UID_OF_SUPT":    { "role": "office", "name": "Capt. R. Singh (Supt.)" },
    "UID_OF_ENDEAVOR":{ "role": "vessel", "vessel": "MV Endeavor" },
    "UID_OF_MARINER": { "role": "vessel", "vessel": "MV Mariner" }
  }
}
```
- `name` is the name that appears in the audit trail.
- `vessel` must match the vessel name exactly.
- The app can't change roles. They are set here only, by an administrator.

### Step 4: Deploy the new site
```bash
firebase deploy --only hosting
```
Then ask everyone to refresh. Office users will see the sign-in screen, and vessels will see "Vessel password" in place of "Access PIN".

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
| Not signed in | nothing |
| Office (`role: office`) | read and write Fleet View data, suppliers and all repairs; can't delete a repair record or change or delete any history entry |
| Vessel (`role: vessel`) | read only its own vessel's repairs; create new *Pending* requests for its own vessel; report *Completed* on its own open items. It can't approve, close, reopen, reassign, reprioritise, or touch other vessels' requests or office data |
| Everyone | history entries must carry the writer's own UID and the server time, and can't be edited or deleted |

---

## 3. Testing

```bash
npm install
npm test                 # state-machine unit tests (13) + security-rule checks (33)
pip install playwright openpyxl && playwright install chromium
npm run test:e2e         # 55 browser checks: office + vessel portal + suppliers, using an in-memory Firebase stand-in
```
`tests/database.rules.test.js` uses an offline rules evaluator (targaryen). Before changing production rules, also run your changes through the Firebase Emulator Suite or the Rules Playground in the console. The evaluator doesn't cover the query-based read rule that limits vessels to `orderByChild('vessel').equalTo(<own vessel>)`.

---

## 4. Known limits and next steps
- **Vessel names are matched as text** between Fleet View and repair requests. If you rename a vessel in Fleet View, also rename it in `VESSEL_ACCOUNTS`, in `users/{uid}/vessel`, and in existing requests.
- **The vessel account is shared by the crew.** The audit trail records "MV Endeavor — 2/E Smith", where the officer's name is typed in, not authenticated. Individual crew logins would need one account per person.
- **Offline use.** The vessel portal now queues both new requests *and* completion reports on the device, and sends them when the connection returns. The office app keeps a read-only cache of the last data it saw. The first sign-in on any device needs internet.
- **Contractors are free text.** The Supplier & Technician database isn't linked to assignments yet.
