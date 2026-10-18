# Moving a screen from the mock to the API

Prompt 9 moved Students and Staff onto the API. Every later module (timetable, attendance, fees, communication …)
follows the same steps, so screens barely change and demos still run offline. The people module is the worked example:
`src/data/people/*`, `src/store/peopleCache.ts`, and the people selectors in `src/mock/index.ts`.

## The pieces

| Piece | Where | What it does |
| --- | --- | --- |
| Contract | `shared/<module>.ts` | Response and request types, constants and pure rules shared by the app and the server (no zod in `shared/`; the server mirrors the types in zod schemas). |
| API | `server/src/routes/<module>.ts`, queries in `server/src/<module>/` | Every route starts with `permission(...)`; lists use `authorizeList`, records `authorize`; writes go through `withSchoolFor`, `idempotent()`, `completeIdempotentIn` and `audit(...)`; responses through `hideFields` for field rules. |
| Data-source switch | `src/data/source.ts` | `'api'` for a real (signed-in) session, `'mock'` for a dev-switcher session or a build with `VITE_DATA_SOURCE=mock`. Plain functions (`isApiSource()`) for selectors, `useDataSource()` for components. |
| Query client | `src/data/queryClient.ts` | One TanStack Query client (`@tanstack/react-query`, pinned). 30 s stale time, one retry except for 4xx, no refetch on focus. Both caches are cleared when the person, role or school changes. |
| Client cache | `src/store/<module>Cache.ts` | A zustand store holding the module's records **in the app's shapes** (`src/mock/types.ts`), keyed by app id, plus `apiId`/`appId` maps and `loaded` flags. |
| Normalizers | `src/data/<module>/normalize.ts` | API record → app shape. Pure; ids go through the demo bridge. |
| Loaders | `src/data/<module>/loaders.ts` | Plain `load*()` functions (fetch, normalize, write the cache) wrapped in one hook per screen (`use<Screen>Loader()`), which returns a `Loader`. In a mock session they fetch nothing and return `READY`. |
| Selectors | `src/mock/index.ts` | Keep their names. In an API session they read the cache (`src/data/<module>/read.ts`), in a mock session the mock store. |
| Actions | `src/data/<module>/actions.ts` | The store actions' names, async. API session: call the API, put the answer in the cache, invalidate the affected queries. Mock session: run the store action. `use<Module>Actions()` picks the side. |
| Gate | `src/data/LoadGate.tsx` | The existing `PageSkeleton` while a screen's first load runs, the existing `ErrorFallback` with "Try again" when it fails. |

## Step by step

1. **Contract first.** Add `shared/<module>.ts` with the response shapes, list query, request bodies and any pure rule
   both sides need (people: `nextInSeries`, `toE164`). Mark properties a field rule removes as optional.
2. **API, tests first.** Integration tests for: list pagination, filters and sort; get; create (persisted, audited,
   idempotent replay); update; scope (a teacher sees only her sections, a parent only her children, 403 without
   leaking existence); field rules (property absent, not null); the leak suite (new tables get fixture rows for both
   schools; `src/__tests__/integration/leak/`). New tables follow the migration conventions in `server/README.md`.
3. **Cache.** Hold the records the API owns. Fields owned by modules still on the mock stay with the mock: the selector
   merges them in (people: attendance %, fee status and transport come from the mock store; for records the mock
   doesn't know, from `studentExtras` / `staffExtras`).
4. **Normalize and bridge.** Convert to the app's shapes so screens don't change. For the demo school, keep the mock's
   ids where a natural key matches (`src/data/people/bridge.ts`): modules still on the mock key their data by those
   ids. Any other school uses the API's ids. Field-rule-hidden values become empty, **never** the mock's value.
5. **Loaders.** One hook per screen. A whole list sets a `loaded` flag; a profile loads the list first when it needs it
   (siblings, or to map an app id to an API id after a reload), then the record. A record the API refuses or doesn't
   have (403/404) loads as missing so the screen shows its own "not found" state; a part with its own permission
   (people: office notes, documents) that is refused loads as empty. The parent portal waits for the parent's children
   in `AppShell` (the same `LoadGate`), since every parent page shows the selected child.
6. **Selectors.** Keep the names and signatures. Read the cache when `isApiSource()` and the relevant `loaded` flag is
   set; otherwise the mock store. For the demo school only, lookups fall back to the mock until the list is loaded, so
   screens still on the mock keep working in an API session (people: Teacher Today, Mark attendance, Fees); any other
   school sees only what the API returned, never the demo's people. Records that moved with the
   module (people: notes, health, documents) never fall back to the mock in an API session.
7. **Re-render.** `useLiveData()` subscribes to the data store and the people cache; add a new module's cache to it.
   A screen that memoizes on `data` must also depend on the cache (see `StudentsList`).
   Loads write to the cache through a generation check: a load that answers after a sign-out or role switch is
   dropped (`StaleLoadError`), never ingested into the next person's cache.
8. **Screens.** Wrap the page's default export in its loader and `<LoadGate>`; the screen component itself stays as it
   was. Replace `useDataStore((s) => s.addX)` with `const { addX } = use<Module>Actions()`, `await` it, show
   `toast.error(..., { description: actionErrorMessage(error) })` on failure and keep the panel open, disable the
   submit button while saving, and keep one idempotency key per opening of a create form (`newIdempotencyKey()`).
   Send only the fields that changed (a role never writes what a field rule hides from it), and open fetched links
   (signed downloads) with `openFetchedLink`, which opens the tab inside the click so popup blockers allow it.
   No restyling: the same components, classes and copy.
9. **Permissions in the UI.** `useCan(action)` hides controls by role (`src/lib/permissions.ts`); records are left to
   the API, because the app's principal has no sections or children. Field rules come from `/api/v1/me`
   (`useServerFieldRule`, or the session's `permissions.fields` in a selector such as `canSeeSalaries`).
10. **Tests.** Server: integration as above. App: the `app` Vitest project (`src/data/**/*.test.ts`, Node, `@/` alias)
    with a stub `ApiClient` (`createPeopleApi(stub)`): selectors read the cache in an API session and ignore it in a
    mock session; hidden fields stay hidden; loaders fill the cache; actions send the right body, update the cache and
    invalidate the right keys; the caches clear on a session change.
11. **Docs.** Add the endpoints to `server/README.md` and anything a later module must know here.

## Rules of thumb

- Keep selector and store-action names. Screens change only to wrap the loader and to `await` actions.
- Never read `useDataStore((s) => s.students)` (or any moved collection) directly in a screen; add a selector
  (`getAllStudents`, `getNewStudentIds`).
- Lists the screen filters and sorts on the client (DataTable) are loaded whole, a page of `MAX_PAGE_LIMIT` at a time
  (`fetchAllPages`); the API still paginates, filters and sorts for callers that need a page.
- Writes the mock did in one step but the API splits by module (a new student's fee account, a new staff member's salary
  structure) keep the mock's part on the mock until that module moves; say so in the prompt's report.
- Query keys: `['<module>', '<collection>', ...]`, so a mutation can invalidate the collection with one prefix.

## Known gaps after Prompt 9 (for the modules that follow)

- A teacher's scope is still her class-teacher sections: Prompt 12 moved the timetable and its subject teachers but
  did not widen the scope to the sections she teaches (a decision for the attendance and academics prompts), so
  `/staff/students` in an API session shows 10-A for Priya where the mock showed 10-A, 9-B and 8-A.
- Add student offers the sections set up on the server (the demo has four); fee accounts for new students arrive with
  Fees (Prompts 16–20). Import from Excel works in an API session since Prompt 10 (`ServerImportDialog`, students and
  staff); imported students get no fee account until Fees moves.
- A new staff member's salary structure (allowances), subjects and sections live in the session only until payroll and
  the timetable move.
- Teacher remarks (`studentRemarks`) and certificates are still on the mock store.
- Uploads from the browser to S3 need CORS on the bucket for the app's origin (infrastructure).
- Remove `src/data/people/bridge.ts` once no screen reads people-keyed data from the mock.

## Attendance (Prompt 13): offline writes and cross-module selectors

The second module to move (`src/data/attendance/*`, `src/store/attendanceCache.ts`), and the first with a write that
must survive a dropped connection. What later modules can reuse:

- **The offline queue** (`src/data/attendance/queue.ts`): a write that gets no answer (offline, a network error, a 5xx,
  `idempotency_in_progress`, 401/429) is saved in IndexedDB with the `Idempotency-Key` it was first sent with, and
  resent with that key on `online`, on every app open, when the signed-in person changes, and every 30 s while anything
  waits (`offline.ts`, installed from `main.tsx`). Only the person who saved an entry sends it: entries are filtered
  by user and school, and before each send the app asks `GET /me` who the server sees behind the browser's cookie
  (another tab may have signed someone else in), in the role the entry was saved in. Teacher Today
  prefetches the day's registers (kept for the school day) so a register opened after the network drops still opens. A final answer (a 409 "someone else did it", a 4xx other than CSRF)
  drops the entry and tells the user; an entry older than a week is dropped unsent, with a notice. The server side is a durable key on the record (`submission_key`), so a resend
  after the 24-hour key store has forgotten the key still finds the first write.
- **Pending records in selectors:** a queued submission shows through the same selectors with `pending: true`
  (`getPeriodRegister`), and `getPendingSubmission` lets a screen say "Saved on this phone, will send when online".
- **"Can the cache answer?"** Register selectors first ask whether the cache knows the answer (the day was loaded, or
  the register was opened here). If not, the demo school falls back to the mock (the console still marks on the mock
  until Prompt 14), and any other school gets the cache's honest nothing.
- **Fields from a module still on the mock** (student leave, until Prompt 14) merge in for the demo school only; the
  server keeps a named seam (`server/src/attendance/leave.ts`) for the module to fill.
- **Actions named for what they do** when the API's call shape differs from the store's: the screen called
  `saveAttendance` plus `recordAttendanceCorrection` for a correction; the API takes one call with a reason, so the
  actions are `submitAttendance` and `correctAttendance` (the mock side runs the old store actions).

- **Today for real schools:** the UI's clock is the mock's (10 September 2026). Attendance uses
  `attendanceToday()` (`src/data/attendance/today.ts`): the server's IST date (`now` on `GET /me`, kept as a
  clock skew) in an API session for any school but the demo, so a real school's registers carry the real date.
  Teacher Today's periods and the timetable's "today" use it too. Other modules writing dated records should do the same.

Known gaps after Prompt 13:

- A teacher marks her class-teacher sections and, by the timetable, the periods she takes that day (lessons and cover);
  MarkAttendance lists the roster the API gives with the register (`getRegisterStudents`), since a taught section's
  students aren't among her people.
- `/staff/attendance` → My classes lists her sections' registers plus the ones she submitted; the mock also listed the
  other teachers' registers in 9-B and 8-A.
- The history's registers carry the time they were marked; the mock's history had none ("—").
- My attendance (staff check-ins), the console's attendance and the parent's calendar moved in Prompt 14. Absent alerts to parents are Prompt 15's push, so the toast's "Parents notified" is still the mock's copy.
## Attendance for the office and the parents (Prompt 14)

`src/data/attendance/office-*.ts` and `src/store/attendanceOfficeCache.ts`, beside Prompt 13's register cache:

- **Selectors keep their names** and read the office cache in an API session: `getDailyRecord` / `getDailyAttendance` /
  `getTodayAttendance` (the parent's tile and calendar, the teacher's student profile), `getStudentLeaves` /
  `getApprovedLeave`, `getSchoolRegisters` / `getTodayAbsentees` (Today, the dashboard, the principal),
  `getAllAttendanceCorrections`, `getStaffToday` / `getStaffAttendanceDays` / `getStaffAttendanceEntries`. New:
  `getRegisterSections`, `getMonthRoster`, `getSectionStrength`.
- **No mock leave in an API session**, the demo included: the seed loads the mock's requests, so an unloaded screen
  shows none rather than the mock's.
- **Writes** (`useAttendanceOfficeActions`): `applyStudentLeave`, `setStudentLeaveStatus`, `recordSectionHeadcount`,
  `checkIn` / `checkOut`, `recordStaffAttendance`, async, one idempotency key per opening of a form. The console marks
  registers through Prompt 13's `useAttendanceActions`.
- **Dates:** every attendance screen uses `attendanceToday()`, so a real school's calendar, Today and check-ins carry
  the real date; months start at the academic year (`yearStartOf`).
- The Home tile's percentage is written onto the student (`studentExtras.attendancePct`) when the child's days load.

Known gaps after Prompt 14: the staff list's "on leave today" and the timetable's "away" still read the mock's
check-ins outside the screens that load staff days; the principal's read-only student profile loads no leave; "Notify
parents again" and "Sync from device" are still the mock's (a real school's sync says no device is connected).

## The timetable (Prompt 12)

- `src/data/timetable/*` and `src/store/timetableCache.ts` follow the steps above. The cache keeps lessons in the mock's
  shape and ids (`tt-<section>-<day>-<period>`); for the demo school, sections, teachers and subjects keep the mock's
  ids (subjects by code), so attendance and academics screens still on the mock agree with the timetable.
- One accessor in `src/mock/index.ts` (`tt()`) decides what every timetable selector reads: the mock store in a
  dev-switcher session; in an API session the cache once any timetable load has answered, before that the mock for
  the demo school only, and **nothing** for any other school. New timetable readers must go through it.
- A teacher's own week loads with `GET /timetable/me` (`useMyTimetableLoader`, gated in `StaffHome` and `StaffMe`), since
  the app doesn't know its API staff id; real-school staff are known in the session by their staff id.
- Actions (`useTimetableActions`) are async and refuse to send an id the cache doesn't know, so a mock id never reaches
  the API. The builder only offers sections and teachers the API returned (the demo has its four sample sections).
- "Today" for the timetable is `getTimetableToday()`: the demo's fixed day for the demo school, the real date in India
  for a real school (the API refuses cover for past dates outside the demo). The console's week, Substitutions and the
  loaders use it; Teacher Today still asks for the fixed `TODAY` (left for Prompt 13, which owns that screen), so a real
  school's teacher sees the fixed weekday's periods until then.
- Still on the mock: leave and staff check-ins (who is away; Prompt 14), the class plan of periods a week per subject
  (`weeklyPlanFor`, matched to a real school's subjects by code), the fixed bell schedule rows of the parent and Me
  grids, and the admin staff profile's and principal People's period counts outside a loaded timetable.

## Circulars, templates and the calendar (Prompt 22)

`src/data/comms/*` and `src/store/commsCache.ts`:

- **Selectors keep their names** and read the comms cache in an API session: `getInbox` / `getInboxFor` (a parent's
  own inbox from `GET /circulars/inbox`; the children each circular is for are the API's ids, matched through the
  people cache), `getCircularStats` / `getCircularRecipients` (the console's figures), `getTemplates`,
  `getCircularTranslation` (the inbox carries the template's Hindi and Kannada text), `getCalendarEvents` /
  `getEventsOn` / `getHoliday` / `getEventAudience` / `isConsoleEvent`. New: `getSentCirculars`,
  `getScheduledCirculars`, `getCircularSections` / `getCircularClasses` (the API's sections), `circularHasFile`. The
  demo school falls back to the mock until each loads; any other school never does.
- **One holiday list.** In an API session `getHoliday` (attendance, the timetable, the parent's calendar) reads the
  school's holidays from the calendar's load, so `getHolidaysToImport` is empty. HR → Holidays (`getHolidays`,
  `findHoliday`, `saveHoliday`) is still the mock's until HR moves (Prompt 28).
- **Loaders.** `useCalendarLoader` and a parent's `useInboxLoader` run in the shell without holding up the page (the
  unread counts on the sidebar and bottom tabs, every screen's holidays); `useConsoleCommsLoader` gates
  /admin/communication; the inbox refreshes every minute. The demo school's seeded calendar events keep the mock's ids
  (same date, type and title), because the PTM booking, still on the mock, keys its PTM by them.
- **Actions** (`useCommsActions`): `sendCircular`, `scheduleCircular`, `sendScheduledNow`, `cancelScheduled`,
  `resendToFailed`, `saveTemplate`, `markAnnouncementRead`, `attachmentLink`, and `addCalendarEvent` (the store's
  `addCalendarEvents` plus its optional notice in one call: the API adds the event and sends the circular in one
  transaction). The API gets the exact audience (`audienceSpecOf`, or Compose's own: a section by class and name, a
  custom list's numbers) and the attachment is uploaded to its signed link first. Compose's live count and cost come from
  `POST /circulars/estimate` (`useCircularEstimate`); the Route audience is hidden in an API session (no route data).

Known gaps after Prompt 22: the exam cell's results notice (`CreateExamPanel`) still posts through the mock store, so in
an API session it doesn't reach the API's inboxes (Prompt 25); HR's holiday edits stay on the mock. (PTM invites and the
console's PTMs moved to the API in Prompt 23.)
## Messages, queries and PTM booking (Prompt 23)

`src/data/threads/*` and `src/store/threadsCache.ts`:

- **Selectors keep their names** and read the threads cache in an API session: `getThreadsForGuardian`,
  `canMessageNow` (the server's answer, by the school's clock), `getWaitingMessages`, `getQueriesFor`,
  `getQueryTickets` / `getQueryAssignee` (the server's age and pill), `getPtmSetups`, `getPtmSlots`, `getPtmBooking`,
  `getPtmGrid`. New: `getStaffThreads` (the teacher's panel) and `getPtmPlanningOptions` (Create PTM's classes and
  teachers). `QueryTicket` now carries names (`studentName`, `classLabel`, `guardianName`, `assigneeName`), so the
  console doesn't need the people loaded. The demo school falls back to the mock until each loads; any other school
  never does.
- **Ids:** threads, queries and bookings name their people by the API's natural keys (admission number, employee id),
  so the demo bridge keeps the mock's ids; a thread nobody has written in yet has the app id `new:<child>:<teacher>`, a
  query the app id `Q-<number>`, and the demo's seeded PTM the calendar's mock id (`ev-ptm`).
- **Loaders:** `useParentThreadsLoader` (the Inbox: threads, queries, the children's PTMs), `useThreadsLoader` (Teacher
  Today without holding it up, and the Students list), `useConsoleThreadsLoader` (Communication: queries, PTMs, staff
  and sections). Threads and queries refresh every minute.
- **Actions** (`useThreadActions`): `sendMessage`, `replyToThread` (new: the teacher's answer, from Today's waiting
  messages panel, which `?messages=open` opens, as the notification does), `markThreadRead`, `bookPtmSlot` (false for a
  409: the slot was taken or the child has one), `raiseQuery`, `replyToQuery`, `replyToQueryAsSchool` (the server names
  the author), `setQueryStatus`, `assignQuery`, `createPtm`, and `sendPtmInvites` (the PTM tab's circulars and
  `markPtmInvited` in one call). `Composer` takes an async `onSend` and keeps the text when it fails.

Known gaps after Prompt 23: a school reply to a query doesn't notify the parent yet (only messages do); a thread's list
returns the latest 100 messages; the principal and the office don't read parent ↔ teacher threads (by design: only the
parties do).

## Fees setup (Prompt 16)

The Structure tab of `/admin/fees` is the first fee screen on the API (`src/data/fees/*`, `src/store/feesCache.ts`):

- **Loader:** `useFeeSetupLoader()` fetches `GET /v1/fees/setup` (the current year: every class's latest structure,
  last year's heads, route fees, one-time heads). Only the Structure tab is gated (`<LoadGate>` inside the tab); the
  Counter, Concessions, Defaulters, Reports and Day-end tabs stay on the mock.
- **Cache:** the API's answer as it came (paise, API ids); `src/data/fees/read.ts` turns it into the app's shapes
  (rupees, `FeeHeadSetting.busOnly` for the transport head), memoized on the cache.
- **Selectors keep their names:** `getFeeSetup(className)` and `getRouteFees()`. New ones replace what the tab read
  straight from fixtures: `getFeeSetupClasses()`, `getFeeInstalmentPlan(className)`, `getOneTimeFees()`,
  `getPreviousYearHeads(className)`, `getPreviousFeeYear()`. A dev-switcher session reads the mock as before; in an
  API session the demo school falls back to the mock until the load answers, any other school gets nothing.
- **Routes:** the demo school's route keys are the mock's route ids (`rt-3`), so its rows show the mock's route (area,
  stops); a real school's rows are built from the API (name, area, no stops: transport is v1.1).
- **Actions** (`useFeeActions`): `updateFeeHead`, `setFeeHeads(className, heads, { copiedFrom })` and `updateRouteFee`,
  async. A structure save sends the whole heads list with each head's category and the version it was edited on
  (`baseVersion`); the API answers with the new version (new accounts only), or 409 when someone saved first, which
  reloads the setup. "Copy from previous year" is `setFeeHeads` with last year's heads and `copiedFrom`; "Add head"
  is `setFeeHeads` with one more head. API sessions also get `setInstalmentPlan` (a new version with the heads as they
  are; for a class with no structure yet the plan waits in the cache and goes with its first head, so a new school can
  set up a class from nothing) and `generateFeeAccounts` (POST /fees/accounts/generate; the toast names the classes
  that have no structure).
- **Permissions in the UI:** Edit and "Copy from previous year" need `finance.edit` (the accountant by default; the
  admin views). "Import opening balances" (the `opening_balances` kind of `ServerImportDialog`) shows in an API session
  for `finance.edit` with the `fee_dues` field rule, once fee accounts exist. "Generate fee accounts", "Add head" and the
  instalment plan's Edit need `finance.edit` too (the plan and generation in an API session only).

Known gaps after Prompt 16 (some closed by Prompt 17, below): `getFeeAccount`, the ledger, the counter and the parent's fees stay on the mock until
Prompts 17–20; route stops are the mock's, for the demo only; a real school's routes, riders and concession rules
have no editor yet (transport is v1.1; rules are Prompt 18); a head can't be removed from the tab.

## Homework and syllabus (Prompt 24)

`src/data/learning/*` and `src/store/learningCache.ts`, on the contract in `shared/learning.ts` (whose pure rules,
`syllabusProgress`, `isStale`, `weekStartOf`, `BEHIND_GAP`, the selectors now use too):

- **Selectors keep their names** and read the learning cache in an API session: `getHomework` / `getClassHomework`
  (a section's homework, loaded whole), `getHomeworkSeen` (real reads: families who opened it, of the class),
  `getHomeworkCompletion`, `getSyllabus`, `getTeacherPlans`, `getSchoolSyllabus` (the API's plans with the server's
  figures; the demo's six snapshot rows are "tracked" plans with no chapters, so `syllabusSnapshots` isn't read),
  `getAttentionAlerts`, `isStaleSyllabus`, `getSyllabusProgress` / `getSyllabusTrend`. New: `getSyllabusPlan(id)`,
  `isHomeworkDone(studentId, homeworkId)` (replaces reading the store's `homeworkDone`), `homeworkHasFile`,
  `learningToday()` and `weekStartISO()` (the server's day and Monday from the plans load, so "behind" and "not updated
  this week" agree with the API on every screen; `WEEK_START_ISO` stays the mock's constant). The demo school falls back
  to the mock until each loads; any other school never does.
- **Ids:** responses carry `refs` (sections, subjects, teachers); the demo bridge keeps the mock's ids (sections by class
  and section, subjects by code, teachers by employee id). Homework and plan ids are the API's. `learningApiIdOf` maps
  an app id back through the learning, timetable and people caches; `learningAppIdOf` maps a notification link's
  `?section=&subject=` (API ids) for Teacher Class.
- **Loaders:** `useSyllabusPlansLoader` (gates Teacher Class, the principal's Academics and `/admin/academics[/:planId]`;
  runs ungated on the dashboard, Principal Today, Teacher Today, the staff profile's Appraisal and the syllabus report),
  `useSectionHomeworkLoader` (Teacher Class's Homework tab; ungated on the student profiles), `useChildHomeworkLoader`
  (Parent Learning → Homework, Parent Home). Teacher Class also waits for the teacher's own week (`useMyTimetableLoader`).
- **Actions** (`useLearningActions`): `addHomework` (a real file in an API session: ticket, PUT, then the post),
  `toggleHomeworkDone(studentId, homeworkId, done)` (optimistic, undone on failure), `markHomeworkSeen` (once per child
  and homework a session, when the parent's detail pane shows it), `updateChapter(planId, chapter, pct, note)`,
  `editChapter` (the console's one-field PATCH), `recalculateExpected` (the server replans on its own day),
  `addSyllabusPlan`, `nudgeTeacher`, `homeworkAttachmentLink` (opened with `openFetchedLink`). Syllabus writes ingest the
  plan they answer with and refresh the plans list, so the principal's and the dashboard's figures move at once.

Known gaps after Prompt 24: "seen" is sent when the detail pane shows a homework, which on a phone's list view includes
the first one selected by default; Create plan in an API session offers a class's subjects from its timetable plan and
the timetable's teachers (pick the class first); seeded homework names a file without one (the mock preview opens);
Ask AI's syllabus answers (`src/mock/copilot.ts`) still use the mock's week start.

## Exams and marks entry (Prompt 25)

`src/data/exams/*` and `src/store/examsCache.ts`, on the contract in `shared/exams.ts` (whose rules, `paperStage`,
`gradeVariantFor` and the grade bands, the selectors and the marks screens use too):

- **Selectors keep their names** and read the exams cache in an API session: `getExamsForSection`, `getAllExams`,
  `getExamPublishedOn`, `getMarks` (a loaded paper's class and marks), `getMarkSubmission` (the paper's own status:
  submitted, or approved once Prompt 26 moderates), `getPaperStatus` / `getExamMatrix` / `getExamProgress` (the
  server's entered and total counts with the shared stage rule), `getPendingMarkExams` (Teacher Today's tile). New:
  `getSchoolSubjects()`. `getSection` / `getSubject` also find the sections and subjects the exams responses named.
  Since Prompt 26 no exam selector falls back to the mock in an API session, the demo school included (below).
- **Ids:** responses carry `refs` (sections, subjects, staff); the demo bridge keeps the mock's ids, and its three exams
  keep theirs by name (`ex-ct1`, `ex-ut1`, `ex-mid`), so the screens still on the mock (the exam cell's moderation,
  report cards, the parent's Marks tab, Ask AI) keep working on the demo. Students come with the paper (roll order,
  admission number), so a teacher's 9-B and 8-A rosters load even where the people API scopes her to 10-A.
- **Loaders:** `useExamsLoader` (gates the teacher's Marks, `/admin/exams` and `/admin/exams/:examId`; ungated on
  Teacher Today), `usePaperMarksLoader(examId, sectionId, subjectId)` (gates the entry table, so it starts from the
  server's marks).
- **Actions** (`useExamsActions`): `saveMarks`, `submitMarks` (the server's answer goes into the cache, so the screen
  locks as "Submitted · awaiting HOD"), `previewMarksImport` (an API session reads a real .xlsx or .csv on the
  server; the mock keeps the demo sheet), `addExam`, `setExamStatus` (opening marks entry only).
- **Grades** follow the school's scheme in an API session (`src/data/exams/grading.ts`); CBSE in the mock.
- **The entry table never overwrites what it didn't change.** `MarksEntry` holds only the rows the teacher touched,
  over the saved marks from the cache; the paper is read again at every opening (`staleTime: 0`), and in an API session
  Save draft and Submit send only the rows that differ from what is saved (the server leaves every other row alone, and
  a submit checks the blanks against the database). So marks saved from another device or by the exam cell are neither
  reverted nor cleared. The submit's idempotency key lasts until the next edit, so a retry after a lost answer replays.
- **A locked paper locks the screen:** a write refused with `paper_locked` loads the paper and the list again
  (`isPaperLocked`), and a locked table shows the saved marks, never an unsaved edit.
- **The exam cell** (moderation, Approve all, Publish, report cards, the analysis) moved in Prompt 26, below.

Known gaps after Prompt 25: Create exam's date checks on screen still use the mock's fixed day and holidays (the
server checks the school's own).

## Moderation, publishing and report cards (Prompt 26)

`src/data/exams/moderation-actions.ts`, `results-loaders.ts`, `results-read.ts` and `src/store/resultsCache.ts`, beside
Prompt 25's exams cache, on the contracts in `shared/exams.ts` and `shared/report-cards.ts`:

- **No mock fallback for exams any more.** In an API session exams, marks and results come from the API only, for the
  demo school too (its exams, submitted papers and published report cards are seeded): `getExamsForSection`,
  `getAllExams`, `getMarks`, `getMarkSubmission`, `getPaperStatus`, `getExamPublishedOn` read the caches, and a session
  that hasn't loaded something has none of it. Screens that only showed exam data by falling back now run a loader
  (ungated where the page mustn't wait): the principal's Today and Academics, the exam results report, Ask AI.
- **Selectors keep their names** and read the results cache in an API session: `getExamResult` (the frozen card as
  the Marks tab's result; `ExamResultView`), `getLatestExamMarks` / `getLatestExamPct`, `getReportCard`
  (`ReportCardView`: the card with the school, class and names it was issued with, `version`, and `outdated` for the
  exam cell), `getExamScores`, `getExamAnalytics`, `getPrincipalQueue` and `getPendingApprovals` (the papers waiting
  for approval and the exams ready to publish are the API's). New: `getExam(id)`, `getReportCardRoster(examId,
  sectionId)` (the students of a class's loaded cards), `getMarkModerations` (the exam cell's changes to a loaded
  paper), `getPaperSentBack` (who sent a paper back and why).
- **Loaders:** `useStudentResultsLoader(studentId)` (gates the parent's Marks tab; ungated on Parent Home and the two
  student profiles; a parent has no exams list, so it also fills the exams cache with her child's exams),
  `useSectionCardsLoader(examId, sectionId)` (the exam cell's Report card preview and the print run; read again at
  every opening), `useExamAnalysisLoader(examIds)` (gates the Analysis tab; ungated on the principal's Academics and
  the exam results report). A load the API refuses (403, 404, or 409 "not published yet") fills the cache with
  nothing, so the screen shows its own empty state.
- **Actions** (`useModerationActions`): `enterMarks` (the exam cell's marks on a draft), `submitPaper`,
  `moderateMarks(ref, reason, rows)`, `approvePaper`, `sendBackPaper(ref, reason?)`, `reopenPaper`, `approveAll(examId,
  papers)`, `publishExam`, `saveReportCardRemark`, `reissueReportCards`. In a mock session they run the store's
  `moderatePaper`, `decideMarkSubmission` and `publishExam`. Each paper write puts the server's answer in the exams
  cache and refreshes the list; publishing and a reissue refresh every result.
- **The exam cell never overwrites a mark it didn't show.** `ModerationPanel` keeps only the rows edited, over the
  saved marks, and remembers the saved mark each edit was made on (`seen`); the actions send it as `expected`. A
  `409 marks_changed` (`isMarksChanged`) keeps the edits, shows the marks as they are now and asks the person to save
  again; a paper that moved on (`isMovedOn`: approved, sent back or published by someone else) reloads.
- **What the panel does by status** in an API session: on a draft the exam cell fills blanks only (a mark the
  teacher entered is hers until she submits), then Approve submits it on the teacher's behalf and approves; a submitted paper's changes need a reason (the same field goes to
  the teacher with Send back); an approved one is read-only with Reopen; a published one takes corrections ("Save
  correction"), after which Report card preview offers "Reissue report card" on the cards left behind. "Nudge
  teacher" has no API and is hidden; "Fill blanks from marks sheet" reads a real .xlsx or .csv.
- **The report card prints from the frozen card.** `ReportCardSheet` takes everything from the card (`card.school`,
  `classLabel`, each row's `name` and `grade`, the scheme's scale); only the mock's card reads the mock school. The
  print page stands outside the shell: staff arrive with `?section=` (the class's cards, the print run); a parent
  arrives from the Marks tab ("Report card") and gets only their own child's published card.
- **A parent's result has no class comparison.** The API leaves the class average off a family's copy, so the Marks
  tab drops its class-average columns, legend and chart line when the result doesn't carry them (the rank moves under
  the total). The mock school and staff views still show them.
- **Grades follow the school's scheme** everywhere a result shows (the card's frozen grades, the analysis's bands and
  top-grade tile); CBSE in the mock.
- **The teacher's Marks** shows who sent a paper back and why, and every mark the exam cell changed with its reason.
- **The principal publishes behind a confirm** too (Today's "Waiting for you"), as the exam cell does.

Known gaps after Prompt 26: the class teacher's remark is written from the exam cell's preview (one student at a time)
or the API; teachers have no screen for remarks or co-scholastic grades yet. A real school's card shows "Not graded"
for co-scholastic areas until they are entered through the API. The exam cell can't yet nudge a teacher from a paper.
The principal publishes from Today's "Waiting for you" but has no report-card preview of her own. A real school's
card has no crest yet (the logo isn't frozen with the card; the demo school's shows the app's). Reissue is one student
at a time from the preview (the API takes up to 200).

## The fee counter (Prompt 17)

Counter, Day-end, the receipt dialog, `/print/receipt/:id` and the parent's fee tiles on the API
(`src/data/fees/counter-*.ts`, the fees cache's `accounts`, `receipts`, `dayEnd` and `closings`):

- **Loaders:** `useCounterLoader(studentAppId)` (the students list for search and API ids, today's counter, the chosen
  student's account), `useDayEndLoader()` (today plus past closings), `useReceiptLoader(id)` (the print page),
  `useChildFeeAccountLoader(childId)` (parent Home and Fees). `useCounterDayStatus()` keeps the page header's "Counter
  open / Day closed" current without holding the page.
- **Selectors keep their names** and read the cache in an API session: `getFeeAccount`, `getPayments` (receipts and the
  payments made before School OS, which have no receipt number), `getCollections` (the server's day: cancelled receipts
  included, marked `cancelled`), `getDayClosing`, `getDayClosings` (frozen totals, `deposited`). New: `getPaymentById`
  (the print page). The demo school falls back to the mock until each has loaded; any other school sees only the API's.
- **The counter's day is the server's** (`feesToday()`): in an API session, for the demo school too, money records carry
  the server's IST date (the UI's fixed 10 September is never sent).
- **A receipt carries what it says** (`Payment.party`, `lines`, `balanceAfter`, `collectedByName`, `bank`, `cancelled`):
  the dialog and print page need no student lookup (`receiptParty`).
- **Actions** (`useCounterActions`): `collectAtCounter` (one Idempotency-Key per opening of the form), `closeDay`, and,
  in an API session only, `cancelReceipt` (Finance approve; "Cancel receipt" in the dialog with a reason) and
  `recordDeposit` ("Record bank deposit" on the deposit slip).

Known gaps after Prompt 17: `student.feeStatus` (the counter search's pills, lists) is still the mock's; the parent's
"Pay now" (`PayFeesDialog`) still pays into the mock store until Prompt 19; the parent's due-date pills still count from
the mock's fixed day; Defaulters, Reports, the dashboard's fee tiles, the cheque register and the admin student profile's
fee tab stay on the mock until Prompt 20; cheque clearance and bounces have no screen yet.

## Concessions, credits and refunds (Prompt 18)

`src/data/fees/concessions.ts` and the fees cache's `concessions`; the counter's readers and actions grew too:

- **Selectors keep their names** and read the cache in an API session: `getConcessionRequests` (the app's student id,
  the rule by its key, the requester and approver by name, what came off once approved) and `getConcessionRegister`
  (students as the people cache has them). New: `getConcessionRules()` replaces the tab's direct read of the store's
  `concessionRules`; in an API session a rule's id is its key (`merit`), stable across its versions. The demo school
  falls back to the mock until the tab loads; any other school never does.
- **Loaders:** `useConcessionsLoader()` gates the Concessions tab (the students and `GET /v1/fees/concessions`);
  `useConcessionsStatus()` fills the tab's pending count without holding the page. The admin student profile's Fees tab
  now loads the student's account (`useChildFeeAccountLoader`), and `getFeeLedger` is the account's own ledger in an API
  session (every entry as it went in, with a running balance).
- **Actions** (`useConcessionActions`): `decideConcession` and `toggleConcessionRule`, async, with the same names; the
  tab shows Approve / Reject to Finance approve and the switches to Finance edit in an API session. The counter's
  `collectAtCounter` takes `payerGuardianId`; `requestRefund` and `decideRefund` are new (API sessions only) and read the
  receipt back after each.
- **Shapes:** `FeeAccount` gained `credit`, `lateFees` and `payerOptions` (the guardians for "Paid by");
  `FeeInstalment` gained `paidBy`; `Payment` gained `payerName`, `refunded` and `refunds`. An instalment's late fees
  arrive as a due of their own ("Term 3 late fee"), so the counter lists them with the terms.
- **The counter** takes more than is due in an API session (the rest is held as credit; the mock still refuses it) and
  says how much will be held; the account panel shows the credit and who paid each instalment.

Known gaps after Prompt 18: the late-fee rule has no screen (it is set through `PUT /v1/fees/late-fee-rule`, and tried
with `POST /v1/fees/late-fees/run`); "Request concession" has no form in the app (requests come through the API; the
mock's queue is seeded); refunds paid out in cash don't change a closed day's frozen totals; the parent's own fee
screen (Prompt 20) doesn't show payers or refunds yet.

## Defaulters, reports and the parent's fees (Prompt 20)

`src/data/fees/reports.ts` (loaders and actions), `reports-read.ts` (how the selectors read the answers) and the fees
cache's `summary`, `defaulters`, `collections`, `outstanding` and `cheques`:

- **Selectors keep their names** and read the cache in an API session: `getSchoolFeeStats` and `getFeeCollection` (the
  dashboard's tiles and 30-day line, the principal's Today and Money, the fees alert), `getCollectionSeries`,
  `getFeeDefaulters`, `getCollectionByHead` / `getCollectionByClass`, `getOutstandingByClass` and `getCheques`. New:
  `getCollectionByMode` (replaces the Reports tab's direct read of the store's payments). Rows carry the server's
  labels (`FeeDefaulter.classLabel`, a class row's `label`, `ChequeEntry.studentName`), so a screen needs no section
  or student lookup. The demo school falls back to the mock until each loads; any other school never does.
- **The server's day, never the UI's:** every figure is worked out on the server's IST date (`feeSummaryDay()`,
  `defaultersDay()`), so the demo's seeded Term 3 (due 15 Sep) is overdue in an API session while the mock's fixed
  10 September shows it as due. The screens label the tiles with the server's day; they don't re-date anything.
- **Loaders:** `useFeeSummaryLoader` (gates the admin dashboard), `useDefaultersLoader` (the Defaulters tab),
  `useFeeReportsLoader` (the Reports tab), `usePrincipalMoneyLoader`; `useFeeSummaryStatus`, `useDefaultersStatus`,
  `useOutstandingStatus` and `useChequesStatus` fill figures without holding a page (the principal's Today, the fees
  page's tab count, the reports viewer, Day-end's deposit slip). A load the role may not make (403: Finance view or the `fee_dues` rule is off for it) is remembered as refused, so its screen still opens and says "Not shown for your role": `getFeeFiguresState()` (`ready`, `no-dues`, `hidden`, `loading`) tells a screen whether a figure may be a number, and anything else is drawn as "—", never as ₹0, 100% or "nothing overdue". The defaulters list is asked for in one page (one reading of the ledgers).
  Every counter write marks them stale (`feesKeys.reports`), so the tiles and the list move with a collection.
- **Actions:** `useReminderActions()` (`estimateReminders`, `sendReminders`: the app's student ids in, the API's out,
  one Idempotency-Key per opening of the dialog) and `downloadFeeExport(body)` (POST /fees/exports through the API
  client's new `postForFile`, saved under the report's file name). In an API session the Defaulters dialog shows the
  server's estimate (who will be reminded, who is left out and why, the billed cost) before anything is sent; The dialog says how many of the chosen families can be reached and how many cannot (no app, and no WhatsApp or SMS), and Send is off when none can; the list's "Last reminder" reads "Not reachable" for a family nobody can be told (`FeeDefaulter.reachable`). "Send
  reminders" and the exports show only to roles with `finance.remind` / `finance.export`.
- **The parent's fees** (`/parent/fees`): the child's account was already the API's (Prompt 17); the screen now also
  shows credit held and late fees, dates itself by the server's day, and "Download receipt" opens the receipt page
  with `?print=1` (the browser's print dialog: print, or save as PDF). A fee reminder's bell item links to
  `/parent/fees?child=<id>`, which selects that child.

Known gaps after Prompt 20: `student.feeStatus` (the pills on student lists and the counter's search) is still the
mock's; the principal's Money shows the demo's expenses for the demo school only (a real school gets an empty state:
expenses aren't on School OS); the cheque register has no "cleared" state (clearance has no screen); the parent's "Pay now" is Prompt 19's.
(Prompt 27 closed two: `student.feeStatus` is the server's in an API session, and the reports viewer's exports are real.)
## Online payment (Prompt 19)

`src/data/fees/online.ts` and the fees cache's `onlineConfig`, `reconciliation` and `gatewaySettings`, on the contract
in `shared/fee-online.ts`. The parent's "Pay" goes through the school's own gateway; the office reconciles on Day-end;
the admin connects the gateway in Settings → Integrations.

- **The one rule: never success from the browser.** A payment is paid when the server's order says `paid` (the
  gateway's signed webhook, or reconciliation), and only then does the dialog show a receipt. What the checkout hands
  the browser (`pid`, `sig`) is passed to `POST /orders/:id/return`, which records nothing.
- **Loaders:** `useOnlinePayConfig()` (the Pay dialog: `GET /v1/fees/online/config`, without holding the page;
  undefined in a mock session), `useReconciliationLoader()` (Day-end's card, beside the tab's own loader) and
  `useGatewaySettingsLoader(enabled)` (the Integrations card). The last two return `{ data, loading, failed }` rather
  than a `Loader`, because neither gates its screen; a 403 loads as nothing (no card, or "Your role can't see…").
  Query keys sit under `feesKeys.all` (`onlineKeys`).
- **Cache and selectors:** the API's answers as they came. `receiptPaymentOf` now carries the receipt's real `channel`
  (`counter` or `online`), so `paymentChannel(p)` is the server's word in an API session; a payment listed on an
  account without its receipt in the cache still reads as the counter's. Everything clears with the fees cache on a
  session change. A typed key secret or webhook secret is never put in a store or a cache: it lives in the Configure
  panel's state until the panel closes.
- **Actions:** `useOnlinePayActions()`: `onlineConfig()`, `startOnlinePayment(studentAppId, amountRupees, key)` (the
  API's student id, paise), `checkOrder(orderId)`, `returnFromCheckout(orderId, pid, sig)`, `refreshAccount`. When an
  order comes back `paid`, its receipt is fetched once into the cache (`putReceipt`) and the child's account query
  (`counterKeys.account`) is invalidated, so the fee screen shows the instalment paid and the receipt.
  `useGatewayOfficeActions()`: `reconcileNow()`, `resolveMismatch(id, 'post' | 'dismiss', note, key)` (both refresh the
  reconciliation, the day-end and the affected accounts), `saveGateway(mode, body, key)`, `testGateway(mode)`. In a mock
  session all of them refuse, and nothing is fetched.
- **The dialog's flow** (`PayFeesDialog`, API sessions; the mock flow is untouched). Step 0 takes the amount only (the
  gateway's checkout offers the methods). Submit asks the config (not enabled: the "pay at the counter" toast, nothing
  recorded), makes the order with the attempt's Idempotency-Key, then hands over to the gateway: Razorpay's Checkout
  opens over the page (`razorpayCheckout.ts`; the dialog steps aside while it is open), the simulated gateway is its
  own page and the browser comes back to `/parent/fees?order=<id>&child=<api id>[&pid=&sig=]`. `ParentFees` passes
  `pid`/`sig` to the server, strips the parameters and opens the dialog on that order (`resumeOrderId`). Step 1 asks
  `checkOrder` every 2 s until `paid` (step 2: the real receipt, "View receipt" → `/print/receipt/:id`), `failed` or
  `expired` (a toast, back to step 0 with a new key, so the next attempt is a new order), or `held` (the office is
  checking it; Done). After a minute still waiting, the spinner gives way to "still waiting for the bank's confirmation"
  and the dialog can be closed; it keeps asking while it is open. A network error keeps asking; a 4xx stops.
- **The simulated gateway's pay page:** `/sim-gateway/pay?order=&a=&t=&return=` (`src/pages/sim-gateway/`), a top-level
  route with no shell and no sign-in, English only. It calls `/api/sim-gateway/*` with plain `fetch` (it is "the
  gateway's site"), offers Pay, Fail and "Pay, but lose the bank's confirmation" (the webhook is dropped, so
  reconciliation must find it), and goes back only to a path that is `/parent/fees` (`safeReturnPath`). The API behind
  it doesn't exist in production, where the page shows "not valid".
- **Day-end:** the Digital tile adds what was paid online; an online receipt's Mode reads "UPI · online"; the receipt
  dialog hides "Cancel receipt" for it (refund it instead); the "Online payments" card (`OnlinePaymentsCard`) shows the
  gateway and mode, the last run, "Reconcile now" (Finance edit) and the open mismatches with "Post to account" (held
  ones, not a currency mismatch) and "Dismiss" (both Finance approve, each with a note of 5+ characters).
- **Integrations:** in an API session the payment gateway card is `PaymentGatewayCard` (fixed actions
  `settings.gateway.view` / `settings.gateway.edit` through `useCan`); the other six cards stay on the mock store.

Known gaps after Prompt 19: the Razorpay path is written to Razorpay's documented Checkout and has never run (no keys
exist locally; the simulated gateway covers the flow); a dialog closed while still waiting doesn't keep polling (the
account is read again on close; the parent's notification brings them back); the parent's own receipt list shows an
online payment's mode but not "online" as a channel; "Download receipt" is still the mock's toast; `student.feeStatus`
and the dashboard's fee tiles don't follow an online payment until Prompt 20; a deployment with a strict
Content-Security-Policy must allow `checkout.razorpay.com` (script and frame).

## Staff leave, holidays and claims (Prompt 28)

`src/data/hr/*` and `src/store/hrCache.ts`, on the contract in `shared/hr.ts` (whose pure rules the app uses too:
`leaveHalfDays` for the apply panel's preview, `workingDaysInMonth`, `cancelLeaveProblem`, `claimReceiptProblem`). Days
arrive as integer half days and are shown as days (÷ 2); money arrives as paise and is shown in rupees
(`formatClaimAmount`: ₹1,250, or ₹640.50 when there are paise).

- **No mock leave, claims or HR holidays in an API session**, the demo included (the seed loads them): an unloaded
  screen shows its empty state, never the mock's rows. A dev-switcher session reads the mock store as before.
- **Selectors keep their names** and read the HR cache in an API session: `getStaffLeaveRequests`, `getLeaveBalance`
  (CL, SL, EL always; left = available, total = the year's entitlement; each row carries `known`, false until that
  person's balances have loaded and when the load was refused or failed, and a screen then shows "—", never a zero),
  `getClaims`, `getAllClaims`,
  `getPendingStaffLeave`, `getStaffLeaveDecided`, `getStaffOnLeave` (pending and approved only), `getStaffLeaveBalances`
  (the staff HR's balances list names), `leaveDaysOf` (the server's count for a request it holds, the shared rule for a
  preview), `getHolidays`, `findHoliday`, `getWorkingDays` (the school's own working weekdays), `getAllLeaveRequests`,
  `getPrincipalQueue` / `getPendingApprovals` (their leave and claims; marks and exams as before),
  `getStaffLeaveForCover` (whole-day approved leave from `GET /hr/leave/away`; the note is the type's name, never the
  reason). `getNotifications` adds no mock leave approvals (the server's `notice.leave` item is the bell's). New:
  `getLeavePolicies()` (replaces the console's direct read of `LEAVE_POLICIES`), `getLeaveTypeOptions(staffId)` (the
  balance types plus leave without pay), `getUpcomingApprovedLeave(staffId)` (Teacher Today's reminder, which read the
  store directly), `hrToday()`, and `leaveBalanceSummary(staffId)` / `casualLeaveLeft(staffId)` for the lists that show
  "CL 8 · SL 10 · EL 11" (the admin staff list, the principal's People). `getStaff` also finds someone only HR's
  responses named.
- **`Staff.leaveBalance` is the mock's only.** Staff merged from the people API carry zeros there
  (`src/data/people/read.ts`), and no screen reads it: every balance on screen comes from `getLeaveBalance`.
- **Shapes:** `LeaveType` gained `LOP`; `LeaveRequest` gained the `cancelled` status and `days` (the server's count);
  a claim's app id is its number (`CLM-0037`), with the API's id kept in the cache for calls.
- **Loaders:** `useMyHrLoader()` gates `/staff/me` (own leave and claims; someone without a staff record loads as
  empty); `useHrConsoleLoader()` gates `/admin/hr` (the staff directory, balances, every request and claim, the holiday
  list); `useHrOfficeStatus()` fills the principal's Today and People and the admin staff profile's Leave tab without
  holding the page; `useMyLeaveStatus()` (Teacher Today) and `useStaffAwayStatus(from, to)` (the timetable console's
  away list) likewise. A 403 loads as empty; the holiday list's 409 (no academic year yet) loads as an empty list with
  no year, and the Holidays tab says so. The office queries (requests, claims, balances) are asked for again every
  minute, and a new `notice.leave*` / `notice.claim*` item in the bell invalidates `['hr']`. The two status hooks return
  `{ failed, retry }`, so Principal Today says the queue couldn't be loaded rather than "Nothing waiting". Query keys
  sit under `['hr', ...]`.
- **Actions** (`useHrActions`): `addLeaveRequest`, `cancelLeaveRequest` (new; the mock store has it too),
  `setLeaveStatus` (the principal), `decideLeave` (HR's, with a note), `submitClaim` (a real file in an API session:
  ticket, PUT, then the claim naming the upload; a retry under the same key reuses the upload), `setClaimStatus`, and,
  in place of the store's `updateClaim`, `decideClaim`, `payClaimInPayroll(id, month)` and `payClaimSeparately`;
  `claimReceiptLink` (opened with `openFetchedLink`); `saveHoliday` / `removeHoliday`, which answer with `recounted`
  (approved requests counted again) and also invalidate the calendar's queries, so `getHoliday` follows everywhere.
  Every write invalidates `['hr']`: balances move with each decision. A decision, cancellation or payout that is
  refused or fails invalidates it too, before the error is shown, so a request someone else decided drops out of the
  queue. Holiday writes carry one idempotency key per opening of the form or dialog. On the staff screens a refusal
  the server names by `details.reason`, and a failed bill upload (`ClaimUploadError`), are said in the reader's language
  (`hrErrorMessage`, the `me` locale's `refusal.*` keys); anything else is the server's text.
- **Claims queue:** an approved claim set for a payroll month keeps "Pay separately instead" in an API session until that
  month's payroll is locked (Prompt 29: from then it is paid with the run and no other way), a real session never reads
  the mock's payroll run, and rejecting needs a
  typed reason (the mock keeps its default wording).
- **Permissions in the UI** (API sessions): Approve / Reject on leave need `hr.leave.decide`, on claims
  `hr.claims.decide`; the payout buttons `hr.claims.pay`; holiday Add / Edit / Remove `hr.edit`. The API also refuses
  anyone deciding their own request or claim, and the screen shows its reason.
- **Dates:** these screens use `hrToday()` (`attendanceToday()` in an API session), and the claims queue's payroll month
  is today's month in a real school (the demo's fixed September otherwise).

Known gaps after Prompt 28: the staff apply panel still refuses a start date before today (the API takes leave up to
7 days back); HR's balance adjustments, unpaid-leave report and leave-type policy have no screen (API only); the
principal's and the admin's own leave has no screen (`/staff/me` is the teacher's and non-teaching staff's); the statutory
tab stays on the mock (Prompt 30; the payroll run and salary structures moved in Prompt 29, below); the who's-away calendar pages six months around today.

## Dashboards and reports (Prompt 27)

`src/data/dashboards/*` and `src/store/dashboardsCache.ts`, on the contract in `shared/dashboards.ts` (whose rules,
`schoolAttendance`, `percentOf`, `isBelowThreshold`, `feeStatusOf`, `syllabusAverages` and `buildAttentionAlerts`, the
server computes with). The server is `server/src/dashboards/` and `server/src/routes/dashboards.ts`.

- **One answer for the school's tiles and alerts.** `GET /v1/dashboard/school` gives the whole-school figures and the
  "Needs attention" list; the admin dashboard and the principal's Today both read it (`useSchoolDashboardLoader`, a
  gate), through two selectors: `getSchoolFigures()` (new: students, attendance, staff, syllabus as `Figure`s) and
  `getAttentionAlerts()` (same name; the alert now carries the server's own numbers in `api`, which the principal's
  `alertText` words in the active language). The fee tiles stay on Prompt 20's `getSchoolFeeStats()` (the ledger
  summary, never cached), so they move with a collection at once.
- **A figure is `ready`, `hidden` or `loading`** (`src/data/dashboards/read.ts`). A screen prints a number only for
  `ready`; `hidden` (the school's permission table doesn't give the role that module) prints "—" with "Not shown for
  your role"; `loading` prints "—". Never 0, 0% or ₹0 for a figure that isn't known. The same rule as
  `getFeeFiguresState()`.
- **Per-person figures** come from `GET /v1/dashboard/students` (the caller's scope: the whole school, a teacher's
  sections, a parent's children) and `GET /v1/dashboard/staff`, and are written onto the people cache's extras
  (`mergeExtras`), so every list and profile shows them through the people selectors without changing. New optional
  fields say whether there is anything to print: `Student.attendanceDays` (0 = no figure), `Student.feeKnown`,
  `Staff.attendanceDays`; `src/lib/figures.ts` has the helpers (`attendanceKnown`, `attendanceText`, `feeStatusKnown`). A student or staff member the mock doesn't know starts with **no**
  figure ("—"), never 0% or "Due". `getStudentsBelow75()` is made of the same figures in an API session.
- **The school's day and clock.** Every screen moved here dates itself by `attendanceToday()` / `schoolTodayDate()` and
  tells the time by `schoolNowTime()` (`src/data/attendance/today.ts`): the server's IST date and clock for a real
  school, the mock's fixed Thursday 10 September 2026, 1:10 PM for the demo school and the dev switcher. The top bar's
  date uses it too. `getBellSchedule()` / `getLunchBreak()` (new) give Teacher Today the school's own periods (every
  timetable response carries them; the timetable cache keeps them), and `getCurrentPeriod()` follows the school's clock.
- **A real school never sees the mock's people or queue.** `searchAll` searches the API's people, `getPrincipalQueue` /
  `getPendingApprovals` / `getAllLeaveRequests` read Prompt 28's leave and claims from the API, and the
  admin dashboard is the same screen for every school (the old "new school" placeholder body is gone).
- **Reports.** `REPORT_AVAILABILITY` (`shared/dashboards.ts`) says where each report stands for a real school: on real
  data, waiting for its module ("Not available yet", with the reason) or a v1.1 module ("Coming in v1.1"). The demo
  school keeps every report. Below-threshold and missing student data are server-built in an API session
  (`reportsServer.tsx`); the attendance register, the fee reports and syllabus pacing read the caches their own
  screens read. **Exports:** `ReportActions` takes `onExport`; a signed-in session shows one "Export CSV" button, only
  to a role that may export (`reports.export`, or `finance.export` for the fee reports), which downloads the file from
  `POST /v1/reports/exports` or Prompt 20's `POST /v1/fees/exports`. Excel and PDF files and emailed schedules aren't
  on School OS: the mocked buttons show only in the dev switcher, and "Schedule email" only for the demo school.
- **Compliance.** In an API session the six filings' checks come from `GET /v1/compliance`, worked out from the
  school's own records; a check about something School OS doesn't hold says so. "Generate" (a mocked file) shows only
  in the dev switcher.

### Inventory: every tile, chart and report, and its source for a real school

"Real" = computed from the school's own data through a permissioned, school-scoped endpoint. "Empty" = an honest
empty or "not available yet" state. "Demo only" = shown for the demo school (its mock), never for a real school.

**Admin dashboard (`/admin`; admin, accountant)**

| Tile / widget | Source | State |
| --- | --- | --- |
| Students, sections | `GET /dashboard/school` → `students` (active students; this year's sections) | Real |
| Attendance today, "N sections not marked" | `…/school` → `attendance` (present ÷ strength over the registers and head counts in) | Real |
| Staff present | `…/school` → `staff` (today's staff days); "—" until anyone's day is recorded | Real |
| Collected today, this month | `GET /fees/summary` (Prompt 20; receipts that stand) | Real |
| Outstanding, students | `GET /fees/summary` (the ledger; needs `fee_dues`) | Real |
| Syllabus actual / expected | `…/school` → `syllabus` (average of the plans) | Real |
| Attendance by class | `GET /attendance/overview` (Prompt 14) | Real |
| Needs attention (5 alerts) | `…/school` → `alerts` | Real |
| Fee collection, last 30 days | `GET /fees/summary` → `daily` | Real |
| Syllabus behind schedule | `GET /syllabus/plans` (Prompt 24) | Real |
| Recent circulars | `GET /circulars` (Prompt 22) | Real |
| Admissions this week | mock funnel | Demo only (v1.1 module) |
| Setup banner | `GET /setup` (Prompt 8) | Real |

**Principal Today (`/staff`)**

| Tile / widget | Source | State |
| --- | --- | --- |
| Student attendance, staff attendance, syllabus | `GET /dashboard/school` | Real |
| Collected today, outstanding | `GET /fees/summary` | Real |
| Needs your attention | `…/school` → `alerts` (worded in en/hi/kn from the server's numbers) | Real |
| Waiting for you: marks to approve, exams to publish | the exams cache (Prompt 26) | Real |
| Waiting for you: staff leave, claims | the HR cache (Prompt 28) | Real |
| Ask AI box and quick action | mock copilot | Demo only (v1.1; hidden when the module is off) |
| Greeting, date | the school's clock and day | Real |

**Principal Academics / People / Money**

| Figure | Source | State |
| --- | --- | --- |
| Syllabus table, chapters, nudge | `GET /syllabus/plans` | Real |
| Exams: cards, marks-entry progress | `GET /exams` | Real |
| Exams: class averages, toppers, subject averages | the published exam's analysis (Prompt 26) | Real; "No analysis for this exam yet" until loaded |
| People: students list, "N students and M teachers" | `GET /students`, `…/dashboard/school` | Real |
| People: attendance %, fee status, Below 75%, Fee pending | `GET /dashboard/students` | Real ("—" where there is no figure) |
| People: today, Absent today | `GET /attendance/overview` | Real |
| People → profile: month, calendar, fees card | the student's days and fee account | Real |
| People → profile: remarks | mock | Demo only (teacher remarks have no API yet) |
| Staff: today's check-in, attendance % | `GET /attendance/staff-days`, `GET /dashboard/staff` | Real |
| Staff: periods a week | `GET /timetable` | Real |
| Staff: leave balance, leave requests, approve / reject | `GET /hr/leave…` (Prompt 28) | Real |
| Money: tiles, overdue by class, defaulters, reminders | Prompt 20's fee endpoints | Real; collection % is "—" until a fee has fallen due |
| Money: "Due <date>" column | the school calendar's next fee-due event (`GET /calendar`) | Real |
| Money: expenses this month | mock | Demo only; a real school gets "Expenses are not on School OS yet" |

**Teacher Today (`/staff`)**

| Tile / widget | Source | State |
| --- | --- | --- |
| Check-in card | `GET /attendance/staff-days/me` | Real |
| My classes | her class-subjects in the timetable (`GET /timetable/me`) | Real |
| Students | her own class's roster (`GET /students`, scoped) | Real |
| Syllabus %, pending marks | her plans and papers | Real |
| Timeline, "Now", lunch | her lessons, the school's bell schedule, the school's clock | Real |
| Reminders: unmarked periods, stale syllabus, parent messages | registers, plans, threads | Real |
| Reminder: approved leave coming up | her own leave (Prompt 28) | Real |
| This week | `GET /calendar`, from the school's day | Real |

**Parent Home (`/parent`)**

| Tile / widget | Source | State |
| --- | --- | --- |
| Attendance %, today's row | the child's days (`GET /attendance/students/:id/days`) | Real ("—" before any register) |
| Fees due, Pay | the child's account | Real |
| Bus tile and panel | mock route | Demo only (v1.1; hidden when Operations is off) |
| This week strip | `GET /calendar`, from the school's day | Real |
| Feed: homework, notice | homework and the inbox, dated by the school's day | Real |
| Feed: monthly progress report | mock | Demo only (no backend prompt owns monthly reports) |
| Latest marks | the child's latest published result (Prompt 26) | Real |

**Reports library and viewer (`/admin/reports`)**

| Report | Source | State | Export |
| --- | --- | --- | --- |
| Attendance register | `GET /attendance/overview` | Real | CSV, `POST /reports/exports` |
| Below-threshold students | `GET /reports/below-threshold` | Real | CSV |
| Missing student data (APAAR) | `GET /reports/data-gaps` | Real | CSV |
| Fee collection | `GET /fees/summary` | Real | CSV, `POST /fees/exports` (`collections_by_day`) |
| Outstanding by class | `GET /fees/reports/outstanding` | Real | CSV (`outstanding`) |
| Concession register | `GET /fees/concessions` | Real | CSV (`concessions`; the whole register only) |
| Defaulters | `GET /fees/defaulters` | Real | CSV (`defaulters`, with the list's filters) |
| Syllabus pacing | `GET /syllabus/plans` | Real | CSV |
| Exam analysis | the published exam's analysis (Prompt 26) | Real | none yet |
| Payroll register | the payroll API (Prompt 29) | Live: the same rows as HR → Payroll run | — |
| Admissions funnel, transport roster, library overdue | mock | Demo only; "Coming in v1.1" | — |
| Compliance: six filings' checks | `GET /compliance` | Real; RTE, payroll and audited accounts say they aren't on School OS | — |
| Compliance: "Generate" file, due dates | mock | Demo only (dev switcher) | — |
| "Schedule email" | mock store | Demo only (no scheduled emails yet) | — |
| "Export Excel" / "Export PDF" | mock toasts | Dev switcher only | — |

**Shell**

| Item | Source | State |
| --- | --- | --- |
| Top bar date | the school's day | Real |
| Global search | the API's students and staff loaded this session | Real (receipts aren't searchable for a real school yet) |
| Academic-year select | `GET /academic-years` (Prompt 34): the school's own years, with their state in words | Real |
| School logo | mock profile | Open: still the demo's (not a figure; listed for the shell's own prompt) |

Known gaps after Prompt 27: the dashboards' figures (not the fee tiles) can be up to 60 seconds old when the change
came through the other API server, a job or a gateway webhook (the school's own writes to attendance, fees, people,
syllabus, the calendar or the timetable through the same server show at once); a teacher's own attendance on
`/staff/me` has no API figure yet (a real school prints "—"; the demo school still prints the mock's); Teacher
Today's lunch row is the longest gap in the school's bell schedule, not the timetable's own lunch setting; the admin
dashboard still waits on `GET /fees/summary`, which answers 404 for a school with no current academic year; a
student's attendance % is counted from the school's academic year on the server and from 1 April by the parent's own
screens (the same day for every April–March school); exam analysis has no export; a real school's admin staff list still prints a section's id where it has not
loaded that section's name; teacher remarks, monthly progress reports and scheduled report emails have no API; payroll figures wait for Prompts 29–30; the academic-year select and logo in the top bar are still
the demo's.

## Payroll runs and payslips (Prompt 29)

`src/data/payroll/*` and `src/store/payrollCache.ts`, on the contract in `shared/payroll.ts` (whose pure rules the app
uses too: `rowColumns`, `resolveStructure` for a structure's preview, `PAYROLL_EXCEPTION_LABEL`, `maskAccount`). Money
arrives as paise and is shown in rupees; days arrive as half days and are shown as days (a loss of pay can be 0.5).

- **No mock payroll in an API session**, the demo included (its structures, bank accounts, July and August are seeded):
  an unloaded or refused screen shows its empty state, never the mock's rows. A dev-switcher session reads the mock
  store as before.
- **Selectors keep their names** and read the payroll cache in an API session: `getPayrollRun`, `getPayrollRows`,
  `payrollTotals` (unchanged), `getPayslipsFor`, `getPayslip`, `getSalaryAssignment`; `getStatutory` follows through
  `getPayrollRows`. New: `getPayrollRuns()` (replaces reading the store's `payrollRuns`), `payrollOpenMonth()` and
  `payrollNextEffective()` (the server's month to run and earliest effective month, in place of `OPEN_MONTH` and
  `NEXT_EFFECTIVE`), `getSalaryTemplates()`, `getSalaryAssignmentCount()`, `getStaffSalary(staffId, 'current' |
  'upcoming')` (a person's `Staff['salary']` from their structure), `previewSalaryFor(templateId, basic, staffId?)`
  and `staffHasBank(staffId, row?)`.
- **Run states:** the app's `PayrollRun.status` is `open` for no run, a draft or a calculated run and `processed` for
  a locked or published one; `payslipsOn` is the publish date; the cached run also carries the API's own status and id.
  A month loads through `GET /payroll/preview?month=`: the dry run for a month not run yet, the stored run otherwise.
- **Loaders:** `usePayrollConsoleLoader` (gates the Payroll and Structures tabs of `/admin/hr`, only for roles that
  may see pay), `usePayrollMonthStatus`, `usePayrollStatus`, `useSalarySetupStatus`, `useMyPayslipsLoader`
  (`/staff/me`), `useStaffPayrollStatus` (the staff profile's Payroll tab), `usePayslipLoader` (the print page). A 403
  loads as empty or refused. Query keys sit under `['payroll', ...]`.
- **Actions** (`usePayrollActions`): `previewPayroll` (start the month's run and calculate it: the dialog then shows
  the stored totals), `lockPayroll` (sends the totals the dialog showed; a 409 `stale`, `changed` or `blocked` shows
  the server's message and reloads), `markPayslipsGenerated` (publish; also invalidates `['hr']`, since the month's
  claims are now paid), `discardPayroll`, `downloadBankSheet` (POST through `postForFile`), `assignSalaryTemplate`,
  `scheduleSalaryChange`, `saveBankAccount` and `revealBankAccount`. A bank account number is never put in a store or
  a cache: a saved one goes only to the server, a revealed one stays in the panel's state until it closes.
- **Screens:** the row panel (`PayrollRowPanel`) shows the payslip's real lines, the loss-of-pay days, the exceptions
  with their detail and, for `payroll.manage`, the bank account (masked, "Show number", edit). "Export to Tally" is
  hidden in an API session (Prompt 30). "Download payslip" and Me → Payslips' "Download" open the print page with
  `?print=1`. The principal's Money shows the latest locked run's total when the role may see pay.
- **Permissions in the UI:** `useCan('payroll.manage' | 'payroll.lock' | 'payroll.export')` for the buttons, and
  `canSeeSalaries` (the salaries field rule) for the tabs themselves.

Known gaps after Prompt 29: loans and adjustments have no screen (API only: `POST /payroll/loans`,
`POST /payroll/adjustments`); a person's basic pay and monthly TDS can't be edited from the app (the assign flow
changes the template and the month; the API takes both); the bank sheet's toast counts from the cached rows (the
export's own `x-export-*` headers aren't read); the print page's letterhead is still the store's school profile; the
Statutory tab is Prompt 30's (a real school sees "Not available yet").

## Student lifecycle and year rollover (Prompt 34)

`src/data/years/*`, `src/data/lifecycle/*` and `src/data/rollover/*`, on the contracts in `shared/rollover.ts` and
`shared/student-lifecycle.ts` (whose pure rules the app uses too: `withdrawalDateProblem`, `WITHDRAWAL_REASON_LABEL`,
`confirmationPhrase`). These are new screens with no mock behind them, so there are no `'@/mock'` selectors and no
zustand cache of their own: the API's answers stay in the query cache as they came, and pure helpers
(`lifecycle/read.ts`, `rollover/read.ts`) word them. Money arrives as paise (`moneyOfPaise`), leave as half days
(`daysOfHalfDays`).

- **The year in view is one header.** The session store holds `viewYear` (null = the school's current year;
  persisted; reset on sign-out, a role switch or another school). `selectYear(label | null)`
  (`src/data/years/select.ts`) stores it, moves the API client's year (`setSelectedYear` in `src/lib/api.ts`) and
  calls `reloadAllData()` (`src/data/queryClient.ts`): every module cache is reset and every query on screen is asked
  again (`resetQueries`, not `clear`: the page stays mounted and goes back to its loading state). From then on **every**
  call carries `X-Academic-Year`, so each module's loaders, selectors and screens answer for that year without
  knowing about it. `installYearHeader()` (from `main.tsx`) keeps the client in step with the session after a reload.
- **Calls that are about the school, not one of its years, opt out** with the request option `currentYear: true`:
  `GET /me`, `GET /school`, `GET /academic-years`, every `/rollover` call, and the offline attendance queue's resend
  (a register saved on the phone belongs to the current year whatever year is in view when the connection returns).
  A new module's call that must never follow the year select does the same.
- **Other years are the office's.** For roles other than admin, principal and accountant the API lists only the
  current year (the top bar then shows it as plain text, with no menu) and answers 403 to another year's header. A
  stored choice that isn't in the list falls back to the current year; a 403 or 404 on any load while another year is
  in view asks for the list again (`installYearHeader`), so a stale choice can't leave every screen in error.
- **A year that has not started takes only its setup**: any other write answers `409 conflict` with
  `details.reason === 'year_not_started'` and a sentence, shown by the same error toasts. The student profile doesn't offer
  Withdraw, Reinstate or Issue certificate while such a year is in view. A student's events arrive newest recorded
  first: `certificateForLeaving` takes the first leaving in that order and nothing re-sorts them; `currentEnrolment`
  takes the active place that has begun by the school's day (not next year's).
- **An enrolment's `endsOn` is exclusive** (the first day off the register): the profile prints the day before
  (`lastDayOf`), and "Present" for an open place. A certificate of the present leaving is the one whose `eventId` is
  the latest leaving event's (`certificateForLeaving`). The wizard takes classes from the plan rows' `fromClassName`
  / `toClassName` (`targetClassName`), never from a label.
- **Write controls follow the year in view** (`src/data/years/mode.ts`): `useViewYear()` / `useViewYearMode()`
  (`current`, `archived` for an archived or past year or a stored choice not confirmed yet, `upcoming`; a mock session
  is always `current`), `useYearIsArchived()`, `useYearNotStarted()`, and `useYearWriteBlock(kind)` →
  `{ blocked, reason }` (`kind` `setup` is what a year that has not started still takes: admissions and students'
  classes, the timetable, fee structures, holidays, the calendar; `operation`, the default, is everything else).
  Screens put `|| lock.blocked` on the control and `<YearLockHint lock={lock} />` beside it (a disabled button shows
  no tooltip). Wired so far: the fee counter (collect, refund, cancel receipt, close day, bank deposit), attendance
  (the teacher's register and its corrections, the console register and head counts), marks entry and the exam cell
  (moderation, Approve all, Publish), students (add, import, edit, withdraw, reinstate, certificate), the timetable
  (cell edits, auto-fill, copy) and substitutions, homework and syllabus progress, circular compose, staff leave
  (apply, cancel, HR's decisions), claims, payroll and the principal's "Waiting for you". `YearBanner` says "you can
  look, not change" with a Read only pill and the switch back. A new screen with writes uses the same hook.
- **The API stays the guard.** A write in an archived year answers `409 year_archived` with the server's sentence,
  which reaches the screen through the action's own error toast (`actionErrorMessage`), for any control a screen
  hasn't wired to `useYearWriteBlock` yet.
- **Loaders:** `useAcademicYears()` (the top bar's select and `YearBanner`; a stored year the school doesn't have, or
  that has become the current one, falls back to the current year once the list answers; the list is kept out of
  `reloadAllData`, so the select doesn't blink), `useStudentLifecycle(appId)` (`{ data, loading, failed, retry }`, not
  a gate: the admin profile's status pill, actions and History fill in), `useCertificateLoader(id)` (gates
  `/print/certificate/:id`), `useRolloverStatusLoader()` (gates the wizard) and `useRolloverPlan(enabled)` (the dry
  run, read again at every opening; `409 not_prepared` loads as no plan). A 403 or 404 loads as nothing. Query keys:
  `['years', ...]`, `['lifecycle', ...]`, `['rollover', ...]`.
- **Actions:** `useLifecycleActions()`: `withdrawStudent` (optionally with the transfer certificate in the same
  write), `reinstateStudent`, `issueTransferCertificate`. Each puts the student the API answers with into the people
  cache and invalidates the students list, the student's file and history, and the figures that count enrolled
  students (fees, dashboards, attendance). `duesRefusal(error)` reads the "fees are still due" refusal (nothing was
  written; the form shows the amount and an "issue anyway" tick). `useRolloverActions()`: `prepare`,
  `copyFeeStructures`, `saveDecisions` (500 a call) and `commit`, which ends like a session change: back to the
  current year, both caches emptied, the years asked for again. `commitRefusal(error)` reads `plan_changed`,
  `rollover_blocked` and a wrong confirmation. In a mock session all of them refuse and nothing is fetched.
- **Idempotency keys:** one per opening of a form, sent again only when no answer came (`isRetryableWrite` in
  `src/lib/api.ts`), and replaced after any final answer, because the next attempt is a different request (a ticked
  "issue even though fees are due", a plan that was reloaded). The commit dialog's "Try again" after a lost answer
  sends the same key, so the rollover can't run twice.
- **Students who have left** (withdrawn, graduated) aren't in the school's students list. The people cache keeps them
  in `students` but out of `studentOrder` (`StudentCore.status`; `Student.status` on the app's type), so
  `getAllStudents()` never lists them and `getStudent(id)` still finds them. `loadFormerStudents()`
  (`GET /students?status=withdrawn|graduated`) fills them in for the students list's "Former students" panel and for
  a profile whose id the list doesn't know. In an archived year the API's own list names them with the class they
  ended the year in, and they are listed like anyone.
- **Screens:** the admin student profile (status pill, Withdraw / Reinstate / Issue or Print transfer certificate in
  the header, a History section under the Overview tab, the Certificates tab on the API's certificates);
  `/print/certificate/:id` prints the certificate's frozen `data` only; `/admin/rollover` (and `/staff/rollover`,
  read-only, for the principal) is the wizard, reached from Settings → Data and from the principal's People.
- **Permissions in the UI:** `useCan('students.lifecycle.manage' | 'students.certificates.view' |
  'students.certificates.issue' | 'rollover.view' | 'rollover.manage' | 'rollover.commit')`.

Known gaps after Prompt 34: the mock's bonafide, study and conduct certificates have no API and aren't offered in a
signed-in session (the demo school included); a student who has left shows "—"
for class and roll, and the profile's other tabs show what the current year has for them (usually nothing); the
wizard is English for the principal too (a console tool, read-only for her); screens don't disable their write
buttons in an archived year (the banner and the API's refusal say it); the year select is hidden on phones (the
banner's "Back to …" is there on every width); the top bar's logo is still the demo's.
