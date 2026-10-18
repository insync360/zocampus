# Play Store app and install experience (Prompt 38)

What was built, how it behaves, and everything the owner does to publish. The Android project definition and its
build steps are in `apps/android-twa/README.md`.

## 1. Installing the app

| Where | What the person sees |
|---|---|
| **Android Chrome** (before the Play app is public) | After signing in (or a few seconds into a later visit), parents and staff get a banner "Install the app for alerts" with **Install app**, which opens Chrome's own install dialog (with screenshots). "Install app" is also in the user menu. |
| **Android Chrome** (after `playStoreLive` is switched on) | The same banner says "Get the Zocampus app from Google Play" with **Open Google Play**; the manifest names the Play app (`related_applications`), so Chrome itself prefers it. |
| **Desktop Chrome / Edge** | The banner with **Install app** (parent and staff portals); admin and accountant install from the user menu only. |
| **iPhone / iPad Safari** | No install prompt exists on iOS, so the banner shows the steps: tap Share, then "Add to Home Screen". Web push on iOS works only in the installed app. |
| **Inside an installed app** (home-screen app or the Play app) | No install offers at all. |

Rules (`src/lib/install.ts`, tested): never on first paint and never signed out; never in a support view; one question
at a time (it waits while "Get alerts on this device" is showing); "Dismiss" keeps it away for 30 days on that device,
and after the third dismissal for good.

**Notifications** are asked for in context only: right after a sign-in the shell offers "Get alerts on this device";
the browser's permission prompt opens only when the person clicks **Turn on notifications** (Prompt 15, unchanged).
Checked headless: no permission request is made on load or after sign-in without a click.

**Updates:** a new build waits; an open page that runs an older build shows **Update available → Update**, which
reloads once into the new build. A page that already runs the new build (it loaded the new `index.html`) lets the new
worker take over silently.

**Sign-out** closes notifications still on screen, clears the app icon's count and sweeps Cache Storage of anything
that is not a static build file (`src/lib/personalData.ts`). Attendance saved offline (Prompt 13) stays in its queue on
purpose; it is per person and school and only that person's session sends it.

## 2. What the service worker caches

| Request | Handling | Kept? |
|---|---|---|
| Anything under `/api/` (any method, any letter case, fetch or page load or download) | Not touched: straight to the network | Never |
| Any non-GET request (every write) | Not touched; nothing is queued or replayed by the worker | Never |
| Other sites (Google Fonts, the payment gateway), `/.well-known/*`, `/sw.js` | Not touched | Never |
| Page load of an app route (`/parent/fees`) | Network first; if no answer in 4 s, or offline, or the edge returns 5xx, the kept `index.html` | `index.html` only (a 200 HTML answer from our origin, not a redirect) |
| Page load of a real file (`/x.pdf`) | Network; offline → the offline page | Never |
| `/assets/*` (content-hashed) | Kept copy first, else network (and keep) | Yes, per build |
| Shell files (offline page, manifest, logos, two icons, entry JS/CSS) | Kept at install | Yes, per build |

One cache per build (`zocampus-app-<version>`); the version hashes every file the build serves, and older caches are
deleted when the new worker takes over. A new worker refuses to install while the old `index.html` is still being
served (the deploy uploads `sw.js` a moment before `index.html`), so a worker never holds another build's shell.

Deploy and CDN: nothing changes. `sw.js`, the manifest and `/.well-known/assetlinks.json` are unhashed files that the
existing publish script uploads `no-cache` in its *activate* phase (`aws s3 cp` infers `application/json` for the
`.json` file and includes the `.well-known/` folder); the CloudFront SPA function passes them through because their
last path segment has a dot. **No Terraform change is needed.**

## 3. Choices made (decide before the first upload)

| Surface | Options | Chosen (one constant: `shared/appIdentity.ts`) |
|---|---|---|
| Play title / home-screen name | "Zocampus", "School OS", "Zocampus School" | **Zocampus** (the agreed product name; the screens still say School OS until `dec-brand`) |
| Package id | `in.zocampus.app`, `in.zocampus.parent`, `com.zocampus.app` | **`in.zocampus.app`** (reverse of zocampus.in; one app for parents and staff). Permanent once published. |
| Host the app opens | `app.zocampus.in`, `zocampus.in` | **`app.zocampus.in`** (reserved name, already the root address, covered by the wildcard certificate and alias; works whether the bare domain later serves the app or a website) |
| Play shown on Android | `playStoreLive` false / true | **false** until the listing is public |

## 4. What the owner does

1. **Decide** the name, the package id and the app host above (or confirm them).
2. **Publish a privacy policy** at a public URL (placeholder: `https://zocampus.in/privacy.html`, in `shared/appIdentity.ts`
   and `apps/android-twa/store/listing.json`). Use a real file name such as `privacy.html`: the CloudFront function
   serves the app's `index.html` for any path without a dot, so `/privacy` on an address the app serves would show the
   app, not the policy. A static `public/privacy.html` would go out with the app; a separate site works too. Play requires one; it must cover the data in section 5. It is a legal
   text for you (and your lawyer) to write; nothing here drafts it.
3. **Create a Google Play developer account** (organisation account; one-time USD 25 fee; D-U-N-S number for an
   organisation; identity verification can take days). Not done here.
4. **Create the app** in Play Console: name Zocampus, default language English (India), App, Free.
5. **Upload key**: create it and opt in to Play App Signing (`apps/android-twa/README.md`, "Signing"). Copy the SHA-256
   fingerprints into `apps/android-twa/signing-fingerprints.json`, deploy the web app, check `assetlinks.json`.
6. **Build** the bundle (`bubblewrap build`) and upload it to **Internal testing** first. Install it on a test phone
   from the internal-testing link, then check: it opens without an address bar, a parent signs in and lands on their
   school, the next launch goes straight to the school, a staff member can type their school's address, Turn on
   notifications shows Android's permission dialog, marking a test child absent (at the demo school once it is seeded in
   production, or on staging with a staging build of the app: `apps/android-twa/README.md`) brings a push within a minute, and tapping
   it opens that child's attendance in the app.
7. **Fill in the listing** from `apps/android-twa/store/listing.json` (English, Hindi, Kannada), upload
   `store/icon-512.png`, `store/feature-graphic-1024x500.png` and the phone screenshots in `store/screenshots/`
   (taken from the demo school, invented people). Have a native speaker check the Hindi and Kannada.
8. **App content**: privacy policy URL; ads: **No**; app access: **all functionality is behind a sign-in** — give the
   reviewers working credentials **in production**, because the app only opens `app.zocampus.in` (it cannot reach
   staging). Parents sign in with a one-time code to their phone, which a reviewer can't receive, so give a **teacher**
   account with a password at the demo school (Aarambh, invented people; the only demo school the schema allows, and
   already in `apps/android-twa/schools.json`). In production it must first be seeded (`npm run db:seed --
   --demo-school-only`, run with your OK); the seed refuses demo passwords in production, so create the reviewer
   teacher through the normal staff invite, with a password only you hold (teachers have no TOTP step). Steps for the
   reviewer: open the app → Staff → school address "aarambh" → email and password. This is the one sanctioned
   production sign-in at the demo school; never give a real school's account. A reviewer parent login would need a fixed code for one
   number at the demo school, which the server does not offer today: a separate decision;
   data safety (section 5); content rating questionnaire (section 6); target audience (section 7); news app: No;
   government app: No; financial features: none of the listed ones (the app shows school fees and passes payment to the
   school's own gateway; it is not a payments app).
9. **Release** to production (staged rollout), then switch `playStoreLive` to `true` in `shared/appIdentity.ts`
   (and its test), deploy: Android browsers now point to the Play listing.
10. **Each new school**: add it to `apps/android-twa/schools.json`, bump `versionCode`, `npm run twa:manifest`,
    build and upload. Do this before the school goes live (make it a go-live checklist item): until the release
    reaches phones, that school's pages show Chrome's small address bar inside the app.

## 5. Data safety answers (from what the app really stores)

Collected (all **required** for the app to work, none optional except push and documents; **all encrypted in transit**
(HTTPS only, HSTS); **not shared** with third parties in Play's sense: the SMS/WhatsApp/email providers and the
school's payment gateway act as service providers; **no ads, no analytics SDK, no tracking**; data is processed
in India (AWS Mumbai)):

| Play category | Data type | Why it is in the app | Where in the system |
|---|---|---|---|
| Personal info | Name | App functionality, account management | `users`, `guardians`, `staff`, `students` |
| Personal info | Phone number | Sign-in codes (parents), contact | `guardians.phone`, `staff.phone`, `otp_challenges` (hashed codes) |
| Personal info | Email address | Staff sign-in; parents' contact where the school has it | `staff.email`, `guardians.email`, `users.email` |
| Personal info | Other info (date of birth, gender, admission number, APAAR id; staff PAN, UAN and ESI insurance number, stored sealed) | App functionality (school records, statutory filings) | `students`, `staff_statutory_ids` |
| Financial info | Other financial info (fees due and paid, receipts; staff salary, payslips, bank account, loans, reimbursement claims, TDS) | App functionality | `fee_*`, `payslips`, `staff_bank_accounts`, `staff_loans`, `staff_claims`, `staff_tds_entries` |
| Financial info | Purchase history | Fee payments made online through the school's gateway (no card or UPI details are seen or stored by the app) | `gateway_payments`, `fee_receipts` |
| Health and fitness | Health info (student blood group, allergies, emergency contact) | App functionality (school nurse, emergencies) | `student_health` |
| Messages | Other in-app messages (parent–teacher messages, queries) | App functionality | `thread_messages`, `query_messages` |
| Photos and videos / Files and docs | Files people pick to upload: claim receipts (photos), support-ticket attachments, homework and circular attachments; documents the school uploads (certificates, staff documents) | App functionality | `staff_claims`, support attachments, homework and circular files, `student_documents`, `staff_documents` (private S3, signed links) |
| App activity | Other user-generated content (leave requests, homework done, remarks) | App functionality | various |
| App info and performance | Diagnostics | Support tickets carry the browser's user agent, screen size, page, language and app release; server-side error reports (Sentry on the API when configured; no SDK in the app) | `support_tickets`, server |
| Messages | Other in-app messages (support tickets) | Help from the school or the platform team | `support_ticket_messages` |
| App activity | App interactions (the audit log of sensitive actions: who changed what, when) | Security, school records | `audit_log` |
| Device or other IDs | Push subscription endpoint (per browser/app install) | Notifications | `push_subscriptions` |

IP addresses are used for rate limits only as keyed hashes (`server/src/http/client-ip.ts`), not stored as addresses.
Aadhaar numbers are not stored. Not collected: location, contacts, calendar, photos from the device's gallery (only files the user picks to upload),
audio, web browsing history, installed apps, advertising ID.

Accounts: users **cannot create an account in the app**; the school creates every parent and staff account (Play's
"Does your app allow users to create an account?" → No, accounts are created by the organisation; give the deletion
route below).

Deletion: people can ask their school; the school (the data controller under DPDP) deletes or offboards through the
platform. State that in the form ("Users can request that data be deleted") and in the privacy policy, and give the
support email. If the DPDP work (Prompt 35) adds an in-app request, mention it.

## 6. Content rating (IARC questionnaire)

Category: **Reference, News or Educational**. Answers: no violence, no sexual content, no profanity, no controlled
substances, no gambling; **users can interact/exchange content: Yes** (parent–teacher messages, moderated by the
school; no public posting, no chat with strangers); shares location: No; digital purchases: No (fee payments go to the
school, not in-app purchases). Expected rating: Everyone / 3+.

## 7. Target audience and children's data

Target age groups: **18 and over** only. The users are parents and school staff; **students do not sign in**. The app
holds data *about* children (attendance, marks, health), entered by the school, which is why the privacy policy and the
DPDP consent work matter, but it is not directed at children, so it is not in the Families programme and should not
select any under-13 age group. If Play asks "Could your app unintentionally appeal to children?" answer **No** (school
administration, sign-in only, no child-facing content).

## 8. Screenshots and art

| File | Size | Use |
|---|---|---|
| `apps/android-twa/store/icon-512.png` | 512 × 512 | Play icon |
| `apps/android-twa/store/feature-graphic-1024x500.png` | 1024 × 500 | Feature graphic (draft; the mark is the existing logo) |
| `apps/android-twa/store/screenshots/phone-1…5-*.png` | 1080 × 1920 | Phone screenshots: home, attendance, fees, learning, inbox (demo school) |
| `public/screenshots/*.png` | 1080 × 1920, 1280 × 800 | Chrome's richer install dialog (three phone, one laptop) |

Recreate them with `scripts/pwa/capture-screenshots.mjs` and `scripts/pwa/render-icons.mjs` (headless Chromium).

## 9. Checks run (Prompt 38)

- Unit tests: install rules, update decisions and wiring, worker routing (cut from `public/sw.js`), sign-out clearing,
  the root-address launch rules, the manifest, `assetlinks.json` shape, the TWA definition, every icon and screenshot's
  real pixel size, the Play listing's limits, no keystore in git.
- Headless Chromium against a production build served like CloudFront (390 × 844 and 1280 × 800): no install offer
  or permission request signed out; the banner after sign-in; dismissal remembered; no API response from the worker
  and no `/api` entry in any cache; offline shell and offline page; sign-out clears notifications and caches; a push
  shows with the PNG icon and badge; the iPhone steps; no banner for admin; the deploy race refused; "Update
  available" → one reload into the new build; a reopened app is on the new build without a prompt; the root address
  remembers, forgets and ignores tampered values.
- Lighthouse 11 (the last version with the PWA category) on `/sign-in`: PWA 100 (mobile and desktop).
- **Not run:** the Android build (no JDK or Android SDK on the build machine), anything on a real phone, Digital Asset
  Links verification on a real domain, Play Console steps.
