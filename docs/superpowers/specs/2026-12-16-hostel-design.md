# Hostel (layout, allotment, hostel fee, night roll call): Design

Status: draft for the owner's approval, 16 Dec 2026.

## Why

One of the schools waiting to go live runs a hostel and keeps it in a paper register. We have not seen the register,
so we design what works for a typical Indian residential school and the school adapts to it. Every school's hostel is
shaped differently (buildings, floors, room sizes), so nothing can be a fixed template: the school draws its own.

Success: on day one the warden stops writing the register. Who sleeps in which bed, which beds are free, who was
missing at night, and what each boarder owes for the hostel are all in ZoCampus.

## Goals

1. The school's admin designs its hostel: buildings, floors, rooms, beds, in any shape, quickly (a floor of 12 rooms
   x 4 beds in one step, then edit single rooms).
2. The office allots a student to a bed, moves them, and vacates the bed, with the full history kept.
3. Allotting a boarder puts the hostel fee on their existing fee account, through the existing fee setup.
4. A new **warden** role: the warden uses the phone app to take the night roll call for the buildings they are in
   charge of, and to see who is in which bed there.
5. A boarder marked absent at roll call: their parents are told in the app (bell and push), like the class absent
   alert.
6. Hostel is a module the school switches on (Settings > Modules), off by default for real schools, like Admissions.

## Non-goals (first version)

- Leave and out-passes, gate passes, visitor log, mess or menu, complaints, room inventory and assets, hostel staff
  duty rosters, laundry. Candidates for later, once the school uses the first version.
- Parents choosing or requesting rooms; online room booking.
- Floor plans drawn to scale. The layout is a list of floors, rooms and beds shown as a grid, not a drawing.
- Pro-rated fees for joining or leaving mid-year (the office uses the existing fee adjustments).
- SMS or WhatsApp for roll-call absences (app bell and push only, so nothing is charged).

## Must not happen (anti-goals)

- A warden sees a student outside their own buildings, or anything beyond what roll call needs (no documents, office
  notes, fees, marks).
- One bed holds two current boarders, or one student holds two beds.
- A boarder's hostel fee is charged twice, or lost when they move rooms.
- A parent gets an "absent" alert for a child who is on approved leave or away with the warden's permission.
- History is overwritten: "who was in bed 3B in July" must always be answerable.
- Staging sends to a real phone outside OUTBOUND_ALLOWLIST.

## Constraints

- Same stack and patterns as the rest of the product: shared types in `shared/`, Postgres with Drizzle schema in
  `server/src/db/`, every route checked by `can()` (`shared/permissions.ts`), the school scope on every query, audit on
  every change, website screens in `src/`, app screens in `apps/mobile/app/`.
- Auth decisions stay as they are; the warden is added the way `sales_executive` was added for admissions field
  visits (`docs/superpowers/specs/2026-12-08-admissions-field-visits-design.md`).
- CLAUDE.md engineering standards: every new table has `school_id`, row-level security, a `school_id`-leading index and
  a cross-school leak test; writes are one transaction with an idempotency key; money in integer paise through the
  append-only fee ledger; IST and the April-March year with an injected clock; forward-only migrations.
- Hostel is a new module in the design system, so it needs its own colour and tint (`bg-hos`, `bg-hos-tint`), checked
  against the existing module colours.
- Parent and warden strings in the app go through translations (English, Hindi, Kannada, Telugu); the console stays
  English.
- Messages go through the one message gateway (push channel, UAT whitelist, message_log), as student leave decisions
  do (`server/src/attendance/leave-notify.ts`).
- Owner's standing rules: production deploys and app releases only with the owner's OK and in the deploy window;
  no pushes without OK; no secrets in the repo.
- Low memory on the dev machine: one test process at a time; mobile Jest per file.

## Approaches considered

How the warden gets into the app:

- **A. New `warden` role (chosen by the owner).** The admin gives someone the role and picks the buildings they are in
  charge of; the warden sees only boarders of those buildings. Most work (new role in sign-in and permissions, new app
  screens), cleanest fit with the strict access rules.
- B. A staff member with a "hostel" switch. Less code, but staff scope is their own record only; seeing a building of
  students needs an exception to the scope rule.
- C. The warden signs in as a teacher. Least code, but teacher scope is class sections, not buildings; it mixes the
  two and risks teachers seeing hostel data.

## How it works

### Module and people

- New permission module **`hos`** (Hostel), action name `hostel`. Added to `PERMISSION_MODULES` and to
  `DEFAULT_OFF_MODULES`: a real school has it only once its admin switches it on; the demo school (Aarambh) has it on
  with demo data.
- New school role **`warden`** (label "Warden"):
  - added to the school roles, `ROLE_PRIORITY` and `APP_ROLES`;
  - new scope **`own_hostel`**: the buildings the person is assigned to (a `hostel_wardens` table: building, person);
  - in the app it lands on a **Hostel** tab, plus **Me** (leave, payslips, claims) like other staff;
  - on the website it has no console menus (app only), like `sales_executive`;
  - the `warden` role is for people whose only job is the hostel. An app session carries one active role, so roles
    do not combine into one tab set.
- **A teacher (or other staff member) who is also a warden** (decided 16 Dec 2026, builder check): being listed in
  `hostel_wardens` for a building adds a **Hostel** tab to that person's app, scoped to those buildings, the way the
  "Admissions visits" switch (`admissionsField`) adds the Admissions tab. Their own role and scope are unchanged; the
  building scope is an extra, separate grant checked by the hostel actions only. Removing them from `hostel_wardens`
  removes the tab, audited.
- Permissions (new `can()` actions):
  - `hostel.layout.edit` (design buildings, floors, rooms, beds; assign wardens): admin.
  - `hostel.allot` (allot, move, vacate): admin and front office.
  - `hostel.view` (bed map, occupancy, history): admin, principal, front office, accountant; warden for own buildings.
  - `hostel.rollcall.take`: warden, own buildings, tonight only (see roll call).
  - `hostel.rollcall.correct` (change a closed roll call, with a reason, audited): admin.
  - `hostel.fees.edit` (hostel fee categories): admin and accountant, alongside the school's Finance permission.
- What a warden sees of a boarder: name, photo, class and section, building, room and bed, and the primary guardian's
  name and phone (for night emergencies). Nothing else of the student's file.

### Designing the hostel (website, admin)

- **Buildings** ("Boys Block A"): name, who lives there (boys, girls or any), wardens in charge, active or not.
- **Floors**: name ("Ground", "1st"), in order.
- **Rooms**: number ("101"), kind (bedroom, or non-residential: warden's room, store, sick room, common room), hostel
  fee category (below), optional facts (AC, attached bath, notes), status (in use, under repair).
- **Beds**: label ("A", "B", ... or "1", "2", ...), status (in use, out of order).
- **Quick floor setup**: "add N rooms with M beds each, numbered from X" (101..112), then edit single rooms: change the
  bed count, rename, mark as store. A room or bed with a current boarder cannot be removed or marked out of order
  until the boarder is moved; the screen says who is in it.
- Nothing is deleted once it has history: a removed room or bed is retired and stays in past allotments.
- Bed map (the main screen): per building and floor, each room with its beds as filled or empty boxes, and occupancy
  counts per floor, building and hostel.

```
Boys Block A > 1st floor          38 of 48 beds filled
101 [■■■□]  102 [■■■■]  103 [■□□□]  104 [■■■■]
105 [■■■■■□]  106 store  107 [■■□□] ...
```

### Allotment (website, admin and front office)

- Allot: pick a student (current year, enrolled), pick a free bed. Refused if the bed is taken, the student already has
  a bed, or the building is for the other gender.
- Move: to another free bed; one step closes the old allotment and opens the new one.
- Vacate: with a reason (left hostel, left school, other) and a date.
- A student who leaves the school (existing lifecycle: TC or withdrawal) has their bed vacated on that date
  automatically, audited.
- History: every allotment is a row with from and to dates; the bed, room and student pages show it.
- The student's profile shows their current bed; a "Boarders" filter on student lists.
- A database constraint enforces one current allotment per bed and per student.
- **Day-one upload of current boarders** (decided 16 Dec 2026): a spreadsheet of student (admission number), building,
  room and bed, with the usual preview of valid and error rows, then "Allot N boarders". The upload **charges
  nothing**: these families have mostly paid this year's hostel fee outside ZoCampus, and what they still owe goes in
  through the existing opening balances. Each uploaded allotment is marked "loaded, not charged" in its history.

### Hostel fee

- **Hostel fee categories** per academic year, modelled on route fees (`route_fees`, `student_routes`): a name and a
  yearly amount ("Non-AC 4-bed: Rs 60,000", "AC 2-bed: Rs 95,000"). Each room carries one category.
- **Charging at allotment** (decided 16 Dec 2026, builder check): today the fee system sets amounts only when a
  year's accounts are generated, and the existing adjustments only reduce what is owed. Hostel needs a new path:
  **a charge added to an existing fee account**, as an append-only ledger debit with its own due date.
  - When the office allots a student, ZoCampus adds a **"Hostel fee"** charge to the student's account for the year.
  - The amount is pre-filled from the room's category. The office may change it (for a late joiner, say) with a
    reason, audited. The office sets the due date (default: 15 days from the allotment).
  - The charge shows on the parent's fees, the counter, defaulters and reports like any other due item, and is paid
    through the existing counter and online payment.
  - Moving to a dearer room adds another "Hostel fee" charge for the difference (pre-filled, editable, with a reason).
    Moving to a cheaper room or leaving mid-year: any reduction goes through the existing concession or adjustment
    path, with the accountant shown a note on the account. Nothing is pro-rated automatically.
  - The charge is written in the allotment's own transaction with an idempotency key, so a retry never charges twice.
- Year rollover: current boarders carry into the new year in the same bed unless the office vacates them; when the new
  year's accounts are generated, each continuing boarder's room category goes on their account the way route fees do.
  The new year's categories are set in fee setup as with other fees.

### Night roll call (phone app, warden)

- The Hostel tab shows the warden's buildings, tonight's roll call per floor, and a bed lookup.
- Roll call is one register per building per night. The warden goes floor by floor; each boarder starts unmarked;
  tap to mark present or absent, or "mark the rest present" per floor.
- A boarder on approved student leave (the existing leave in Attendance) for that date shows as **on leave** and is
  not markable absent. Leave covers the nights of every date from its first to its last day.
- **Away with permission** (decided 16 Dec 2026): a third mark the warden sets for a boarder who is away with the
  warden's say-so but has no formal leave (a weekend at home, a family outing), with a short note. It sends no alert.
  Formal out-passes with parent approval stay a later feature.
- Submitting closes the register. Until 6 am the next morning the warden can reopen and change it; after that only the
  admin corrects it, with a reason, audited.
- Boarders marked absent: each parent account behind the child's guardians gets a bell item and a push in their
  language, as with class absent alerts. The notice carries the child's first name and the date, nothing else.
- Works on a poor connection: marks are kept on the phone and sent when the network is back; the screen shows
  "not sent yet" until then.
- Website (admin, principal): tonight's roll call status per building (taken / not taken by a set time), absentees,
  and past nights.

### Parent app

- The child's page shows "Hostel: Boys Block A, room 104, bed B" for a boarder.
- Roll-call absences arrive as bell items and pushes (above).

## Data (sketch for the builder)

New tables, all with `school_id`: `hostel_buildings`, `hostel_floors`, `hostel_rooms`, `hostel_beds`,
`hostel_wardens`, `hostel_allotments` (student, bed, from, to, reason), `hostel_fee_categories` (per year, like
`route_fees`), `hostel_rollcalls` (building, night, status, taken by, closed at), `hostel_rollcall_marks`
(rollcall, student, present/absent/on_leave/away_permitted, note). The hostel fee charge needs a new ledger entry kind
on existing accounts (see Hostel fee). Partial unique indexes for one current allotment per bed and per
student.

## Building order

1. Module, role, scope, permissions; layout design and bed map on the website; demo hostel in Aarambh.
2. Allotment, history, student profile, lifecycle hook, day-one upload of current boarders; hostel fee categories and the new "charge on an existing account" path.
3. Warden app: Hostel tab, roll call with offline marks, parent absence alerts, website roll-call views.

Each step ships on its own behind the module switch.

## Testing

- Shared and server unit tests: layout rules (quick floor setup, no removing an occupied bed), allotment rules
  (taken bed, second bed, gender), fee once per year, roll-call window and leave interplay, notices.
- Permission tests: a warden cannot read another building's boarders or any non-hostel student data; front office
  cannot edit layout; the module off hides and refuses everything.
- App: per-file Jest for the roll-call screen and offline queue.
- Chrome walk-through on staging with the demo hostel; phone check of the roll call on a real device.

## Left to the builder

- Screen layouts, wording, and the exact place of Hostel in the website menu.
- Bed label style default (letters) and room numbering default.
- How "roll call not taken by a set time" is set (a school setting with a sensible default such as 10 pm).
