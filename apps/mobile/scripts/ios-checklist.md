# iOS: the owner's checklist

The app is iOS-ready in code (Phase 5a, 8 Dec 2026): the iOS config, the permission prompts, universal links and the
Android-only code paths are done and tested without an Apple account or an iPhone. These steps need the Apple
Developer account and a device, so only the owner can do them. Work through them in order.

## 1. Apple Developer account

- [ ] Enrol in the Apple Developer Program (organisation, under the company's legal name; needs a D-U-N-S number).
- [ ] Note the **Team ID** (Membership details: ten capital letters and digits). It is public, not a secret.
- [ ] Set it as the GitHub repository **variable** `APPLE_TEAM_ID` (Settings → Secrets and variables → Actions →
      Variables). The next deploy then publishes `/.well-known/apple-app-site-association` (universal links). Until it
      is set, each deploy prints a warning and publishes no Apple file; a malformed value stops the deploy before
      anything is uploaded.

## 2. App Store Connect

- [ ] Create two apps: **ZoCampus** (`in.zocampus.app`) and **ZoCampus Staging** (`in.zocampus.app.staging`). Staging
      only ever goes to TestFlight.
- [ ] For `eas submit`, set `APPLE_ID` (the Apple ID email), `ASC_APP_ID` (the production app's numeric Apple ID) and
      `APPLE_TEAM_ID` where EAS can read them, or replace the `$…` placeholders in `eas.json` `submit.production.ios`.
      Without them `eas submit -p ios` refuses to run; Android is unaffected.

## 3. Signing: `eas credentials`

- [ ] `cd apps/mobile && npx eas credentials -p ios`, once per bundle id. Let EAS create the distribution certificate
      and the provisioning profiles, and turn on the **Associated Domains** and **Push Notifications** capabilities.
- [ ] Register the test iPhones (`npx eas device:create`) for the staging (ad hoc) build.

## 4. Push: APNs and Firebase

- [ ] In the Apple Developer site, create an **APNs authentication key** (.p8). Keep it out of the repo and chat.
- [ ] Upload it to **both** Firebase projects (staging and production): Project settings → Cloud Messaging → Apple app
      configuration, with the Key ID and Team ID. FCM then relays to APNs.
- [ ] Add an iOS app to each Firebase project (bundle ids above) and download each **GoogleService-Info.plist**.
- [ ] Store each as an EAS **file** environment variable named `GOOGLE_SERVICE_INFO_PLIST`, in that variant's
      environment (staging file for staging and development, production file for production). Never commit them
      (`.gitignore` blocks `apps/mobile/GoogleService-Info*.plist`). The config checks the file's `BUNDLE_ID` against
      the build, and a production iOS build without the file fails.
- [ ] **Code still to do before iOS push works:** the server sends through FCM with an FCM registration token, and on
      iOS `expo-notifications` only gives the APNs token. Until the app takes an FCM token on iOS (Firebase Messaging,
      `@react-native-firebase/messaging`, a new dependency), an iPhone deliberately registers nothing (`src/push.ts`),
      so it gets no push. Ask for this once the account exists.
- [ ] Check that the store build's `aps-environment` entitlement is `production` (`expo-notifications` writes
      `development`; confirm what EAS signs with, and set the plugin's `mode` if needed).

## 5. Builds

- [ ] `npx eas build -p ios --profile development` (an iOS Simulator build: needs no device, but a Mac to run it).
- [ ] `npx eas build -p ios --profile staging`, install on the registered iPhones.
- [ ] `npx eas build -p ios --profile production`, then `npx eas submit -p ios`.
- [ ] Raise `IOS_BUILD_NUMBER` in `app.config.ts` for every App Store Connect upload.

## 6. TestFlight

- [ ] Create an **internal testing group** (the team and the pilot schools' staff who use iPhones) and add the build.
- [ ] Fill in the Test Information (what to test, a contact email: support@zocampus.in).

## 7. App Store privacy labels ("App Privacy")

Declare what the app collects, linked to the user, none used for tracking:

- [ ] **Location (precise):** admissions field staff only, at a visit photo's shutter, as proof of the visit. App
      functionality.
- [ ] **Photos or videos:** homework photos, claim receipts, admissions visit photos. App functionality.
- [ ] **Contact info (name, phone number):** sign-in, and families' details entered as admissions enquiries. App
      functionality.
- [ ] **Crash data and performance data:** Firebase Crashlytics and Performance, off until turned on in the app.
      Analytics / app functionality.
- [ ] Identifiers: the push device token (App functionality). Check the current Play data-safety form so both stores
      say the same.
- [ ] Privacy policy URL: `https://zocampus.in/privacy.html` (the same as Play).

## 8. Export compliance

- [ ] Nothing to file: the app uses only the system's HTTPS, which is exempt. `ITSAppUsesNonExemptEncryption` is
      `false` in the build, so App Store Connect doesn't ask on every upload. If asked, answer "uses exempt encryption
      only".

## 9. On an iPhone (batch these with Lane R's device checks)

- [ ] Each permission prompt shows our wording, in English, Hindi and Kannada (phone language): camera (homework,
      claim receipt, visit photo), location (visit photo only, "While Using the App", never "Always"), Face ID (turning
      on unlock), photos (choosing a claim receipt from the library).
- [ ] Settings → ZoCampus → Location offers only "Never", "Ask Next Time" and "While Using the App".
- [ ] Unlock with Face ID: turn it on, background the app for over a minute, come back: the lock shows and Face ID
      opens it. Cancel → the lock stays.
- [ ] Admissions visit: photo and location recorded, the visit saves, `mockLocation` is false.
- [ ] A permission refused for good: the visit flow's "Open Settings" opens the app's page in Settings.
- [ ] Universal links: in Notes or Messages tap `https://<school>.zocampus.in/parent/...` and a `/staff/...` link:
      they open the app (staging: `<school>.staging.zocampus.in`). `/admin` and the landing page stay in Safari.
      Check the file with Apple's CDN:
      `https://app-site-association.cdn-apple.com/a/v1/zocampus.in` (and `staging.zocampus.in`).
- [ ] Push (after the Firebase Messaging change above): a circular reaches the phone; tapping it opens the right
      screen.
- [ ] Payments: Razorpay checkout opens and a test payment completes on staging.
- [ ] The date picker (apply leave) shows the iOS picker and closes after a choice.
- [ ] Hindi and Kannada screens render without clipping on a small iPhone (SE size).

## Before this works on the live site

- [ ] The CloudFront function change (`infra/modules/edge/spa_rewrite.js`: never rewrite `/.well-known/`) must be
      applied with Terraform to staging, then production (owner's OK for production). Without it the Apple file
      would be answered with the app's `index.html`.
