# Native app: design

5 December 2026. Replaces the Trusted Web Activity (TWA) app described in `2026-12-01-android-app-design.md`.

## Intent

ZoCampus is about to onboard many schools. The current Play Store app is the website running inside Chrome
(`apps/android-twa`, package `in.zocampus.app`). It looks like a website, can't run in the background, and can't use
the phone's location. The owner wants a proper native app that parents and school staff treat as "the ZoCampus app".
It also has to support location features later, for staff and for parents (not built now).

## Goals

- A native Android app (React Native + Expo) for **parents, teachers, the principal and non-teaching staff**.
- It feels native: native navigation and gestures, fast start, push notifications, works on weak networks, and stays
  signed in.
- It uses the same rules as the web. Fee, attendance, permission and date rules come from `shared/`; no second copy.
- It uses the same translations (en / hi / kn) as the web, from one source.
- It ships as an **update to the existing Play listing `in.zocampus.app`**, so installed users move over without
  reinstalling.
- It is ready for location and iOS later: no Android-only choices that block either.

## Non-goals (this work)

- **Admin and accountant screens.** These are desk work (imports, payroll, fee setup, reports) and stay on the website.
  If an admin or accountant signs in on the app, they see a short "Use ZoCampus on a computer" screen with the
  school's web address.
- **Dual roles.** A person who holds a staff role (teacher, principal, non-teaching) *and* admin or accountant gets the
  staff app. Their app session carries **only the non-desk roles** (see "App sessions"). On the web, `ROLE_PRIORITY`
  landing is unchanged.
- **The platform console and support views.** These stay web only.
- **Location features.** No location permission is requested until a location feature exists. Play rejects apps that
  ask for background location without a feature that needs it. Phase 4 gets its own brainstorm.
- **iOS release.** It comes in Phase 5, but the code stays cross-platform from day one.
- **The mock/demo data mode.** The app always talks to a real API (staging or production).
- **Retiring the website for phones.** Parents and staff can still use the website in a phone browser.

## Must not happen (anti-goals)

- Business rules written twice: a fee total or attendance status that differs between web and app.
- A second, weaker sign-in path. App sessions must be at least as safe as web sessions: per-school, revocable, short
  access lifetime, stored only in the Android Keystore through SecureStore.
- One school's data reachable from another school's session. The tenant checks and RLS stay the same as for the web.
- A staging build that can reach production, or a production build that points at staging.
- Push notifications that contain personal data visible on the lock screen beyond what the web push shows today.
- Breaking the website while extracting shared code. Web behaviour must stay unchanged after each extraction step.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | **React Native + Expo**, TypeScript | Native UI. Reuses `shared/`, the API client core and the translations. One codebase for Android now and iOS later. Every phone screen is rebuilt; web components can't be copied across. |
| B | Flutter (Dart) | Equally native. Shares nothing with the TypeScript stack, so every rule and translation is duplicated and kept in sync by hand. |
| C | Kotlin now, Swift later | The most direct device access. Two apps to build and maintain, and nothing shared. |
| — | Capacitor shell over the web screens | Rejected by the owner: still the website inside a frame, not a "proper app". |

The owner picked A and approved this design on 5 Dec 2026, including the scope (parents + staff native, admin and
accountant on the web).

## What exists today (that this builds on)

- **`shared/`:** pure TypeScript rules (fees, attendance, permissions, exams, grades, format, menus, notifications,
  …), already used by both the web and the server, with tests in `shared/__tests__`.
- **`src/lib/api.ts`:** a typed client with `ApiError` and typed codes, an Idempotency-Key on writes, X-CSRF-Token from a
  readable cookie, X-School locally, and X-Academic-Year.
- **Auth:**
  - Session cookies (`__Host-`, HttpOnly, per school subdomain) plus double-submit CSRF (`server/src/auth/cookies.ts`).
  - Parents sign in by phone OTP. Staff sign in by password.
  - TOTP is only for admin and accountant (`shared/auth.ts`, enforced in `server/src/auth/staff.ts` when the school
    turns on `requireTotpForAdminAndAccountant` and *any* held role is admin or accountant). App sessions never carry
    those roles, so the app never asks for TOTP.
  - Web session lifetimes (`server/src/auth/sessions.ts`):

    | Who | Idle | Absolute |
    |---|---|---|
    | Parents | 180 days | 365 days |
    | Staff, "remember this device" | 30 days | 90 days |
    | Staff otherwise | 12 hours | 12 hours |

  - `X-School` is honoured today only with `devSchoolOverride` (`server/src/auth/school-context.ts`). Honouring it for
    bearer requests is new work.
- **Tenancy:** a school is its subdomain (`<school>.zocampus.in`). Locally, `X-School` stands in for the subdomain.
- **Push:** Web Push with VAPID keys (`server/src/messaging/push-config.ts`, transports in `messaging/transports.ts`).
  Job queues already fan out pushes: `homework-push`, `message-push`, `results-push`, `fee-payment-push`,
  `staff-notice-push`, `circular-send`, `absent-alert`, …
- **Payments:**
  - The server side (orders and verification) is in `server/src/payments` (`razorpay.ts`, `simulated.ts`).
  - The web opens Razorpay Checkout from `src/components/parent/razorpayCheckout.ts`.
- **Translations:** `src/locales/{en,hi,kn}/*.ts` (about 2,300 lines per language) with typed keys, read through
  `useT`.
- **Screens to rebuild:**
  - Parent:
    - `src/pages/parent/`: Home, Attendance (calendar), Fees, Inbox (circulars, messages and chat, queries, calendar,
      gallery), Learning (homework, marks, reports, timetable), Bus, Privacy.
  - Staff:
    - `src/pages/staff/`: TeacherToday, CheckInCard, NonTeachingToday, attendance (take attendance and history),
      class, students, marks.
    - `me/`: leave, payslips, claims, timetable.
    - `principal/`: Today, People, Money, Academics, Ask AI, Send circular.
- **Android signing:** Play App Signing holds the app signing key. Our upload key is `CE:BF:50:41:…:56:60`. The TWA
  is at versionCode 1.

## The design

### Repository shape

- `apps/mobile/`: the Expo app, added to the root npm `workspaces` next to `server`.
- **Shared code:** pure, framework-free modules that both web and app import.
  - `shared/` stays where it is. The app imports it with the same `@shared/*` style alias the web uses.
  - **Translations move to `shared/locales/{en,hi,kn}/`** with their key types, and `src/locales` re-exports them. The
    web's `useT` doesn't change. The app gets its own small `useT` over the same dictionaries.
  - **The API client core moves to `shared/api/`:**
    - It holds the request function, `ApiError`, the error codes, idempotency keys and the year header.
    - It plugs into an *auth adapter*. The web adapter uses cookies, CSRF and the same origin. The app adapter uses a
      bearer token, `X-School` and a refresh call.
    - The typed endpoint wrappers that the web's `src/data/*` loaders use move along with it, where they are free of
      React and the DOM.
- Nothing in `shared/` may import React, the DOM or React Native. A lint rule or test enforces this.

### App stack (my calls)

| Area | Choice |
|---|---|
| Expo | Latest SDK, using development builds (not Expo Go, because Razorpay needs native code) |
| Builds | EAS Build. Expo Router for navigation |
| Data | TanStack Query, the same as the web, with the cache persisted to device storage so screens open instantly offline |
| Small client state | Zustand |
| Secrets | `expo-secure-store` for tokens |
| Push | `expo-notifications` for device registration and display only. The **server sends through Firebase Cloud Messaging (FCM HTTP v1) directly, not Expo's push service**, so message content never passes through a third party beyond Google |
| Payments | `react-native-razorpay`, using the existing server order and verify flow |
| Styling | Design tokens (colours, type scale, spacing, radii) from the web's theme, in a small component kit of our own (Button, Card, ListRow, Sheet, Tabs, EmptyState, Toast, Calendar). Whether to use NativeWind or plain StyleSheet is left to the builder |
| Build variants | Two: **staging** (package `in.zocampus.app.staging`, API `staging.zocampus.in`, its own icon badge) and **production** (`in.zocampus.app`, API `zocampus.in`). The API base is baked in at build time per variant. There is no runtime switch |

### Signing in

1. **Find your school** (first launch):
   - The person types the school's name or code. A new public endpoint `GET /api/v1/schools/lookup?q=` returns
     matching schools (name, town, subdomain) and nothing else.
   - It lists schools in **UAT, Handover or Live** (my call), so a pilot school can find itself before go-live. Draft,
     Setup and Suspended schools are never listed. At least 3 characters are needed, results are capped at 10, and
     the endpoint is rate limited.
   - The choice is remembered.
   - A parent with children in two schools can add a second school later. A switcher shows only when there is more than
     one.
2. **Sign in**, using the same methods as the web: parents by phone OTP, staff by phone or email and password.
3. **App sessions (server change):**
   - A new `POST /v1/auth/app/...` family issues a **short-lived access token (15 min) and a rotating refresh token
     (single use, reuse revokes the family)**.
   - **Lifetimes match the web's longest option per role, with an absolute cap** (my call):

     | Who | Idle | Absolute |
     |---|---|---|
     | Parents | 180 days | 365 days |
     | Staff | 30 days | 90 days |

     When the absolute cap is reached, the person signs in again.
   - **Role scope** (my call): an app session carries only parent, teacher, principal and non-teaching staff roles,
     never admin or accountant.
     - `can()` sees the session's roles, so desk actions fail on bearer tokens even for a dual-role person.
     - Leak and permission tests cover a teacher+admin person calling an admin endpoint with an app token (refused).
     - A person with *only* desk roles gets no app session; sign-in answers with a typed code, and the app shows
       "Use ZoCampus on a computer".
   - Both are bound to the school, the person and a device id.
   - Each is stored hashed in a new `app_sessions` table next to the web sessions, and revocable from the same places
     ("sign out everywhere", staff deactivation, parent unlinking).
   - Requests carry `Authorization: Bearer` plus `X-School`.
   - For bearer requests only, the server takes the school from `X-School` and checks it against the token's school.
     Cookie requests keep using the subdomain.
   - CSRF checks are skipped for bearer requests (no cookies, so no CSRF).
   - Rate limits and OTP limits are the same as on the web, keyed per device as well as per IP, so a school's shared
     Wi-Fi doesn't lock out everyone.
4. **Roles:**
   - After sign-in, the app picks the home screen from the person's roles using `shared/menus.ts` and
     `shared/permissions.ts`.
   - Someone with only admin or accountant roles sees the "use a computer" screen.
5. **Optional fingerprint unlock** (Phase 3, lane 3a): this unlocks the stored refresh token. It isn't a separate login.

### API host (my call)

- The app calls a dedicated API host: **`api.zocampus.in`** (production) and **`api.staging.zocampus.in`**
  (staging).
  - Each routes to the same ALB and app servers as `/api` today, through CloudFront or the ALB with no cache.
  - On this host only, the server resolves the school from `X-School` and requires a bearer token. Cookie sessions
    are refused there.
- This adds Terraform work (DNS, certificate, CloudFront behaviour or ALB listener rule) as lane 0e.
- `schools/lookup` and `/app/config` are served on the API host without a school.

### Push

- New table `push_devices` (person, school, platform, FCM token, app variant, last seen). Endpoints are added to
  register and unregister a device on sign-in and sign-out.
- A new `fcm` transport goes next to `webpush` in `messaging/transports.ts`.
  - The existing push jobs send to both web subscriptions and app devices, with no change to *who* gets notified.
  - The payload is a title, a short line and a deep-link route. Nothing beyond what web push shows today.
- **Two Firebase projects** (my call), one for staging and one for production, each with its own service account.
  The staging app variant registers with the staging project, so staging can't reach a production device by
  construction.
- Config gets `FCM_PROJECT_ID` and a service-account key in Parameter Store (a SecureString), per environment.
  `PUSH_DELIVERY` gains `fcm`. Tests never reach FCM.
- **Who gets notified is unchanged** (my call): a person with both a web push subscription and an app device gets
  both. Web subscriptions are per browser (often a laptop), so dropping them would lose notifications.
- Tapping a notification deep-links to the screen with the `zocampus://` scheme.
- `https://<school>.zocampus.in/...` app links need `assetlinks.json` on every school subdomain. Today
  `apps/android-twa/schools.json` lists only `aarambh`. Serving it on every school host (from the app bucket through
  CloudFront) is part of lane 3b.

### Offline and weak networks

- **Reads:** the persisted query cache shows the last data with an "Updated 10:42" line. It refreshes when the network
  returns.
- **Writes:**
  - Taking attendance and staff check-in go into an **outbox** with their idempotency keys and are re-sent until the
    server answers. The server already returns the first result for a repeated key.
  - Other writes (fees payment, leave, messages) need the network and say so plainly.

### Screens (Android first, phone sizes only)

- **Parent:**
  - Home (per child).
  - Attendance calendar.
  - Fees: dues, receipts, pay online.
  - Inbox: circulars, messages and chat, queries, calendar, gallery.
  - Learning: homework, marks, report cards, timetable.
  - Bus.
  - Privacy (consent and data requests).
  - Child switcher.
- **Teacher:**
  - Today, with CheckInCard and the take-attendance card.
  - Take attendance, and attendance history.
  - My class and students.
  - Homework.
  - Marks entry.
  - Me: leave, payslips, claims, timetable.
- **Non-teaching staff:** Today, check-in, and Me.
- **Principal:**
  - Today.
  - People, with the class and department filters.
  - Money: read-only, plus fee reminders through app or WhatsApp.
  - Academics.
  - Ask AI.
  - Send circular.
- **Everyone:** language switch (en / hi / kn), sign out, app version, help link.
- Each screen follows the web screen's content and rules, laid out natively. Behaviour and wording come from the web
  and the shared translations. Layout is the builder's.

### Release and moving users over

- The production variant keeps **package `in.zocampus.app`**, is signed with the same upload key (Play re-signs it
  with the same app signing key), and gets **versionCode ≥ 2**. Installed TWA users get it as a normal update.
- Rollout:
  - Internal testing track (owner's phone), then closed testing with one pilot school, then a staged production
    rollout (10% → 50% → 100%).
  - Each step needs the owner's OK and falls inside the deploy window rules.
- `apps/android-twa` stays in the repo until the native app is at 100%, then is archived. The `assetlinks.json`
  entries stay, because app links for deep links use them too.
- The app checks a minimum supported version from `GET /api/v1/app/config` and shows "Update ZoCampus" when the
  installed version is too old. This is how breaking API changes are handled.
- **API compatibility rule:** once the app is in production, server changes must keep working for the oldest
  supported app version. A field can be added, but a field the app reads can't be removed or renamed without first
  raising the minimum version.

### Testing

- `shared/` rules keep their existing tests. Moved code keeps its tests, and the web suite must pass unchanged after
  each extraction.
- Server: integration tests for app sessions (issue, refresh, rotate, reuse-revokes, revoke-on-deactivate,
  school-mismatch rejected, cross-school leak tests added to the existing `leak` suite), push device registration, and
  the FCM transport (with a fake sender).
- App:
  - Component tests with Jest and React Native Testing Library.
  - **Maestro** end-to-end flows on an Android emulator against staging seed data: parent sign-in → pay a fee
    (Razorpay test mode) → read a circular; teacher check-in → take attendance offline → reconnect → synced.
- Before each phase closes, I check it on the emulator myself and the owner checks it on their phone (internal track).

## Phases and parallel lanes

Work runs like before: the main session orchestrates worktree subagents (`../zocampus-wt/<task-id>`, branch
`be/<area>/<task-id>`), then reviews, verifies and merges. Lanes inside a phase are independent. A phase starts only
when the lanes it depends on have merged.

**Phase 0: Foundation**

| Lane | Work |
|---|---|
| 0a | **Shared extraction:** move translations and the API client core into `shared/`. The web is switched over with no behaviour change |
| 0b | **Server app auth:** app sessions, bearer + X-School, school lookup, `/app/config`, rate limits per device, tests |
| 0c | **Server push:** `push_devices`, FCM transport, config, fan-out from existing jobs. Can be built and tested with a fake sender before the Firebase project exists |
| 0e | **Infra:** `api.` hosts for staging and production (DNS, certificate, routing), Terraform only. Applying it to production needs the owner's OK |
| 0d | **App skeleton:** Expo project, build variants, EAS profiles, router, component kit, theme, `useT`, school finder and sign-in screens (against 0b's contract), role routing, "use a computer" screen. Exit: a staging build on the owner's phone that signs in |

**Phase 1: Parent app.** Lanes: (1a) Home, child switcher and attendance; (1b) Fees and Razorpay; (1c) Inbox;
(1d) Learning; (1e) Bus, Privacy and settings. Exit: internal track, then closed testing with a pilot school, then
**replace the TWA for everyone**. Staff still get a simple "use the website for now" screen with a link until Phase 2.
(Owner decision, 5 Dec 2026: Phase 1 goes to 100% when the parent screens are done; staff use the phone browser until
Phase 2.)

**Phase 2: Staff app.**
- Lanes:
  - 2a: Teacher Today, check-in, and the attendance outbox.
  - 2b: Class, students and homework.
  - 2c: Marks entry.
  - 2d: Me (leave, payslips, claims, timetable).
  - 2e: Principal screens.
  - 2f: Non-teaching Today.
- Exit: staged rollout.

**Phase 3: Native extras.**
- Lanes:
  - 3a: Fingerprint unlock.
  - 3b: Deep links from push and from web links.
  - 3c: Crash and performance reporting. The service is the owner's choice; Firebase Crashlytics fits since Firebase
    is already there.
  - 3d: Polish pass: start time, list performance, accessibility (TalkBack, font scaling).

**Phase 4: Location.** A separate brainstorm first: who is located, when, what is shown, consent under the DPDP Act, and
the Play background-location declaration.

**Phase 5: iOS.** Apple developer account (the owner's), push through APNs (FCM can relay), App Store review.

Phase 1 can't ship before Phase 0 merges. Phases 2 and 3 can overlap once Phase 1's lanes are merged.

## Owner actions (only the owner can do these)

- Create **two Firebase projects** (free), staging and production, for FCM, and give me the project ids. The service-account key goes into Parameter
  Store by the owner's hand, never in chat.
- Expo / EAS account (free tier is fine to start). Alternatively, builds run locally with Gradle, which is the builder's
  call if the owner prefers no new account.
- Play Console: internal, closed and production track releases; the data-safety form update for push; pilot school
  testers.
- Razorpay: confirm the existing account's keys work with the Android SDK (same keys, test mode on staging).
- Later: Apple developer account (iOS) and the location consent wording (Phase 4).

## Left to the builder

- Folder layout inside `apps/mobile`, component names, NativeWind or StyleSheet, icon library (`lucide-react-native`
  matches the web).
- Exactly which `src/data/*` code is pure enough to move into `shared/api/`, and which stays per platform.
- Token formats and table columns for `app_sessions` and `push_devices`, following the existing auth and migration
  patterns (RLS, migration numbering).
- Emulator and Maestro setup on this Windows machine, or running e2e in CI instead.
- Visual layout of each screen, within the web's content, wording and brand.
