# Parallel tracks (Prompts 11–29)

Prompts 11–29 are built by three track agents working at the same time, each in its own git worktree and branch. The main session (the manager) hands out one prompt at a time, merges each finished prompt into `main`, and owns `CLAUDE.md`. Prompts 30–35 run afterwards on `main`, one at a time.

| Track | Prompts | Branch | Worktree | Dev port | Code goes in |
|---|---|---|---|---|---|
| `staff` (Teacher + Principal, then console Academics and Communication) | 11–16, 22–23 | `lane/staff` | `C:\ganesh\code\zocampus-staff` | 5201 | `src/pages/staff/…`, `src/pages/admin/{academics,communication}/…` |
| `console` (Console V1) | 17–21 | `lane/console` | `C:\ganesh\code\zocampus-console` | 5202 | `src/pages/admin/{dashboard,students,staff,attendance,timetable}/…` |
| `ops` (Console V1.5–V2) | 24–29 | `lane/ops` | `C:\ganesh\code\zocampus-ops` | 5203 | `src/pages/admin/{fees,admissions,hr,transport,reports,settings}/…` |

## Cross-track contracts

- Deep links between screens are listed in CLAUDE.md ("Deep links between screens"). Support the ones that point at your screens.
- Prompt 14 (Principal Today) reuses `getAttentionAlerts()` from the admin dashboard, so both screens show the same alerts.
- The setup wizard (Prompt 29) calls `setSetupStepsDone(7)` when it finishes.
- Whole-school numbers come from `src/mock/data/console.ts` and `schoolStats`. Don't create a second whole-school fixture.
- Payroll (Prompt 26) builds on the existing `payslips` fixture and the Me screen's payslip selectors (`getPayslipsFor`, `getPayslip`). Priya's net stays ₹75,600 (gross ₹79,600 − ₹4,000). Move the derived July payslip into the fixture there, rather than keeping a second source.
- Roles and permissions (Prompt 29) should absorb `ROLE_PERMISSIONS` from `src/mock/data/staffMe.ts` (teachers can't see fees), so there's one permission table.
- Staff leave: teacher requests (`addLeaveRequest`) feed the principal's approvals (`getPendingApprovals`) and HR (Prompt 26). Balances come from each staff record.

## Manual checks (automation can't drive these)

- Admissions: drag a card to Admitted on `/admin/admissions`.
- Attendance: mark a register with the keyboard only (↑ ↓, P A L H V, Enter) on `/staff/attendance/mark/sec-10a?period=6`.
- Print: open one document in Chrome's print preview (Ctrl+P), e.g. a receipt from the parent Fees page.
- Language: have a native speaker review the Hindi and Kannada.

## Follow-ups for Prompt 33 (demo readiness and QA) — all done in Prompt 33

- Circulars sent from Communication → Compose don't record a `templateId`, so parents get no "Translate" link on them. Record the template (or offer a translation) when a circular starts from a template.
- Mock-generated English still shows in translated portals: the principal's bell titles and Ask AI answers and suggestions. Translate them, or label them clearly as data.
- The Hindi and Kannada strings were machine-written. Flag them for a native speaker's review in the demo notes.
- Click every Print / Download button from its own screen (receipt, payslip, timetable, certificate, register, report card, print run) and confirm each opens its print route with the right record. Prompt 32 loaded the routes directly for most of them.
- Open one print view in Chrome's real print preview by hand. Automation can't open that dialog, so Prompt 32 checked the print CSS structurally.

## Follow-ups for Prompt 30 (consistency pass, on `main`)

**Status: all done in Prompt 30** (merged as `b466849`). The holiday source, the principal's publish and the report-card wording were checked in code only. The list is kept below for the record.

- Whole-school fee figures (dashboard tiles, Fees reports' tiles and collections line) should include in-session collections through one shared selector. Today they read the static `schoolStats` / `feeCollections`.
- Replace the validated raw-hex series colours in `src/pages/admin/fees/chartColours.ts` with categorical chart tokens in `src/index.css`.
- Re-check the accountant's view of `/admin` (menu-limited links; the Prompt 17 check was partial).
- The dashboard / Principal Today alert "18 students below 75%" opens an empty list, because no sample student is below 75%. Make the three 10-A `ABSENT_STREAK_IDS` students chronic absentees (below 75%) in the attendance fixture, and label list counts "in sample sections" vs whole-school figures. The console (`/admin/students?filter=below75`, empty today) and the principal's People → Below 75% (shows the "18 lowest" with a note today) must then share one selector. Re-check Parent Home, the teacher registers and class averages afterwards.
- HR's lists iterate the `staff` fixture, so people added with Add staff don't appear there. Switch them to `getAllStaff()`.
- Manual staff attendance entries from the Staff console (`getStaffAttendanceDays`) should reach the teacher's own "My attendance" history, which reads the fixture directly.
- When the shared below-75% selector exists, switch Ask AI's `belowAnswer` in `src/mock/copilot.ts` to it too.
- The teacher's `MarkAttendance` (Prompt 10) starts period registers all-present, so submitting it unchanged hides morning absences from parents, because parents see the latest register of the day. Carry morning absences and leave over as the console's `RegisterPanel` does, e.g. start them as A or LV with a "Absent in morning register" note.
- The dashboard alert "not marked by 10:30" still lists a section after it's marked at 1:10 PM. Drop marked sections, or say "marked late at 1:10 PM".
- Compliance's unmarked-register Fix link points to the `attendance-register?status=unmarked` report. Point it to `/admin/attendance?filter=unmarked`, which exists now.
- Reports' below-threshold attendance report defaults to under 85% because no sample student is under 75%. Switch it to the shared below-75% selector with the other screens.
- Principal Today's "publish marks" approval still calls `setExamStatus` directly, so no publish date is recorded. Route it through `publishExam`.
- Report-card remarks come from the latest monthly report, so Rahul's reads "…this month". Use term wording on report cards.
- The "HM can see salaries" permission flag is stored but no screen reads it. Apply it to the principal's People/Money and the staff profile's Payroll tab, or remove it.
- Wire `logAudit` into the key console writes (fee collection, admit, publish exam, payroll lock, attendance edits), so Settings → Audit log reflects the whole console, not just Settings.
- Three readers still use the fixed `timetableSlots` fixture, so they miss timetable edits: `getTeacherClassSubjects`, the slot lookup in the teacher's `MarkAttendance` header, and `registerLabel` in `AttendanceHistory`. Switch them to the store-backed selectors.
- The timings in Timetable → Settings only shape the builder's grid; every other screen uses the fixed bell schedule. Either make the bell schedule read the settings or mark the timings as builder-only.
- Teacher Today lists a substitution period without labelling it. Add a "Sub for Ravi Kumar" tag.
- The principal's Send circular still uses `addAnnouncement`, which creates the circular as read with 0 delivered. Switch it to `sendCircular`.
- The parent Inbox calendar only offers PTM booking for the Sat 12 Sep PTM, and once a family has booked it shows their slot time on every PTM entry. Book per PTM event, and show the time only on the booked one.
- Make one holiday source: the attendance screens and `getHoliday` should read HR's editable holiday list (`getHolidays` / `findHoliday`) instead of the static list.
- The grade-pill colour rule is duplicated in the parent Marks tab and `src/pages/staff/marks/grading.ts`. Move it into one shared helper, e.g. next to `cbseGrade` in `src/lib/grades.ts`.

## Rules for track agents

**Start of the track.** Work only inside your worktree. Read `CLAUDE.md` in full, then the `## Prompt 0` section of `School-OS-UI-Build-Prompts.md` (the product context). CLAUDE.md wins if they disagree.

**One prompt at a time.** When the manager says "Prompt N", read only the `## Prompt N — …` section of `School-OS-UI-Build-Prompts.md` and build exactly that. Do not read ahead or build parts of later prompts.

**Before each prompt:** `git merge main --no-edit` so you have the other tracks' merged work. If there is a conflict in a region block, keep both sides.

**Shared files: add only inside your own `#region track-<name> …` blocks** in:
- `src/store/data.ts` (imports, collections, action types, initial values, actions)
- `src/mock/index.ts` (imports/re-exports, selectors)
- `src/mock/types.ts` (new types)
- `src/App.tsx` (imports, `SCREENS`, `EXTRA_ROUTES`)
- `src/components/app/index.ts` (new shared components)

Small edits to existing lines (an optional field on an existing type, an extra export) are fine when the prompt needs them. Keep them minimal and list them in your report.

**Time:** never read the real clock (`new Date()`) in store actions or screens. Use `TODAY`, `TODAY_ISO` and `NOW_TIME`.

**Unused code after merges:** two tracks can each remove the last-but-one use of something, which breaks the build only once both are merged. After `git merge main`, always run `npm run build` before starting work. The same goes for imports: before importing a name in your region, check that no other region in that file already imports it, or the merged file fails with "Duplicate identifier".

**New fixture data** goes in new files under `src/mock/data/` (fixed seeds, consistent with the existing fixtures and the facts in CLAUDE.md). Never inline data in a screen.

**Other screens.** Don't change screens outside your prompt unless a done-when item requires it; say so in the report. Before building a new shared component, check `src/components/app` and `/styleguide`. Prefer a local component in your page folder unless it's clearly generic. New shared components need a styleguide demo.

**Don't edit `CLAUDE.md`.** Put the notes it needs in your report; the manager writes them.

**Verify.**
1. `npm run build` must pass.
2. Memory on this machine is tight. Start the dev server only to verify: `npm run dev -- --port <your port> --strictPort` in the background, and stop it when you're done.
3. Chrome is shared with the other agents. Open your own tab (`tabs_create_mcp`), never touch other tabs, and close yours when done. Prefer `javascript_tool` page reads and real clicks; screenshots of background tabs can time out. Background tabs also throttle timers, so a long script with `setTimeout` waits can time out. Keep scripts short, or wait on message-channel ticks instead of timers. The data store resets on a full reload, so run multi-step flows with in-app navigation. Switch roles on `/switch`.
4. Check every **Done when** item from the prompt, and report each one honestly as pass or fail.

**Commit** on your branch as `Prompt N: <short summary>`, ending with the attribution lines the manager gives you. Don't push, and don't merge into `main`.

**Report** (your final message, 25 lines at most):
- **Built:** the screens and pieces.
- **Assumptions**
- **Done when:** each item, pass or fail.
- **Shared-file changes:** anything outside your regions or your page folder.
- **CLAUDE.md notes:** directory rows, new selectors, actions and fixture facts, and a log entry in the existing style.
- **For the manager:** anything to check or decide.

Then stop and wait for the next prompt.
