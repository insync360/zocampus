# iOS: the owner's checklist

The app is ready for iPhones in its code (Phase 5a, 8 Dec 2026). The settings, the permission messages, the links that
open the app and the Android-only parts are done and tested, without an Apple account or an iPhone. What is left needs
the Apple Developer account and a real iPhone. Work through the steps in order.

Each step says who does it:

- **You:** something only you can do, usually on a website, signed in as the company, or with your iPhone.
- **With Claude:** ask Claude in a session. Claude does the technical part (commands, code, settings) and tells you
  when it needs you, for example to sign in or to approve something.

## 1. Apple Developer account

- [ ] **You:** join the Apple Developer Program as an organisation, under the company's legal name. Apple asks for a
      D-U-N-S number (free from Dun & Bradstreet), and it costs USD 99 a year.
- [ ] **You:** find the **Team ID** in the account's Membership details (ten capital letters and digits). It is not a
      secret.
- [ ] **You:** in GitHub, add it as a repository **variable** named `APPLE_TEAM_ID` (Settings → Secrets and variables →
      Actions → Variables). Or give it to Claude and ask Claude to tell you exactly where to click. From the next
      deploy, links to the school sites can open the app on an iPhone.

## 2. App Store Connect

- [ ] **You:** in App Store Connect, create two apps: **ZoCampus** (bundle ID `in.zocampus.app`) and **ZoCampus
      Staging** (bundle ID `in.zocampus.app.staging`). The staging app is only for testers, never the public store.
- [ ] **With Claude:** set up uploading to the App Store. Claude adds the app's public IDs (the Apple ID, the App Store
      Connect app ID and the Team ID) to the app's settings, or sets up an App Store Connect API key with you. Nothing
      is needed for this before the account exists.

## 3. Signing the app

- [ ] **With Claude:** create the signing certificate and profiles (`eas credentials`), with the "Associated Domains"
      and "Push Notifications" features switched on. You sign in to your Apple account when asked.
- [ ] **You + Claude:** register the test iPhones. Claude sends you a link; you open it on each iPhone and install the
      small profile it offers.

## 4. Notifications (push)

- [ ] **You:** on the Apple Developer site, create an **APNs key** (Keys → +, tick "Apple Push Notifications service").
      Download the `.p8` file once and keep it safe. Never paste it into a chat or put it in the code.
- [ ] **You:** in **both** Firebase projects (staging and production), upload that key: Project settings → Cloud
      Messaging → Apple app configuration, with its Key ID and your Team ID.
- [ ] **You:** in each Firebase project, add an iOS app with the bundle ID above, and download its
      **GoogleService-Info.plist** file.
- [ ] **You + Claude:** store each file in EAS (expo.dev → the project → Environment variables) as a **file** variable
      named `GOOGLE_SERVICE_INFO_PLIST`: the staging file for staging and development, the production file for
      production. Claude can walk you through the screens. Never send these files in chat or add them to the code. The
      app checks each file belongs to the right app, and a production iPhone build won't start without its file.
- [ ] **With Claude:** the code change that makes notifications work on iPhones (adding Firebase Messaging). Until then
      an iPhone deliberately doesn't sign up for notifications, so it gets none. Ask for it once the steps above are
      done.

## 5. Building the app

- [ ] **With Claude:** build the test version for the iPhone Simulator (needs no iPhone).
- [ ] **With Claude:** build the staging version; you install it on the registered iPhones from the link Claude gives
      you.
- [ ] **With Claude:** build the production version and upload it to App Store Connect. Claude also raises the build
      number for every upload.

## 6. TestFlight (testing before the store)

- [ ] **You:** in App Store Connect → TestFlight, create an **internal testing group** (the team and the pilot schools'
      staff who use iPhones) and add the build.
- [ ] **You:** fill in the Test Information: what to test, and a contact email (support@zocampus.in).

## 7. App Store privacy answers ("App Privacy")

- [ ] **You** (Claude can draft the answers with you): say what the app collects. All of it is linked to the user,
      none of it is used for tracking:
  - **Location (precise):** admissions field staff only, when they photograph a visit, as proof of the visit. App
        functionality.
  - **Photos:** homework photos, claim receipts and admissions visit photos. App functionality.
  - **Contact info (name, phone number):** signing in, and families' details entered as admissions enquiries. App
        functionality.
  - **Crash and performance data:** Firebase Crashlytics and Performance, off until turned on. App functionality /
        analytics.
  - **Device ID:** the notification token. App functionality.
  - Keep these the same as the Google Play data-safety form.
- [ ] **You:** privacy policy URL: `https://zocampus.in/privacy.html` (the same as Play).

## 8. Export compliance (encryption question)

- [ ] **You:** nothing to file. The app only uses the phone's normal HTTPS, which is exempt, and the app already tells
      Apple so. If App Store Connect still asks, answer that it "uses exempt encryption only".

## 9. Checks on an iPhone (do these with the Android device checks)

- [ ] **You:** each permission message shows our wording, in English, Hindi and Kannada (by the phone's language):
      camera (homework, claim receipt, visit photo), location (visit photo only, "While Using the App", never
      "Always"), Face ID (turning on unlock), photos (choosing a claim receipt).
- [ ] **You:** Settings → ZoCampus → Location offers only "Never", "Ask Next Time" and "While Using the App".
- [ ] **You:** with "Precise Location" off, an admissions visit shows the accuracy warning.
- [ ] **You:** unlock with Face ID: turn it on, leave the app for over a minute, come back: the lock shows and Face ID
      opens it. Cancel, and the lock stays.
- [ ] **You:** an admissions visit records the photo and location, and saves.
- [ ] **You:** refuse a permission for good: the visit's "Open Settings" button opens ZoCampus's page in Settings.
- [ ] **You:** links: in Notes or Messages, tap a `https://<school>.zocampus.in/parent/...` link and a `/staff/...`
      link (staging: `<school>.staging.zocampus.in`). They open the app. `/admin` and the main website stay in Safari.
      **With Claude:** if they don't, Claude checks Apple's copy of the link file
      (`https://app-site-association.cdn-apple.com/a/v1/zocampus.in`).
- [ ] **You:** notifications (after the Firebase Messaging change): a circular reaches the phone, and tapping it opens
      the right screen.
- [ ] **You:** payments: the Razorpay checkout opens, and a test payment completes on staging.
- [ ] **You:** the date picker (apply leave) shows the iPhone picker and closes after you choose.
- [ ] **You:** Hindi and Kannada screens show without cut-off text on a small iPhone (SE size).

## Before the links work on the live site

- [ ] **With Claude:** apply the CloudFront change (`infra/modules/edge/spa_rewrite.js`, which stops the link file
      being replaced by the app's main page) to staging, then to production once you say yes. Until then the links
      can't open the app.
