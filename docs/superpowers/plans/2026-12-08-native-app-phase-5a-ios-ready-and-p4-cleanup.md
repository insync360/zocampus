# Native app, Phase 5a (iOS readiness without an Apple account) and Phase 4 clean-up: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox
> (`- [ ]`) syntax.

**Goal:**
- Get the app as close to an iOS build as possible without an Apple Developer account or an Apple device. Phase 5
  needs both, and the owner is arranging them (8 Dec 2026).
- Clear Phase 4's deferred minor findings.

**Architecture:** two lanes in parallel worktrees, working on different files.
- **Lane I:** iOS readiness in `apps/mobile`, plus the universal-links file in infra.
- **Lane C:** the Phase 4 clean-up, in `server/`, `src/` and `apps/mobile/src/data/staff/admissions*`.

**Spec:** `docs/superpowers/specs/2026-12-05-native-app-design.md` ("Phase 5: iOS") and
`docs/superpowers/specs/2026-12-08-admissions-field-visits-design.md`.

## Global constraints

- **No Apple account or device:**
  - nothing may require `eas build -p ios`, Xcode, or Apple credentials to pass its tests;
  - the iOS build and TestFlight steps go into an owner checklist, not into code.
- **Secrets:** `GoogleService-Info.plist`, like `google-services.json`, never enters the repo. Add it to `.gitignore`
  next to the Android file.
- **Android must not change.** Check that `npx expo config --type introspect` gives the same Android result before
  and after, apart from deliberate diffs listed in the report.
- **Translations:** en, hi and kn for any new string. The hi and kn are machine-written, and the report says so.
- **Tests:** mobile `npx jest --maxWorkers=2` on touched files, then the full mobile suite once. Root: only the
  touched files. Never the full root suite in a lane.

## Review Focus

1. **Permission wording on iOS:** a missing `NS…UsageDescription` makes iOS crash at the permission prompt, and App
   Review rejects vague wording. Every iOS permission the app can request has a specific description that matches
   Android's wording:
   - camera, for the visit photo and receipts;
   - location when in use, for visits only;
   - Face ID, for unlock;
   - photo library: only if some flow reads it, such as claims or homework.
2. **No background location on iOS:** `NSLocationAlwaysAndWhenInUseUsageDescription` is absent and
   `UIBackgroundModes` has no `location`.
3. **Universal links:**
   - the apple-app-site-association file is served as JSON with no redirect, from the same hosts as assetlinks;
   - the app's associated domains match those hosts;
   - the Team ID is a placeholder. The real one is set by `publish-app.sh` and fails closed when missing.
4. **Android-only code paths:**
   - BackHandler;
   - the mock-location flag (`mocked` is Android-only, so it must default to false on iOS without crashing);
   - Android notification channels;
   - `Linking.openSettings`.

   Each must be guarded or harmless on iOS.
5. **The stuck-visit card:** it shows whenever visit items exist, whatever the role. Lane C must not regress Lane M's
   I1 fix.

---

## Lane I: iOS readiness

**Files:**
- `apps/mobile/app.config.ts`, the `ios` block:
  - `infoPlist` usage descriptions;
  - `associatedDomains`;
  - `googleServicesFile` from `GOOGLE_SERVICE_INFO_PLIST`, checked against the bundle id the way the Android file is
    checked, and failing closed for production;
  - `buildNumber`;
  - `config.usesNonExemptEncryption: false`.
- `apps/mobile/eas.json`: iOS settings in each profile (`simulator: true` for development, `resourceClass` left
  default) and `submit.production.ios` placeholders, with no Apple IDs filled in.
- The CloudFront / site files serving `/.well-known/apple-app-site-association` next to assetlinks, the same way
  `publish-app.sh` publishes assetlinks. Find where assetlinks is produced and do the same.
- `apps/mobile/scripts/ios-checklist.md`: the owner's steps once the account and device exist:
  - `eas credentials`;
  - the APNs key uploaded to Firebase for FCM relay;
  - `GoogleService-Info.plist` for both Firebase projects;
  - the TestFlight internal group;
  - App Store Connect privacy labels: location, photos, contact info for admissions, crash data;
  - export compliance;
  - the iPhone checks to batch with Lane R.
- Code audit fixes for Review Focus 4, with tests.
- `.gitignore`: `apps/mobile/GoogleService-Info*.plist`.

- [ ] **Step 1:** Write the failing tests (a config test, as Phase 3's Firebase config tests did):
  - the iOS usage descriptions exist and are specific;
  - no "Always" location key;
  - `associatedDomains` lists `applinks:` for the same hosts as Android's `intentFilters`;
  - a plist with the wrong bundle id fails the config;
  - production without the plist fails.
- [ ] **Step 2:** Write tests for the Android-only paths on `Platform.OS = 'ios'`:
  - a visit with no `mocked` → `mockLocation: false`;
  - the notification channel setup is skipped;
  - the lock screen's Back handling doesn't throw.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run:
  - the touched tests;
  - the full mobile suite;
  - the mobile typecheck and oxlint;
  - `npx expo config --type introspect --platform ios` (record the iOS `Info.plist` keys in the report);
  - the Android introspect diff, which must be empty or explained.
- [ ] **Step 5:** Commit: "Native app: iOS-ready config, universal links and checklist".

## Lane C: Phase 4 clean-up

From `.superpowers/sdd/2026-12-08-native-app-phase-4-admissions-field/progress.md` and the reviews.

**Website:**
- **N1:** if the school-status request fails and there is no subdomain, the Admissions page shows an error with a
  working Retry, instead of loading for ever.
- **N2:** `setStaffField` invalidates the scoreboard.

**Server:**
- **A2 m4:** bound the switch-off acceptance. A visit captured more than 7 days before it reaches the server, after a
  switch-off, gets the `late_upload` flag as usual. Store `accepted_after_switch_off` on the visit so the office sees
  it as a flag (`VisitFlag` gains `'after_switch_off'`, additive), and the website shows it.
- **A2 m5:** `leadsAssigned` on the scoreboard counts only office assignments, not reason `field_visit`.
- **A2 m7:** anonymising clears exactly the spec's fields. Keep the note rows but clear their text, rather than
  deleting them, so counts stay right.
- **A2 m11:** `notify.ts` uses `writeNotices` instead of its own insert.
- **A2 m13 and m15:** a test for a file delete that throws partway through retention; the audit entry is written
  before deleting.

**App:**
- **M m9:** on start, drop a stuck card for a visit the server has already accepted.

- [ ] **Step 1:** Write the failing tests for each item: integration for the server, Vitest for the website, Jest for
  the app.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run:
  - admissions-visits, admissions-leads, privacy and leak;
  - the web admissions tests;
  - the mobile admissions suites;
  - typecheck and lint.
- [ ] **Step 4:** Commit: "Admissions field: Phase 4 clean-up".

## Done when

- Both lanes are reviewed and merged.
- Lane R (all deferred testing) is then run in pieces small enough for this machine's memory:
  - root tests one folder at a time;
  - the mobile suite;
  - the Chrome check on dev.
- The iOS build itself waits for the owner's Apple account and an iPhone.
