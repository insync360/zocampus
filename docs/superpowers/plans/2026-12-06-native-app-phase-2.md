# Native app, Phase 2 (Staff app): Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the native staff app for teachers, the principal and non-teaching staff on the Phase 0/1 foundation.
Taking attendance and checking in must work offline (an outbox), and staff notifications open the right screen.

**Architecture:**
- `apps/mobile/app/(staff)/` becomes role-aware tabs, following the web menus in `src/components/shell/nav.ts`:
  - teacher: Today, Attendance, Class, Marks, Students, Me
  - principal: Today, Academics, People, Money, Me
  - non-teaching staff: Today, Me
- Data comes through TanStack Query hooks in `apps/mobile/src/data/staff/*.ts`, over the shared endpoint factories.
  The four that are still web-only (attendance registers, HR, payroll, dashboards) move into `shared/api/endpoints`
  first.
- The web's offline submission queue (`src/data/attendance/queue.ts`) moves its pure core into `shared/`, with a
  storage adapter. The app uses AsyncStorage for it.

**Tech Stack:** As in Phase 1. New: `expo-document-picker` and `expo-image-picker`, both at the Expo SDK 58 version,
pinned, for homework attachments and claim receipts.

**Spec:** `docs/superpowers/specs/2026-12-05-native-app-design.md`, the sections "Screens (Teacher, Non-teaching
staff, Principal)" and "Offline and weak networks". Phase 1's plan is
`docs/superpowers/plans/2026-12-05-native-app-phase-1.md`; follow its patterns:
- `src/data/client.ts` instances
- `Loadable`
- `UpdatedAt`
- one Idempotency-Key per sheet opening, renewed when the input changes after a failure
- `routeForLink`
- `useT` namespaces

## Global Constraints

- **Same content and rules as the web.** Use the namespaces `teacher`, `marks`, `students`, `me`, `principal`,
  `common` and `shell`. New keys go in en, hi and kn together under `native.staff.*`. The locale-parity test must stay
  green.
- **Rules come from `shared/`.** Use the existing ones: `attendance.ts` (`MARK_STATUSES`, `startingStatus`,
  `prefillRegister`, `registerCounts`, `correctionChanges`), `attendance-office.ts` (`checkInStatus`), `hr.ts`,
  `learning.ts`, `exams.ts`, `threads.ts`, `circulars.ts` and `payroll.ts`. Move any web-only rule an app screen needs
  into `shared/` together with its test (for example `formatPay` and `computeStats`); the web then imports it from
  there.
- **Permissions:** a screen or action shows only if the server's `can()` allows it for the session's role. The app
  reads `/v1/me` `permissions`. Hiding something in the app is never the security.
- **Offline outbox:** register submissions, register corrections, check-in and check-out are queued while offline.
  They are resent with the **same Idempotency-Key** until accepted or permanently refused. A 409 `already_submitted`
  counts as done. Each item is filtered by userId and school, and expires after 7 days. The queue flushes on app open,
  on reconnect (AppState active plus a successful request) and every 30 s while items wait. Every other write needs
  the network and says so.
- **Money:** payslips show integer paise through the shared formatting. They are read-only.
- **Uploads:** each attachment is checked against the shared limits before the upload ticket is requested: homework
  uses `HOMEWORK_ATTACHMENT_TYPES` and `MAX_HOMEWORK_ATTACHMENT_BYTES`; claims use `claimReceiptProblem` (pdf, jpeg,
  png; 10 MB).
- **Rulings (main session, 6 Dec 2026):**
  - **S-R1:** Ask AI is left out. On the web it answers from mock data, and Ask AI over real data is deferred to v1.1.
  - **S-R2:** student remarks are left out. On the web they are mock-only, and the server's notes API is the office's,
    which is a different thing.
  - **S-R3:** principal Money shows only what the API gives (summary, defaulters, collection, outstanding and cheque
    reports, reminders). Expenses stay hidden, as the owner asked.
  - **S-R4:** the "upcoming events" lists use `GET /v1/calendar`, not mock selectors.

## Review Focus

1. **Submitting a register offline, then reconnecting.** Expected: it is queued, it says "Saved, will send when
   online", it sends exactly once, and the register then shows as marked.
   - Task S2 test `queued register sends once on reconnect with the same key`.
2. **A queued item from another person or school.** Someone signs out and someone else signs in on the same phone.
   Expected: the old user's queued items are never sent under the new session; they stay held for their owner.
   - Task S2 test `queue filters by user and school`.
3. **Two teachers mark the same period.** Expected: the second gets the server's 409 `already_submitted`, which is
   shown as "already marked by …", not an error loop.
   - Task T1 test `already submitted shows marked by`.
4. **Marks typed as text or out of range** (for example "AB", "ab", 101 out of 100, or a negative number). Expected:
   `parseMarkCell` and `markProblem` behave exactly as on the web, and submit is blocked with the bad rows marked.
   - Task T3 test `marks validation matches web rules`.
5. **The principal decides a leave that someone else just decided.** Expected: the server's conflict is shown
   plainly and the queue refreshes.
   - Task P1 test `stale decision refreshes queue`.

---

## Lanes and order

| Wave | Lanes, in parallel | Depends on |
|---|---|---|
| 1 | **S** (shell): S1 → S2 → S3 | Phase 1 merged |
| 2 | **T1** Today, check-in and attendance · **T2** Class and homework · **T3** Marks · **T4** Students and messages · **T5** Me (leave, payslips, claims, timetable) · **P1** Principal Today and approvals · **P2** Principal People, Money and Academics | S merged |
| 3 | **R** staging APK and the owner's phone test | all merged |

- Worktrees: `../zocampus-wt/native-p2-<lane>` on branch `be/app/native-p2-<lane>`.
- Each lane owns `apps/mobile/app/(staff)/<area>/` and `apps/mobile/src/data/staff/<area>.ts`.
- Locale keys go only under that lane's own prefix.
- The tab layout belongs to S.

---

## Lane S: Staff shell

### Task S1: The remaining endpoint factories move into `shared/api/endpoints`

**Files:**
- Move to `shared/api/endpoints/`:
  - `src/data/attendance/api.ts` → `attendance.ts`
  - `src/data/hr/api.ts` → `hr.ts`
  - `src/data/payroll/api.ts` → `payroll.ts`
  - `src/data/dashboards/api.ts` → `dashboards.ts`
- The old paths re-export from the new ones.
- Move `putHomeworkFile` and `putClaimReceipt` into one helper, `shared/api/upload.ts`:
  `putUpload(fetch: FetchLike, ticket: { url: string; headers: Record<string,string> }, body: unknown): Promise<void>`.
  It must not depend on Blob; the platform passes its own body.
- Test: extend `shared/__tests__/endpoints.test.ts`.

**Interfaces:**
- Produces: `createAttendanceApi`, `createHrApi`, `createPayrollApi` and `createDashboardsApi`, all
  `(client: EndpointClient)`, with the same method names as today.

- [ ] **Step 1: Write failing tests.** Add path and method assertions for each moved factory, at least:
  - `attendance.open(...)` → `GET /v1/attendance/registers/open`
  - `attendance.submit` → `POST /v1/attendance/registers`
  - `attendance.correct` → `POST /v1/attendance/registers/:id/corrections`
  - `hr.applyLeave` → `POST /v1/hr/leave/requests`
  - `hr.decideLeave` → `.../decision`
  - `hr.submitClaim` → `POST /v1/hr/claims`
  - `payroll.myPayslips` → `GET /v1/payroll/payslips/me`
  - `dashboards.school` → `GET /v1/dashboard/school`

  Use the real method names.
- [ ] **Step 2: Run** `npx vitest run shared/__tests__/endpoints.test.ts`. Expected: FAIL.
- [ ] **Step 3: Move them.** The purity test must stay green.
- [ ] **Step 4: Verify.** Command: `npm run typecheck && npm test && npm run build`. Expected: PASS, with web behaviour
  unchanged.
- [ ] **Step 5: Commit:** `git commit -m "Attendance, HR, payroll and dashboard endpoints move into shared"`.

### Task S2: Offline outbox

**Files:**
- Create: `shared/outbox.ts`, with its test in `shared/__tests__/outbox.test.ts`. This is the pure core, ported from
  `src/data/attendance/queue.ts`.
- Create: `apps/mobile/src/data/staff/outbox.ts`, with its test in `apps/mobile/__tests__/outbox.test.ts`.
- Modify: `src/data/attendance/queue.ts` to use the shared core. The web keeps IndexedDB.

**Interfaces:**
- Produces, in `shared/outbox.ts`:
  - `interface OutboxStore { load(): Promise<OutboxItem[]>; save(items: OutboxItem[]): Promise<void> }`
  - `type OutboxItem = { id: string; kind: 'register' | 'correction' | 'checkIn' | 'checkOut'; userId: string; schoolId: string; idempotencyKey: string; body: unknown; target: string; createdAt: number; attempts: number }`
  - `createOutbox({ store, send, now }): { enqueue(item), flush(identity: {userId, schoolId}): Promise<{ sent: string[]; failed: string[]; kept: string[] }>, pending(identity) }`
  - Behaviour: it resends with the item's `idempotencyKey`. It drops an item after 7 days, or on a permanent 4xx other
  than 408 and 429. A 409 `already_submitted` counts as sent.
- Produces, in the app:
  - `useOutbox(): { pending: OutboxItem[]; enqueue; flushNow() }` on AsyncStorage key `zocampus.outbox`.
  - It flushes on start, on AppState active, every 30 s while there are pending items, and after any successful API
    response.
  - `<OutboxBanner />` shows "N waiting to send".

- [ ] **Step 1: Write failing tests:**
  - `queued register sends once on reconnect with the same key`
  - `queue filters by user and school`
  - `409 already_submitted counts as sent`
  - `permanent 4xx drops with a reported failure`
  - `items expire after 7 days`
  - `web queue still behaves the same` (run the existing web queue tests unchanged)
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.** Command: `npm test` (shared and src) and `npm run mobile:test`. Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -m "Offline outbox shared by web and app"`.

### Task S3: Staff tabs per role and staff notification links

**Files:**
- `apps/mobile/app/(staff)/_layout.tsx`: role-aware Tabs.
- Placeholder tab routes for every lane:
  - `index`, `attendance/index`, `class/index`, `marks/index`, `students/index`, `me/index`
  - `academics/index`, `people/index`, `money/index`
- `apps/mobile/src/data/staff/me.ts`: `useStaffMe()`, built from `/v1/me`, returning user, staff id, role and
  permissions.
- `apps/mobile/src/links.ts`: extend it with `/staff/*`.
- Tests: `apps/mobile/__tests__/staff-tabs.test.tsx`, plus additions to `apps/mobile/__tests__/links.test.ts`.

**Interfaces:**
- `staffTabsFor(role: 'teacher'|'principal'|'staff', permissions): TabName[]`. It follows the web's `NAV` and the
  module and menu rules (`shared/menus.ts` `hasMenu`). The principal also gets **Me**, because the spec lists leave
  and payslips for all staff.
- `routeForLink` additions:
  - `/staff?circular=<id>` → Today with `{circular:id}`
  - `/staff?messages=open` → Students → messages
  - `/staff/me?tab=leave|claims|payslips` → Me `{tab}`
  - `/staff/class?section=&subject=&tab=syllabus` → Class `{section, subject, tab}`
  - `/staff` → Today
  - Anything else → Today
  - Parent links go to `(parent)` only for parent sessions, and staff links to `(staff)` only for staff sessions.

- [ ] **Step 1: Write failing tests:**
  - `teacher gets six tabs`
  - `principal gets Today Academics People Money Me`
  - `staff gets Today and Me`
  - `module switched off hides its tab`
  - `staff links map to staff routes`
  - `a staff link in a parent session opens parent home`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify** with `npm run mobile:test` and `npm run mobile:typecheck`. Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -m "Staff tabs by role and staff notification links"`.

---

## Lane T1: Today, check-in and taking attendance

**Files:** `app/(staff)/index.tsx`, `app/(staff)/attendance/index.tsx`, `app/(staff)/attendance/mark.tsx`, `src/data/staff/attendance.ts`, `src/components/staff/CheckInCard.tsx`, `src/components/staff/RegisterList.tsx`; tests `__tests__/staff-today.test.tsx`, `__tests__/mark-attendance.test.tsx`

**Content (as the web: TeacherToday, CheckInCard, TakeAttendance, MarkAttendance, AttendanceHistory, NonTeachingToday):**
- **Today:**
  - Check in and check out through the outbox. The status comes from `checkInStatus`, and the check-out confirm
    dialog follows the web.
  - Today's periods from `/timetable/me`, with the take-attendance card (`todayRegisters`, ported from the web's
    `due.ts` to `shared/`).
  - Waiting parent messages (the count links to T4), pending leave status, and upcoming events (S-R4).
  - A non-teaching person gets check-in, their leave summary and the month summary only.
- **Mark:**
  - Opens with `GET /attendance/registers/open`, prefilled with `prefillRegister` (morning absentees, approved leave
    as LV).
  - A tap cycles P → A → L; press and hold gives HD and LV, as on the web phone layout.
  - "Mark all present".
  - Submit confirms with the absentee list, then submits through the outbox.
  - A register already submitted is read-only, with "Edit" (today only, with a reason) leading to a correction
    through the outbox.
- **History:** registers from the last 30 days, plus my attendance month.

- [ ] **Step 1: Write failing tests:**
  - `check in offline queues and shows checked in pending`
  - `prefill carries leave as LV`
  - `tap cycles P A L, long press HD LV`
  - `submit offline queues register`
  - `already submitted shows marked by`
  - `correction requires reason`
  - `non-teaching today has no periods`
- [ ] **Steps 2–5:** run, implement, run, then commit with `git commit -m "Staff Today, check-in and attendance"`.

## Lane T2: Class and homework

**Files:** `app/(staff)/class/index.tsx`, `src/data/staff/class.ts`, `src/components/staff/HomeworkComposer.tsx`; test `__tests__/staff-class.test.tsx`

**Content:**
- A class and subject picker built from `/timetable/me`.
- **Syllabus:** chapters, progress with `syllabusProgress` and `isBehind`, and update progress
  (`POST /syllabus/plans/:planId/chapters/:chapterId/progress`), in steps of 5.
- **Homework:** the list and Post homework.
  - The attachment is a file or a camera photo via `expo-document-picker` or `expo-image-picker`.
  - It is checked against `HOMEWORK_ATTACHMENT_TYPES` and `MAX_HOMEWORK_ATTACHMENT_BYTES`.
  - The upload goes ticket, then `putUpload`, then `POST /homework`.
- "Seen by N of M parents".

- [ ] **Step 1: Write failing tests:**
  - `progress saves in steps of 5`
  - `post homework uploads then creates`
  - `oversize attachment refused before upload`
  - `deep link section subject tab opens syllabus`
- [ ] **Steps 2–5:** run, implement, run, then commit with `git commit -m "Staff class and homework"`.

## Lane T3: Marks entry

**Files:** `app/(staff)/marks/index.tsx`, `src/data/staff/marks.ts`; test `__tests__/staff-marks.test.tsx`

**Content:**
- Exam and paper picker; one row per student with marks or Absent.
- `parseMarkCell` and `markProblem` validate each row; "AB" means absent.
- Saving is an explicit "Save draft" (`PUT /exam-papers/:id/marks`).
- Submit asks for confirmation with stats (`computeStats` moved to shared), then `POST /exam-papers/:id/submit`.
- A locked paper (`paperStage` / `paperOpenForEntry`) is read-only, with the web's labels.
- There is no Excel import on the phone.

- [ ] **Step 1: Write failing tests:**
  - `marks validation matches web rules`
  - `AB marks absent`
  - `submit blocked while rows invalid`
  - `locked paper is read only with label`
  - `double tap sends one save`
- [ ] **Steps 2–5:** run, implement, run, then commit with `git commit -m "Staff marks entry"`.

## Lane T4: Students and parent messages

**Files:** `app/(staff)/students/index.tsx`, `app/(staff)/students/[id].tsx`, `src/data/staff/students.ts`; test `__tests__/staff-students.test.tsx`

**Content:**
- The teacher's students with attendance pills; the profile shows guardians (tap to call or WhatsApp), month
  attendance, latest marks and homework done. Fee details appear only if `fee_dues` allows (`useServerFieldRule`
  equivalent from `/me` permissions).
- Student leave requests: approve or decline (`POST /attendance/leave/:id/decision`).
- **Messages:** parent threads (`/threads`), reply, mark read, `MAX_MESSAGE_LENGTH` and messaging hours. Reuse
  Phase 1's `Chat` component.
- No remarks (S-R2).

- [ ] **Step 1: Write failing tests:**
  - `approve leave updates request`
  - `fee section hidden without field rule`
  - `reply to parent thread`
  - `messages link opens thread list`
- [ ] **Steps 2–5:** run, implement, run, then commit with `git commit -m "Staff students and parent messages"`.

## Lane T5: Me (all staff)

**Files:** `app/(staff)/me/index.tsx`, `src/data/staff/me-hr.ts`; test `__tests__/staff-me.test.tsx`

**Content:**
- **Profile.**
- **Leave:** balances, apply (`leaveRequestProblem`, half day via `requestableHalfDays`), and cancel
  (`cancelLeaveProblem`).
- **Payslips:** the list and detail (`formatPay` moved to shared). They are read-only, with no print.
- **Claims:** submit with a receipt photo or PDF (`claimReceiptProblem`), the list, and the receipt link.
- **Timetable:** this week; it is not shown to non-teaching staff.
- Deep link `tab=leave|claims|payslips`.

- [ ] **Step 1: Write failing tests:**
  - `apply leave validates with leaveRequestProblem`
  - `cancel allowed only per cancelLeaveProblem`
  - `payslip totals match computePayslip`
  - `claim receipt type and size checked before upload`
  - `non-teaching has no timetable tab`
- [ ] **Steps 2–5:** run, implement, run, then commit with `git commit -m "Staff Me: leave, payslips, claims, timetable"`.

## Lane P1: Principal Today and approvals

**Files:** `app/(staff)/index.tsx` (principal variant; coordinate with T1 by putting it in `src/components/staff/PrincipalToday.tsx`, which T1's index renders for the principal), `src/data/staff/principal.ts`; test `__tests__/principal-today.test.tsx`

**Content:**
- School tiles from `/dashboard/school`, plus attention alerts.
- **Waiting for you:** staff leave (`/hr/leave/requests/:id/decision`), claims (`/hr/claims/:id/decision`), and marks
  submitted for moderation (approve or send back with a reason).
- **Send circular:**
  - Title, body, audience and channel, with the estimate (`/circulars/estimate`), confirm and send.
  - It is send-now only on the phone; scheduling stays on the web.
  - The "Write with AI" draft (`/circulars/draft`) is included if the server allows it.

- [ ] **Step 1: Write failing tests:**
  - `approve leave removes it from waiting`
  - `stale decision refreshes queue`
  - `send back marks requires reason`
  - `circular shows estimate before send`
  - `double tap sends one circular`
- [ ] **Steps 2–5:** run, implement, run, then commit with `git commit -m "Principal Today and approvals"`.

## Lane P2: Principal People, Money and Academics

**Files:** `app/(staff)/people/index.tsx`, `app/(staff)/money/index.tsx`, `app/(staff)/academics/index.tsx`, `src/data/staff/principal-school.ts`; test `__tests__/principal-school.test.tsx`

**Content:**
- **People:**
  - Students: the filters all, below 75%, absent today and fee pending, plus class and department filters as the web
    `?class=&dept=`. A student opens the read-only profile (reuse T4's profile with `readOnly`).
  - Staff: check-in today, attendance and leave balance, with leave decide.
- **Money (S-R3):**
  - Summary tiles, defaulters, and the outstanding and collection reports as lists.
  - Reminders: choose app or WhatsApp. WhatsApp is shown only if `/fees/reminders/channels` says it is configured.
    The estimate comes first, then send with `reminderKeys`.
- **Academics:**
  - Syllabus by gap with the filters behind and stale (`isBehind` / `isStale`), with nudge.
  - Exams with status, class averages and analysis (`/exams/:id/analysis`).

- [ ] **Step 1: Write failing tests:**
  - `below 75 filter`
  - `class filter from deep link`
  - `whatsapp reminder hidden when channel not configured`
  - `reminder estimate before send`
  - `nudge teacher`
- [ ] **Steps 2–5:** run, implement, run, then commit with `git commit -m "Principal People, Money, Academics"`.

---

## Lane R: Staging check

- [ ] Deploy main to staging, then build the staging APK (`build-android-local.sh` release, arm64, with
  `GOOGLE_SERVICES_JSON`).
- [ ] **Owner's phone test**, as Priya (teacher), then Meera (principal), then Mary (non-teaching):
  1. Check in.
  2. Mark a period register in airplane mode, then reconnect: it is sent once.
  3. Post homework with a photo.
  4. Enter marks, then submit.
  5. Approve a student leave.
  6. Reply to a parent.
  7. Apply for leave, then the principal approves it, and the push notification arrives and opens Me → Leave.
  8. Principal: send a circular, and the parent phone gets the push.
  9. Fee reminder estimate.
  10. Hindi and Kannada.
- [ ] Record the results on the status board.

## Done for Phase 2 when

All lanes are merged with clean reviews, the staging phone test passes, and the board is updated. The Play release
of the full app (parents and staff) follows, together with the deferred Phase 1 R3.
