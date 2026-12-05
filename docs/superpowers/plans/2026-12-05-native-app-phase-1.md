# Native app, Phase 1 (Parent app): Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the native parent app on the Phase 0 foundation, covering home, attendance and leave, fees with online
payment, inbox, learning, and privacy. Opening a notification takes the parent to its screen. The app then replaces
the TWA for everyone through the existing Play listing.

**Architecture:**
- The parent screens live under `apps/mobile/app/(parent)/` as Expo Router tabs.
- Each screen reads through small TanStack Query hooks in `apps/mobile/src/data/`. These hooks call typed endpoint
  factories that move from `src/data/*/api.ts` into `shared/api/endpoints/`, so web and app call the API the same way.
- The app keys everything by API ids. The web's mock-shaped normalizers and caches are not reused.
- Business rules come from `shared/*` (fees, attendance, grades, format, notifications).
- Online payment is confirmed only by the server (gateway webhook or reconcile). The app starts the checkout, sends
  the return if it has one, then polls the order.

**Tech Stack:**
- Expo SDK 58 / React Native 0.88, Expo Router tabs, TanStack Query 5 (persisted), Zustand.
- `expo-web-browser`, for attachments and the simulated gateway.
- `react-native-razorpay`, the Razorpay checkout. Pin the version, with an Expo config plugin, after the compatibility
  check in Task F1.

**Spec:** `docs/superpowers/specs/2026-12-05-native-app-design.md`. Read the sections "Screens", "Offline and weak
networks", "Push" and "Release and moving users over".

**Builds on:**
- Phase 0 (`docs/superpowers/plans/2026-12-05-native-app-phase-0.md`), already merged.
- `apps/mobile/src/api/client.ts` (`api`, `publicApi`, `appApi`), `src/session.ts`, `src/i18n.ts` (`useT`),
  `src/store/prefs.ts`, `src/ui` (`Button`, `Card`, `EmptyState`, `ListRow`, `Screen`, `Sheet`, `Tabs`, `Text`,
  `TextField`, `useToast`), `src/theme.ts`, `src/push.ts`, and `useMe()` in `app/(parent)/index.tsx`.

## Global Constraints

- **Same content and rules as the web.** Behaviour, wording and rules come from the web screens and `shared/`.
  Translations use the existing namespaces: `parentCore`, `parentInbox`, `parentLearn`, `privacy`, `common`. Add new
  keys in en, hi and kn together. `npm test`'s locale-parity test must stay green.
- **Phone sizes only, Android first.** Nothing may block iOS later: no Android-only API without a platform check.
- **No mock data in the app.** Web features that are still mock-only are left out of Phase 1 (Ruling R1 below).
- **Money:**
  - Integer paise, formatted with `formatINR`/`rupeesOfPaise` from `shared/`.
  - The app never marks a payment as paid itself. "Paid" appears only after `GET /v1/fees/online/orders/:id` answers
    `paid`.
  - Every write carries an Idempotency-Key, and a retry reuses it.
- **Offline:** the persisted cache shows the last data with "Updated <time>". Writes that need the network (leave,
  messages, queries, PTM booking, payment, privacy) say so plainly.
- **Push payload and links:** a notification's `link` is an app path (`isAppPath`). The app maps it to a native route
  with `routeForLink` (Task P3). An unknown link opens Home.
- **Children:** the selected child comes from `GET /v1/me` `children[]`. The selection is kept in prefs; if it isn't
  one of the parent's children, the first child is used. A deep link's `child=` selects that child, but only when it
  is one of theirs.
- **Repo rules (CLAUDE.md):** TDD for rules; no `any`; new packages pinned, with a stated reason; review before merge;
  no push, production apply or Play release without the owner's OK.

**Ruling R1 (main session, 5 Dec 2026).** The web's Bus panel, the monthly progress "Reports" tab and the photo
Gallery albums still read mock data with no API. Phase 1 leaves them out of the app: no tab and no placeholder. They
come back when their APIs exist (transport is v1.1). Report cards for published exams are covered by Marks. Cost if
wrong: three small screens are added later.

**Ruling R2.** The simulated gateway (staging) opens in an in-app browser. Razorpay (production) uses the native
SDK. In both cases the app's source of truth is the order's status from the server, so no return-URL handling is
needed in the app.

## Review Focus

1. **The payment result is ambiguous.** The gateway sheet is closed, the app is killed mid-payment, or the network
   drops after the money left. Expected: on reopening Fees, an order still `created` or `processing` shows "Checking
   your payment…" and keeps polling, and it never shows "failed" until the server says `failed` or `expired`.
   - Task F2 test `resumes polling an open order after restart`.
2. **A deep link names a child who isn't the parent's,** or a link has bad parameters. Expected: Home opens, the
   selection doesn't change, and nothing crashes.
   - Task P3 tests `ignores child not in children`, `unknown link opens home`.
3. **Parents with two or more children, including across sections.** Every screen must follow the selected child, and
   cached data for child A must never show under child B.
   - Task P2 test `query keys include child id`; each lane asserts that its keys include `childId`.
4. **A write is sent twice** (double tap, or a retry after a timeout): leave, message, query, PTM booking, fee order.
   Expected: one record. The same Idempotency-Key is reused within an action, and the button is disabled while
   pending.
   - Tests in A2, C2, C3, C4 and F2: `double tap sends one request`.
5. **Long content and Kannada/Hindi text** (long circular titles, chat messages up to `MAX_MESSAGE_LENGTH=2000`, long
   names) must wrap rather than clip or overflow.
   - Each lane's screen test renders the longest fixture in `kn` and asserts that no `numberOfLines` truncation hides
     an action.

---

## Lanes and order

| Wave | Lanes, in parallel | Depends on |
|---|---|---|
| 1 | **P (shell):** P1 → P2 → P3 | Phase 0 |
| 2 | **A** Home + attendance + leave · **F** Fees + payments · **C** Inbox · **L** Learning · **V** Privacy + consent + settings | P merged |
| 3 | **R** Release: R1 → R2 → R3 (needs the owner) | all of wave 2 merged and on staging |

- Worktrees: `../zocampus-wt/native-p1-<lane>` on branch `be/app/native-p1-<lane>`.
- Each lane owns its own files under `apps/mobile/app/(parent)/<area>/` and `apps/mobile/src/data/<area>.ts`.
- Shared files touched by several lanes:
  - `shared/locales/*/*.ts`: each lane only adds keys under its own prefix.
  - The parent tab layout belongs to P only.
- At merge, the main session resolves `package-lock.json` by taking the incoming branch and running `npm install`.

---

## Lane P: Parent shell

### Task P1: Endpoint factories move into `shared/api/endpoints`

**Files:**
- Move to `shared/api/endpoints/{office,comms,fees,learning,threads,exams,timetable,notifications,people}.ts`:
  `src/data/attendance/office-api.ts` (or wherever `createOfficeApi` lives), `src/data/comms/api.ts`,
  `src/data/fees/api.ts`, `src/data/learning/api.ts`, `src/data/threads/api.ts`, `src/data/exams/api.ts`,
  `src/data/timetable/api.ts`, `src/data/notifications/api.ts`, and `peopleApi`.
- Move `src/lib/privacyApi.ts` to `shared/api/endpoints/privacy.ts` as a `createPrivacyApi(client)` factory.
- Each old path re-exports from its new home, so the web's imports don't change.
- Test: `shared/__tests__/endpoints.test.ts`

**Interfaces:**
- Produces: `createXApi(client: ApiCore)` for each module, with the same method names and signatures as today.
  - `ApiCore` is the type `createApiCore` returns, exported from `shared/api/client.ts` if it isn't already.
  - The web keeps its singletons (`officeApi`, …) in `src/data/*`.
- Rule: a factory moves only if its request and response types are in `shared/`. Any type still under `src/` or
  `@/mock` moves into the matching `shared/<module>.ts`. A factory that would need a mock type stays on the web; the
  app then writes its own thin wrapper and the report lists it.

- [ ] **Step 1: Write the failing test.**
  - `each endpoint factory calls the documented path`: use a fake core that records `(method, path, body, options)`.
  - Assert at least these calls:
    - `office.studentDays('s1','2026-04-01','2026-12-05')` → `GET /v1/attendance/students/s1/days` with
      `query {from,to}`
    - `office.applyLeave({...})` → `POST /v1/attendance/leave`
    - `fees.account('s1')` → `GET /v1/fees/accounts/s1`
    - `fees.createOnlineOrder({studentId,amountPaise})` → `POST /v1/fees/online/orders`
    - `comms.inbox()` → `GET /v1/circulars/inbox`
    - `learning.childHomework('s1')` → `GET /v1/homework/child/s1`
    - `threads.threads()` → `GET /v1/threads`
    - `exams.studentResults('s1')` → `GET /v1/students/s1/results`
    - `timetable.section('sec',…)` → `GET /v1/timetable/sections/sec`
    - `privacy.me()` → `GET /v1/privacy/me`
  - Use the factories' real method names; read them first.
- [ ] **Step 2: Run.** Command: `npx vitest run shared/__tests__/endpoints.test.ts`. Expected: FAIL (modules missing).
- [ ] **Step 3: Move the factories and types, and add the re-exports.** The purity test must still pass: no `@/`
  imports under `shared/`.
- [ ] **Step 4: Verify.** Command: `npm run typecheck && npm test && npm run build`. Expected: PASS, with web behaviour
  unchanged.
- [ ] **Step 5: Commit:** `git commit -m "Endpoint factories move into shared/api/endpoints (web unchanged)"`.

### Task P2: Parent tabs, the children list and the selected child

**Files:**
- Create: `apps/mobile/app/(parent)/_layout.tsx` (replace the Stack with Tabs), and the tab routes as placeholders the
  lanes fill:
  - `(parent)/index.tsx` (Home)
  - `(parent)/attendance/index.tsx`
  - `(parent)/fees/index.tsx`
  - `(parent)/inbox/index.tsx`
  - `(parent)/learning/index.tsx`
  - `(parent)/more/index.tsx` (Privacy, language, sign out)
- Create: `apps/mobile/src/data/client.ts`, `apps/mobile/src/data/children.ts`, `apps/mobile/src/components/ChildSwitcher.tsx`, `apps/mobile/src/components/UpdatedAt.tsx`, `apps/mobile/src/components/Loadable.tsx`
- Modify: `apps/mobile/src/store/prefs.ts` (add `selectedChildId: string | null` and `setSelectedChildId`)
- Test: `apps/mobile/__tests__/children.test.tsx`, `apps/mobile/__tests__/parent-tabs.test.tsx`

**Interfaces:**
- Produces:
  - `src/data/client.ts`: one instance per factory, all built on the app's `api`, e.g. `officeApi`, `feesApi`,
    `commsApi`, `learningApi`, `threadsApi`, `examsApi`, `timetableApi`, `privacyApi`, `notificationsApi`.
  - `useChildren(): { children: { id: string; name: string; admissionNo: string; sectionId: string | null; sectionLabel: string | null }[]; status: 'loading'|'ready'|'error'; retry(): void }`
    - It joins `GET /v1/me` `children` with `GET /v1/students`, to get section ids from the enrolment.
    - Query keys: `['me']` and `['students','children']`.
  - `useSelectedChild(): { child: Child | null; select(id: string): void }`. It falls back to the first child when the
    saved id isn't in `children`.
  - `childKey(childId: string, ...rest: string[]): readonly string[]`: the query-key prefix every child-scoped query
    must start with: `['child', childId, ...rest]`.
  - `<UpdatedAt at={number} />` shows "Updated 10:42" from the query's `dataUpdatedAt`, with time formatted by
    `formatTime`.
  - `<Loadable status error retry>` renders the loading skeleton, the error with "Try again", or its children.
  - `ChildSwitcher`: a header control, shown only when there is more than one child. It opens a `Sheet` listing the
    children.
- Tabs: Home, Attendance, Fees, Inbox, Learning, More, each with a lucide icon. Inbox shows an unread badge from
  `notificationsApi.unreadCount` (refetched every 60 s while the app is foregrounded).

- [ ] **Step 1: Write failing tests.**
  - `selected child falls back to first when saved id is not a child`.
  - `query keys include child id`: assert `childKey('c1','fees')` deep-equals `['child','c1','fees']`.
  - `switcher hidden with one child, lists all with two`.
  - `tabs render six routes for a parent`.
  - `UpdatedAt shows formatted time`.
- [ ] **Step 2: Run** `npm run mobile:test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify.** Command: `npm run mobile:test && npm run mobile:typecheck`. Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -m "Parent tabs, children and selected child"`.

### Task P3: Notification and deep-link routing

**Files:**
- Create: `apps/mobile/src/links.ts`, `apps/mobile/__tests__/links.test.ts`
- Modify:
  - `apps/mobile/app/_layout.tsx`: handle notification taps (`Notifications.addNotificationResponseReceivedListener`,
    and `getLastNotificationResponseAsync` for a cold start).
  - `apps/mobile/src/push.ts`: re-register when the FCM token changes (`addPushTokenListener`). This fixes the Phase 0
    known gap.

**Interfaces:**
- Produces: `routeForLink(link: string, children: readonly { id: string }[]): { pathname: string; params: Record<string,string>; childId?: string }`.
  - `/parent/inbox?tab=circulars&id=X` → `{ pathname: '/(parent)/inbox', params: { tab: 'circulars', id: 'X' } }`
  - `/parent/inbox?tab=messages` → inbox, `tab` `messages`
  - `/parent/attendance?child=S` → attendance, `childId` `S`
  - `/parent/fees?child=S` → fees, `childId` `S`
  - `/parent/learning?tab=homework&child=S&hw=H` → learning, `params {tab:'homework', hw:'H'}`, `childId` `S`
  - `/parent/learning?tab=marks&child=S&exam=E` → learning, `params {tab:'marks', exam:'E'}`, `childId` `S`
  - Anything else, `isAppPath(link) === false`, or a `child` not among `children` (in which case `childId` is omitted)
    → `{ pathname: '/(parent)', params: {} }`.

- [ ] **Step 1: Write failing tests** covering each mapping above, plus:
  - `ignores child not in children`.
  - `unknown link opens home`.
  - `rejects absolute and protocol links`: `https://evil`, `//x` and `javascript:` all route to home.
  - `token refresh re-registers device`: a mocked `addPushTokenListener` fires and `PUT /v1/push/devices` is called
    with the new token.
- [ ] **Step 2: Run** `npm run mobile:test`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - It uses `isAppPath` from `@shared/notifications`.
  - On a tap: wait for the session to be ready, select `childId` if present, then `router.push`.
- [ ] **Step 4: Verify** with `npm run mobile:test && npm run mobile:typecheck`. Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -m "Notification taps open the right parent screen; push token refresh"`.

---

## Lane A: Home, attendance, leave

### Task A1: Home

**Files:** `apps/mobile/app/(parent)/index.tsx`, `apps/mobile/src/data/home.ts`, `apps/mobile/__tests__/home.test.tsx`

**Interfaces:**
- Consumes `useSelectedChild`, `childKey`, and `officeApi`, `feesApi`, `commsApi`, `learningApi`, `examsApi` from P.
- The web's ParentHome content, natively:
  - A child card.
  - Today's attendance, from `days` for today (`today` comes from `/me`).
  - Fees due and the next due date, with a Pay button that opens Fees.
  - The latest homework.
  - The latest unread circular.
  - This week's calendar, from `GET /v1/calendar` with the week range.
  - The latest marks.
- When today is absent with no leave, show "Apply leave", which opens A2's sheet.

- [ ] **Step 1: Write failing tests:**
  - `shows today absent with apply leave action`.
  - `shows fees due with pay button routing to fees`.
  - `empty states when no homework or circulars`.
  - `follows selected child`: switching child changes the rendered name and the query keys.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run mobile:test`. Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -m "Parent home"`.

### Task A2: Attendance calendar and apply leave

**Files:** `apps/mobile/app/(parent)/attendance/index.tsx`, `apps/mobile/src/data/attendance.ts`, `apps/mobile/src/components/MonthCalendar.tsx`, `apps/mobile/src/components/ApplyLeaveSheet.tsx`, `apps/mobile/__tests__/attendance.test.tsx`

**Interfaces:**
- Reads:
  - `GET /v1/attendance/students/:id/days?from&to`, with `from` = the academic year start from `yearStartOf`
    (move it to `shared/attendance-office.ts` if it's web-only).
  - `GET /v1/attendance/leave?studentId`, all pages.
- The calendar is a month grid, Monday first. Day dot colours match the web's `DAY_META`. A month picker covers April
  to the current month. Tapping a day shows its detail.
- The summary shows month % and term % via `attendancePercent`, with the same status bands as the web (≥90 good,
  75–90 warn, <75 bad).
- Writes: `POST /v1/attendance/leave` `{studentId, from, to, reason, note?}`.
  - Reasons are Sick, Family function, Travel, Other. They're stored in English and labelled with `useT`.
  - Dates are validated with `leaveDatesProblem`.

- [ ] **Step 1: Write failing tests:**
  - `month grid starts Monday and marks absent days red`.
  - `approved leave shows as leave, not absent` (via `leaveCovers`).
  - `apply leave validates dates with leaveDatesProblem`.
  - `double tap sends one request`.
  - `new leave appears as waiting for class teacher`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -m "Parent attendance and leave"`.

---

## Lane F: Fees and online payment

### Task F1: Fee account screen

**Files:** `apps/mobile/app/(parent)/fees/index.tsx`, `apps/mobile/src/data/fees.ts`, `apps/mobile/__tests__/fees.test.tsx`

**Interfaces:**
- Reads `GET /v1/fees/accounts/:studentId` and `GET /v1/fees/online/config`.
- Summary: annual, paid and due, with a progress bar. Next due shows a warn pill within 7 days and bad when overdue.
- Instalments use `instalmentRemaining`. Payment history comes from the account.
- A receipt row opens `GET /v1/fees/receipts/:id` in a `Sheet` (a receipt view, not a print).
- If the config says `enabled: false`, show the web's "pay at the counter" text instead of the Pay button.
- **Compatibility check (do first; record it in the report):** confirm that `react-native-razorpay`'s latest release
  builds with Expo SDK 58 / RN 0.88 under the new architecture. Use an Expo config plugin, or a local plugin if
  needed. If it doesn't build, stop and report BLOCKED with the error. The fallback (Razorpay Standard Checkout in a
  WebView) is the main session's call.

- [ ] **Step 1: Write failing tests:**
  - `due within 7 days shows warn pill`.
  - `overdue shows bad pill`.
  - `pay hidden and counter text shown when online disabled`.
  - `amounts formatted in lakh grouping` (₹6,20,000).
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit:** `git commit -m "Parent fees screen"`.

### Task F2: Pay online

**Files:** `apps/mobile/src/components/PayFeesSheet.tsx`, `apps/mobile/src/data/pay.ts`, `apps/mobile/src/payments/razorpay.ts`, `apps/mobile/src/payments/simulated.ts`, `apps/mobile/__tests__/pay.test.tsx`

**Interfaces:**
- `startPayment(input: { studentId: string; amountPaise: number }): Promise<{ orderId: string }>`.
  - It calls `POST /v1/fees/online/orders` with one Idempotency-Key per attempt, and remembers `{orderId, studentId}`
    in prefs as `openOrder`.
  - It then opens the checkout:
    - **Razorpay:** `RazorpayCheckout.open({ key: keyId, order_id: providerOrderId, amount: amountPaise, currency: 'INR', name, description })`. On success it sends `POST /v1/fees/online/orders/:id/return {providerPaymentId, signature}` with up to `RETURN_ATTEMPTS=3`, `RETURN_RETRY_MS=800`; a 4xx other than 429 is final. On dismiss, it goes to polling.
    - **Simulated:** `WebBrowser.openBrowserAsync(<staging web origin> + checkout.url)`. The origin is
      `https://<school>.staging.zocampus.in` for staging, from `schoolWebAddress`. When the browser closes, it goes to
      polling.
- `useOrderStatus(orderId)` polls `GET /v1/fees/online/orders/:id` every 2 s.
  - It shows "slow" after 60 s.
  - It treats `failed`/`expired` as final only from the server.
  - On `paid` it shows the receipt number, invalidates the account query and clears `openOrder`.
  - It stops polling on any final status.
- The amount input allows any amount from `MIN_ONLINE_PAISE` up to the total due. The default is the next instalment's
  remaining amount.
- When Fees opens with an `openOrder` in prefs, it resumes polling that order.

- [ ] **Step 1: Write failing tests** (mock both checkouts):
  - `creates order then opens razorpay with order id and key`.
  - `sends return then polls to paid and shows receipt`.
  - `never shows paid before server says paid`: the checkout resolves successfully while the server says
    `processing`, so the UI shows processing.
  - `resumes polling an open order after restart`.
  - `amount below MIN_ONLINE_PAISE refused`.
  - `double tap sends one request`.
  - `simulated opens in-app browser at the school web origin`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Add `react-native-razorpay` (pinned; reason: Razorpay's official checkout SDK) with its
  config plugin. The local Android build (`apps/mobile/scripts/build-android-local.sh`) must still succeed; run it.
- [ ] **Step 4: Verify.** Command: `npm run mobile:test && npm run mobile:typecheck`, and the local staging build.
  Expected: PASS and an APK.
- [ ] **Step 5: Commit:** `git commit -m "Pay fees online in the app"`.

---

## Lane C: Inbox

The tabs are Circulars, Messages, Queries and Calendar. There is no Gallery (Ruling R1). Route
`(parent)/inbox/index.tsx` takes a `tab` param, plus `id` for a circular.

### Task C1: Circulars

**Files:** `apps/mobile/app/(parent)/inbox/index.tsx`, `apps/mobile/app/(parent)/inbox/circular/[id].tsx`, `apps/mobile/src/data/inbox.ts`, `apps/mobile/__tests__/circulars.test.tsx`

**Interfaces:**
- Reads `GET /v1/circulars/inbox`, refetched every 60 s while visible.
- Opening a circular calls `POST /v1/circulars/:id/read`, optimistically.
- Attachments: `GET /v1/circulars/:id/attachment` → `{url}` → `WebBrowser.openBrowserAsync(url)`.
- "Translate" and "Show original" work for template-based circulars, as on the web.

- [ ] **Step 1: Write failing tests:**
  - `unread dot clears when opened`.
  - `opening deep link id shows that circular`.
  - `attachment opens browser with fetched url`.
  - `long kannada title wraps`.
- [ ] **Steps 2–5:** run (FAIL), implement, run (PASS), commit
  `git commit -m "Parent circulars"`.

### Task C2: Messages with the class teacher

**Files:** `apps/mobile/app/(parent)/inbox/thread/[id].tsx`, `apps/mobile/src/components/Chat.tsx`, `apps/mobile/__tests__/messages.test.tsx`

**Interfaces:**
- Reads `GET /v1/threads`.
- Sends `POST /v1/threads/messages {studentId, staffId, text}` for a new thread, and `POST /v1/threads/:id/messages
  {text}` otherwise.
- Marks a thread read with `POST /v1/threads/:id/read`.
- Text is limited to `MAX_MESSAGE_LENGTH`.
- Messaging hours follow the web's `canMessageNow` rule. If that rule is web-only, move it to `shared/threads.ts`.
  Outside the hours, show the web's note.

- [ ] **Step 1: Write failing tests:**
  - `sends and appears in thread`.
  - `blocks over 2000 characters`.
  - `outside messaging hours shows note and disables composer`.
  - `double tap sends one request`.
- [ ] **Steps 2–5:** run, implement, run, commit `git commit -m "Parent messages"`.

### Task C3: Queries

**Files:** `apps/mobile/app/(parent)/inbox/query/[id].tsx`, `apps/mobile/__tests__/queries.test.tsx`

**Interfaces:**
- Reads `GET /v1/queries`.
- Writes:
  - `POST /v1/queries {studentId, category, text}`.
  - `POST /v1/queries/:id/messages {text}`.
- Status labels come from `parentInbox`.

- [ ] **Step 1: Write failing tests:**
  - `raise query then it lists first`.
  - `reply appends`.
  - `double tap sends one request`.
- [ ] **Steps 2–5:** run, implement, run, commit `git commit -m "Parent queries"`.

### Task C4: Calendar and PTM booking

**Files:** `apps/mobile/app/(parent)/inbox/calendar.tsx`, `apps/mobile/__tests__/calendar.test.tsx`

**Interfaces:**
- Reads `GET /v1/calendar?from&to` (1 April to 31 March) and `GET /v1/ptm/family`.
- Booking: `POST /v1/ptm/:eventId/bookings {studentId, staffId, time}`. A 409 means the slot was taken: show the
  web's message and refetch.
- Event colours come from the web's `EVENT_STYLE`. Move it to shared if it's web-only.

- [ ] **Step 1: Write failing tests:**
  - `agenda shows events by day`.
  - `booking a free slot shows booked`.
  - `409 shows taken and refreshes`.
  - `double tap sends one request`.
- [ ] **Steps 2–5:** run, implement, run, commit `git commit -m "Parent calendar and PTM booking"`.

---

## Lane L: Learning

The tabs are Homework, Marks and Timetable. There are no monthly Reports (Ruling R1). The route takes `tab`, `hw`
and `exam` params.

### Task L1: Homework

**Files:** `apps/mobile/app/(parent)/learning/index.tsx`, `apps/mobile/src/data/learning.ts`, `apps/mobile/__tests__/homework.test.tsx`

**Interfaces:**
- Reads `GET /v1/homework/child/:studentId`, with cursor paging and infinite scroll.
- `PUT /v1/homework/:id/done {studentId, done}` is optimistic and rolls back on error.
- `POST /v1/homework/:id/seen {studentId}` is sent once per child and homework, the first time it's opened.
- Attachments open through `GET /v1/homework/:id/attachment`.

- [ ] **Step 1: Write failing tests:**
  - `done toggles optimistically and rolls back on error`.
  - `seen sent once`.
  - `deep link hw opens that homework`.
- [ ] **Steps 2–5:** run, implement, run, commit `git commit -m "Parent homework"`.

### Task L2: Marks and Timetable

**Files:** `apps/mobile/app/(parent)/learning/marks.tsx`, `apps/mobile/app/(parent)/learning/timetable.tsx`, `apps/mobile/__tests__/marks.test.tsx`

**Interfaces:**
- Marks:
  - Reads `GET /v1/students/:id/results`.
  - Exam picker. Each subject shows marks, the class average and a grade pill via `cbseGrade`/`gradeVariant`, then
    the total, percentage and rank.
  - The progress chart is a simple native line, or a list if no chart library is added; that's the builder's call,
    with no new chart dependency unless justified.
- Timetable:
  - Reads `GET /v1/timetable/sections/:sectionId?from&to` (this Monday plus 13 days).
  - Shows a day picker and today's periods, with a "Now" marker.

- [ ] **Step 1: Write failing tests:**
  - `grade pill uses cbseGrade`.
  - `deep link exam selects that exam`.
  - `unpublished exam not listed`.
  - `timetable marks current period now`.
- [ ] **Steps 2–5:** run, implement, run, commit `git commit -m "Parent marks and timetable"`.

---

## Lane V: Privacy, consent, settings

### Task V1: Consent gate and privacy screen

**Files:** `apps/mobile/src/components/ConsentGate.tsx`, `apps/mobile/app/(parent)/more/privacy.tsx`, `apps/mobile/app/(parent)/more/index.tsx`, `apps/mobile/src/data/privacy.ts`, `apps/mobile/__tests__/privacy.test.tsx`

**Interfaces:**
- **ConsentGate:** the same rule as the web's parent ConsentGate. It reads `GET /v1/privacy/me`. If the current
  notice (`currentNotice`, `noticeLanguage`) hasn't been answered, it shows the notice and the per-purpose choices
  before any parent tab, and saves them with `PUT /v1/privacy/me/consents {noticeVersion, language, answers}`.
- **Privacy screen:**
  - The consents can be edited.
  - Requests: list (`GET /v1/privacy/me/requests`), raise (`POST`), withdraw (`POST :id/withdraw`) and export link
    (`POST :id/export-link` → open in the browser).
  - The grievance contact comes from `GET /v1/privacy/contact`.
- **More screen:** the parent's name and phone, children, language (`LanguageSwitch`), Privacy, Help (opens the
  school web address `/help`), app version, and Sign out.

- [ ] **Step 1: Write failing tests:**
  - `unanswered notice blocks tabs until saved`.
  - `answered notice passes through`.
  - `raise and withdraw request`.
  - `sign out from more clears session`.
- [ ] **Steps 2–5:** run, implement, run, commit `git commit -m "Parent privacy, consent gate and more"`.

---

## Lane R: Release (main session plus the owner)

### Task R1: Staging end to end

- [ ] Deploy `main` to staging and build the staging APK (`build-android-local.sh staging`, release, arm64).
- [ ] Run these on the owner's phone (owner) and the emulator if available, as the Sharma parent (two children):
  - switch child;
  - attendance month, then apply leave;
  - pay a fee via the simulated gateway to Paid with a receipt;
  - a circular push, tap it, and the circular opens;
  - send a message to the class teacher;
  - book a PTM slot;
  - homework done;
  - marks;
  - timetable;
  - privacy consent;
  - airplane-mode reopen;
  - Hindi and Kannada.
- [ ] Record the results and anything untested on the status board.

### Task R2: Production readiness (needs the owner)

- [ ] **Owner:** create the production Firebase project `ZoCampus` with package `in.zocampus.app`. Store its key as
  base64 at `/school-os/production/app/FCM_SERVICE_ACCOUNT_JSON`. Provide `google-services.json`.
- [ ] Main session:
  - Add production `fcm_project_id`.
  - Plan and show the owner.
  - Apply `APP_API_HOST`, `FCM_PROJECT_ID` and `PUSH_DELIVERY` on production, with the owner's OK, inside the deploy
    window.
  - Deploy production.
  - Smoke-test `https://api.zocampus.in`.
- [ ] **Owner:** confirm the Razorpay keys used by production schools work with the Android SDK. Test with a ₹1
  test-mode order on staging, against Razorpay test keys if the owner connects them.

### Task R3: Play release

- [ ] Build the production AAB:
  - Build with `APP_VARIANT=production` and `versionCode` ≥ 2 (greater than the TWA's 1).
  - **The owner signs it with the upload key** (`CE:BF:50:41:…:56:60`), as for the TWA.
  - The main session prepares an unsigned bundle and the signing command; the keystore never comes into the repo.
- [ ] **Owner:**
  1. Upload to Internal testing and install it from Play.
  2. Run the R1 checks against production with the demo school (production has no parents yet), as far as
     production allows.
  3. Move it to Closed testing with the pilot school.
  4. Then do a staged production rollout: 10%, then 50%, then 100%.
- [ ] Update the Play data-safety form for push notifications (device token) before production.

---

## Done for Phase 1 when

- Every lane's tests pass.
- Reviews are clean and merged.
- Staging R1 checks pass on the owner's phone.
- The production app is live on the Play internal track (R3, first item).

Closed and production rollout continue at the owner's pace. The Phase 2 (staff app) plan is written once Phase 1's
lanes have merged.
