# Native app, Phase 3 (Native extras): Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the parent and staff apps feel like a finished product:
- an optional fingerprint unlock;
- school web links open the app on the right screen;
- crash and slowness reports reach us;
- a speed and accessibility pass over every screen.

**Architecture:**
- Each lane is an independent worktree under `../zocampus-wt/<task-id>`, on branch `be/mobile/<task-id>`. The main
  session reviews and merges each one.
- 3a, 3b and 3c run in parallel. 3d starts after they have merged, because it touches every screen.
- Server changes are small: 3b only adds asset-links serving. 3a and 3c are app-only.

**Tech Stack:** As in Phase 2. New packages, each pinned to the version Expo SDK 58 accepts (check with
`npx expo install --check`):
- `expo-local-authentication` (3a)
- `@react-native-firebase/app`, `@react-native-firebase/crashlytics` and `@react-native-firebase/perf` (3c)
- `@shopify/flash-list` (3d), only if the measurements in 3d call for it.

**Spec:** `docs/superpowers/specs/2026-12-05-native-app-design.md`:
- "Phases and parallel lanes → Phase 3";
- "Sign-in" item 5 (fingerprint unlock);
- "Push" (deep links and `assetlinks.json`);
- "Release and moving users over".

Follow the patterns from Phases 1 and 2:
- `useT` namespaces, with new keys under `native.*` in en, hi and kn together;
- `src/links.ts` `routeForLink` for every link;
- `usePendingLink` for taps that arrive before the session is ready;
- `src/api/tokens.ts` for SecureStore.

## Global Constraints

- **Owner decision, 8 Dec 2026:** crash and performance reporting uses **Firebase Crashlytics and Performance
  Monitoring**. They report to the variant's own Firebase project: staging to staging, production to production.
- **No personal data in reports.** Never send a name, phone number, email, student data, a message body, a token or
  a URL query string to Crashlytics or Perf.
  - Allowed custom keys: `variant`, `role` (parent, teacher, principal or staff), `school` (the slug), `locale` and
    `appVersion`.
  - No `setUserId`.
  - Network traces keep only the route pattern: `/v1/students/:id`, never the id.
- **Reporting is off** in dev builds, in Jest and when `google-services.json` is absent. In those cases the app runs
  normally and nothing is sent.
- **Fingerprint unlock is opt-in, off by default.**
  - It gates the app: the session tokens stay in SecureStore as today. It is not a second login, and a failed or
    cancelled prompt never signs anyone out.
  - It is offered only when the phone has biometrics enrolled.
  - The phone's own PIN or pattern is always accepted as a fallback (`disableDeviceFallback: false`).
- **Links:**
  - Only `https://<school>.zocampus.in/...` (production) and `https://<school>.staging.zocampus.in/...` (staging) open
    the app, and only in their own variant.
  - A link for a school other than the signed-in one never shows that school's data. It shows a plain screen, "This
    link is for <school>. You're signed in to <other>.", with a button that opens the link in the browser.
  - A path the app has no screen for opens in an in-app browser tab (`expo-web-browser`). It must never bounce back to
    the app in a loop.
- **The production signing key never goes into a staging build, and the staging key never goes into production.**
  Keep the existing rule in `publish-app.sh` and `scripts/deploy/__tests__/asset-links.test.ts`.
- **Accessibility floor:**
  - Every pressable has an `accessibilityRole` and a label.
  - Touch targets are at least 48 dp.
  - Text scales with the system font size up to 200% without clipping or overlapping.
  - TalkBack reads each screen in visual order.
- **Wording:** new strings go in en, hi and kn together, and the locale-parity test stays green.
- **Production and push rules:**
  - Terraform or a production deploy needs the owner's OK, outside 7:30–10:00 IST on school days.
  - No `git push` without the owner's OK.
- **Mobile tests** run with `npx jest --maxWorkers=2`.

## Review Focus

1. **Biometrics change.** The phone's fingerprints change after unlock was turned on (one added or all removed). The
   app falls back to the device PIN, or turns unlock off with a one-line notice. The person is never locked out of
   their own session.
2. **A tap while the app is locked.** A notification tap or a web link arrives while the lock screen is showing. The
   link waits in `usePendingLink` and opens after unlock. It is not lost and it doesn't skip the lock.
3. **A link before sign-in.** The person isn't signed in, or the app was killed. The link survives school selection
   and sign-in, and opens afterwards. If sign-in lands on a different school, they see the mismatch screen.
4. **Crash reports leaking data.** An error message that contains a phone number or a student name (for example from
   a server 4xx body). Reports scrub it: only the error class and the stack go out, never server bodies.
5. **Large text in long lists.** At 200% font size, the attendance register with 60 students still scrolls smoothly,
   and its status buttons stay tappable and don't overlap.

Each item has a test in its lane below.

---

## Lanes and order

| Lane | Work | Depends on |
|---|---|---|
| 3a | Fingerprint unlock | — |
| 3b | App links from the web and push (asset links on every school host) | — |
| 3c | Crashlytics and Performance | — |
| 3d | Polish: start time, lists, accessibility | 3a, 3b and 3c merged |
| R | Staging check, batched with the deferred Phase 2 check | all |

---

## Lane 3a: Fingerprint unlock

**Files:**
- Create: `apps/mobile/src/lock/{lockStore.ts,useAppLock.ts,LockScreen.tsx}`
- Modify: `app/_layout.tsx` (mount the gate), the parent More screen and the staff Me screen (the setting row),
  `src/store/prefs.ts`, and `shared/locales/{en,hi,kn}` (`native.lock.*`)
- Test: `apps/mobile/__tests__/app-lock.test.tsx`

**Interfaces:**
- `useLock` (zustand) holds `{ enabled: boolean, locked: boolean, enable(): Promise<boolean>, disable(): void,
  unlock(): Promise<boolean> }`. `enabled` persists in prefs, per device rather than per person.
- `LOCK_AFTER_BACKGROUND_MS = 60_000`. The app locks on a cold start, and when it returns to the foreground after at
  least that long in the background. It doesn't lock on shorter switches, such as a camera or a payment app opening.
- Turning unlock on requires one successful prompt first, so nobody turns it on and finds they can't open the app.

- [ ] **Step 1: Write the failing tests** (mock `expo-local-authentication`):
  - the setting is hidden when `hasHardwareAsync` or `isEnrolledAsync` is false;
  - `enable()` keeps `enabled` false when the prompt is cancelled;
  - a cold start with unlock on shows LockScreen, and the tabs mount only after a successful prompt;
  - a background of 30 s doesn't lock, and a background of 61 s does;
  - a cancelled prompt keeps the lock screen with a "Try again" button and doesn't sign out;
  - "Sign out" on the lock screen runs the normal sign-out;
  - if `isEnrolledAsync` turns false while unlock is on, unlock turns off and a notice shows (Review Focus 1);
  - a `usePendingLink` link set while locked opens only after unlock (Review Focus 2);
  - signing out turns unlock off, so the next person on a shared phone starts clean.
- [ ] **Step 2: Run them:** `npx jest app-lock --maxWorkers=2` fails.
- [ ] **Step 3: Implement.** The gate renders over the navigator, so a deep link can't route past it. The
  `authenticateAsync` prompt message comes from `native.lock.prompt`.
- [ ] **Step 4:** the tests pass; `npm run typecheck` and lint pass in apps/mobile.
- [ ] **Step 5:** commit "Native app P3 lane 3a: fingerprint unlock".

## Lane 3b: App links from the web and from push

**Files:**
- Modify:
  - `apps/mobile/app.config.ts`: Android `intentFilters` with `autoVerify: true` for `https`, hosts
    `*.zocampus.in` (production) or `*.staging.zocampus.in` (staging), and the paths the app can show;
  - `src/links.ts`;
  - `src/notificationTaps.ts` (rename the pending-link source to cover web links too);
  - the asset-links publishing: `scripts/deploy/publish-app.sh` and `apps/android-twa/*/assetlinks.json`.
- Create: `apps/mobile/src/webLinks.ts` and `app/link-other-school.tsx`
- Test: `apps/mobile/__tests__/web-links.test.tsx`, `scripts/deploy/__tests__/asset-links.test.ts` (extended)

**Interfaces:**
- `parseSchoolUrl(url: string, variant: Variant): { school: string; appPath: string } | null` takes the school from
  the host's first label and the app path from the path plus the query. It returns null for:
  - another variant's host;
  - `www`, `api` or the bare domain;
  - anything that isn't https.
- `useWebLinks()` in the root layout feeds `Linking.getInitialURL()` and the `url` events into `usePendingLink`, with
  the school attached. The shells hand them to `routeForLink` exactly as they do for push taps. When the school
  differs from the session's, they route to `/link-other-school` instead.
- `assetlinks.json` lists, for each variant, **both** the TWA's package and fingerprints, which stay until the TWA is
  archived, and the native package `in.zocampus.app` or `in.zocampus.app.staging` with its signing SHA-256.
  - The production fingerprint is Play's app-signing key, from `apps/android-twa/signing-fingerprints.json`.
  - The staging fingerprint comes from the local staging keystore.
- Android verifies a `*.zocampus.in` filter against the root host. Serve the same file on `zocampus.in`, on `www` and
  on every school host. Check what the app bucket and CloudFront already serve before changing infra. If Terraform
  must change, write it but **don't apply it to production** without the owner's OK.

- [ ] **Step 1: Write the failing tests.**
  - `parseSchoolUrl`:
    - the production host gives `{ school: 'aarambh', appPath: '/parent/fees?child=x' }`;
    - a staging host in the production variant gives null;
    - `www.zocampus.in` gives null;
    - `http://` gives null;
    - a mixed-case host is lowercased;
    - an encoded path round-trips.
  - Opening links:
    - a cold start from a link opens the right screen after the session is ready;
    - a link before sign-in survives sign-in (Review Focus 3);
    - another school's link shows the mismatch screen, and its button opens the browser;
    - an unknown path opens `WebBrowser.openBrowserAsync`, not `Linking.openURL`, so it doesn't loop.
  - The asset-links script test: the production upload contains the native production package and the Play
    fingerprint, and never the staging key; the staging upload has the reverse.
- [ ] **Step 2: Run them** and see them fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4:** the tests pass. Build the staging APK (`apps/mobile/scripts/build-android-local.sh`) and confirm the
  merged manifest has the intent filters, using `aapt dump xmltree` or the Gradle merged manifest.
- [ ] **Step 5:** commit "Native app P3 lane 3b: app links from school web links".

## Lane 3c: Crash and performance reporting

**Files:**
- Modify:
  - `apps/mobile/package.json`;
  - `app.config.ts`: add the plugins `@react-native-firebase/app`, `@react-native-firebase/crashlytics` and
    `@react-native-firebase/perf` only when `GOOGLE_SERVICES_JSON` is set;
  - `app/_layout.tsx`;
  - `src/api/*`: the network trace hook in the shared client's fetch adapter for the app.
- Create: `apps/mobile/src/reporting.ts`
- Test: `apps/mobile/__tests__/reporting.test.ts`

**Interfaces:**
- `initReporting(ctx: { variant; enabled: boolean }): void` sets collection on only when enabled is true, which means
  not `__DEV__`, not Jest, and the Firebase app present.
- `setReportingContext({ role, school, locale }): void`. Call it after sign-in, and clear it on sign-out.
- `reportError(error: unknown, where: string): void` records only `error.name`, a scrubbed message and the stack.
  - The scrubber removes digit runs of 6 or more, emails, UUIDs and anything after `?`.
  - API errors record the code and status, never the body.
- `routePattern(path: string): string` replaces UUIDs and numeric ids with `:id`, for the network traces.
- Wire it in: the root error boundary, TanStack Query's global `onError` (only unexpected errors, not 4xx refusals the
  screen already shows), and the outbox's permanent failures.
- Performance: an app-start trace, which Perf gives automatically, plus one custom trace, `first_screen`, from launch
  until the first tab's data has rendered.

- [ ] **Step 1: Write the failing tests** (mock the RNFB modules):
  - Collection is disabled when `__DEV__` is on, in Jest, and with no Firebase app.
  - `reportError(new Error('Parent 9876543210 not found ?token=abc'))` sends "Parent [n] not found" (Review Focus 4).
  - An `ApiError` with a body sends the code and status only.
  - `setReportingContext` never receives a name or phone number: assert the exact keys.
  - `routePattern('/v1/students/3f2a…/marks?term=1')` gives `/v1/students/:id/marks`.
  - Sign-out clears the context.
- [ ] **Step 2: Run them** and see them fail.
- [ ] **Step 3: Implement.** Check that `@react-native-firebase/*` and `expo-notifications` build together on SDK 58,
  meaning one Firebase BOM. If they clash, report back before working around it.
- [ ] **Step 4:** the tests pass. A local staging build with `GOOGLE_SERVICES_JSON` succeeds, and a build without it
  also succeeds.
- [ ] **Step 5:** commit "Native app P3 lane 3c: Crashlytics and Performance".

**Owner action (free, about 2 minutes):** in the Firebase console, open Crashlytics and Performance once in each
project, staging and production, so they start accepting reports. Also add "Crash logs" and "Diagnostics" to the Play
data-safety form at release time; this joins the Play release reminder.

## Lane 3d: Polish (after 3a, 3b and 3c merge)

**Files:** screens across `apps/mobile/app/**` and `src/components/**`, plus `src/ui/*` kit components.
- Create: `apps/mobile/__tests__/a11y.test.tsx` and `apps/mobile/scripts/measure-start.md`, a short "how to measure"
  note.

**Work:**
1. **Accessibility kit check:**
   - `a11y.test.tsx` renders every tab's main screen with mock data and walks the tree. Every `onPress` element must
     have an `accessibilityRole` and a non-empty label, and a `hitSlop` or size that gives at least 48 dp.
   - Fix every failure in the kit components first (`src/ui`), then on the screens.
2. **Font scaling:**
   - The kit's `Text` allows scaling with `maxFontSizeMultiplier = 2`.
   - Fix layouts that clip at 200%: the register rows, fee cards, tab labels and the CheckInCard.
   - A test renders the register with `fontScale` 2 and checks that the row's status buttons wrap instead of being
     cut off (Review Focus 5).
3. **Lists:**
   - Lists that can pass 50 rows use a virtualised list with stable keys and memoised rows: the register, students,
     inbox, receipts, homework and people.
   - Use FlashList only where FlatList measures poorly.
4. **Start time:**
   - Measure a cold start on the staging build, from launch to the first screen with data, using the `first_screen`
     trace or `adb shell am start -W`.
   - Target: under 2.5 s on a mid-range phone, with cached data shown first.
   - Defer anything that isn't needed for the first screen: fonts other than the base weight, and the setup for
     locales that aren't in use.
   - Record the before and after numbers in the lane report.

- [ ] Steps follow the same pattern: failing a11y and scaling tests, fixes, a green full mobile run with
  `--maxWorkers=2`, then a commit "Native app P3 lane 3d: accessibility and speed pass".

## Lane R: Staging check (batched)

The owner deferred the Phase 2 check on 8 Dec 2026. Run both phases' checks together when the owner asks:

1. A full run of the root and mobile suites.
2. A staging deploy, then the staging APK.
3. The owner's phone test:
   - **Phase 2:** as Priya (teacher), Meera (principal) and Mary (non-teaching staff).
   - **Phase 3:**
     - turn on fingerprint unlock;
     - tap a school link in WhatsApp and land on the right screen;
     - force a test crash from a hidden dev-only menu in the staging build, and see it in Crashlytics.
4. Update the status board.

## Done for Phase 3 when

- 3a, 3b, 3c and 3d are merged on main, each reviewed. The full root and mobile suites are green.
- A staging APK has:
  - unlock working;
  - school links opening the app;
  - a test crash visible in the staging Crashlytics.
- The owner's phone check is done, in Lane R, whenever the owner schedules it.
