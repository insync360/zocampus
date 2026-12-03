# Android app: design

Status: **waiting for the owner's approval**. Nothing here is installed, built or deployed yet.

## Intent

Parents and school staff install ZoCampus from Google Play and use it like any other app. The owner asked to turn the
mobile-responsive web app into a mobile app, with store releases; on 1 Dec 2026 they chose Android first. iPhone is
looked at later.

## Goals

1. A test app on the owner's Android phone, against staging, before anything public.
2. A Play Store release of the same app against production, after the first production release.
3. One codebase: a web deploy updates the app. A Play release is needed only for the name, icon, school list or
   Android settings.

## Not in this work

- iPhone, and anything that only an iPhone app needs.
- New screens, or changes to sign-in, permissions or the API.
- Applying anything to production, pushing to GitHub, or creating store accounts.

## Must not happen

- Production must never trust the test app's signing key.
- No key or password in the repo. The Play upload key is the owner's alone.
- No real message or payment during testing. Staging stays on invented people.

## Approaches

| Approach | Trade-off |
|---|---|
| **Trusted Web Activity** with Bubblewrap (chosen) | Already prepared in Prompt 38: one app for all schools, sign-in unchanged, web push works as app notifications. Needs Chrome or another supporting browser on the phone; others fall back to a small address bar |
| Capacitor | Loading the live site uses settings its documentation says are not for production. Shipping the screens inside the app would mean changing sign-in, which is tied to each school's address |
| Flutter or React Native rewrite | Months of work and a second codebase |

Approach chosen by Claude on the owner's behalf (the owner chose the stores and Android first).

## What exists (Prompt 38)

`apps/android-twa` (definition, icons, listing text, screenshots), `shared/appIdentity.ts`, `shared/installApp.ts`, the
install banner, launch rules (`src/lib/appHome.ts`) and `docs/backend/play-store.md`. The Android project has never been
built or run on a phone.

## Stage 1: test app on staging

1. **Tools on this PC** (about 1–2 GB): Bubblewrap CLI 1.28.1, JDK 17 and the Android SDK, kept in `~/.bubblewrap`.
   The owner must agree to the download and to the Android SDK licence.
2. **A separate test identity:** package `in.zocampus.app.staging`, name "ZoCampus Test", host
   `app.staging.zocampus.in`, with its own generated definition. `npm run twa:manifest` learns a staging variant; the
   production definition stays byte for byte the same.
3. **A test-only signing key,** generated here and kept outside the repo.
4. **Trusting it on staging only:** production receives the exact archive staging verified, so the test key's
   fingerprint cannot go in the build. `publish-app.sh` replaces `/.well-known/assetlinks.json` with the test app's when
   it publishes to staging, and refuses that for any other environment.
5. **One staging deploy,** then build the APK. The owner installs it by USB or by copying the file.

### Checked on the owner's phone

- Opens full screen, without an address bar.
- A teacher signs in by school address and password; the next launch goes straight to the school.
- "Not your school? Choose another" works.
- File pick and camera upload, downloads, and printing a receipt or payslip.
- Notifications: permission dialog, a push arrives, and tapping it opens the right screen.
- Offline launch, the back button, sign-out and text at a large font size.
- Fee screens up to starting a payment. Staging uses the simulated gateway, so real UPI app switching stays unproven
  until Razorpay test keys exist.

A parent needs a one-time code, which staging cannot send to an ordinary phone. Parent checks use the staging
arrangements already in place; no number is added to the allowlist without the owner's OK.

## Stage 2: ready for Play

- Fixes from stage 1.
- Rename "School OS" on the screens (board task `dec-brand`).
- Privacy policy at a public address. The owner's text.
- Production push keys (VAPID), prepared and applied only with the owner's OK.
- Refresh the listing's screenshots after the rename; a speaker checks the Hindi and Kannada.
- Confirm the name **ZoCampus** and the package **`in.zocampus.app`**, which is permanent after the first upload.

## Stage 3: release

In the order of `docs/backend/play-store.md` section 4: Play account, upload key, first production release, internal
testing, listing and data safety, reviewer's teacher account, staged rollout, then `playStoreLive`.

## Testing

Tests first for: the staging variant of the definition, the production definition staying unchanged, and the publish
script's staging-only rule. The Android build must finish and its package name, target SDK (36) and signing certificate
are read back from the built APK. Phone behaviour is checked by hand from the list above.

## Left to the builder

File names, how the staging variant is passed to the generator, and where outside the repo the test key lives.
