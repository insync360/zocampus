# Admissions field visits (native app Phase 4): Design

**Status:** design approved in conversation with the owner, 8 Dec 2026. This replaces the original Phase 4
("Location") in `docs/superpowers/specs/2026-12-05-native-app-design.md`.

## Why

Schools send people door to door to find admissions: full-time sales executives, and teachers who do it some of the
time. The school can't tell today whether a visit really happened. The owner wants the visit recorded in the ZoCampus
app with **a photo of the student, taken on the spot, and the location and time where the photo was taken**, as proof
of the visit. The same leads must also flow into the office's Admissions pipeline, so the office can hand families to
people and see who brought in which admissions.

**The owner's decisions (8 Dec 2026):**
- Location is used only for the proof of a visit. Parents and teachers are never tracked.
- It lives **inside the ZoCampus app**, not a separate app.
- Leads come both ways: the office assigns them, and executives find families themselves.
- Teachers can do visits too, through a switch.
- Scope is **approach A**: leads, visits, assignment, follow-ups and stages on real data, joined to the existing
  website Admissions pipeline. Admit (creating the student, fee account and seat checks) stays as it is until full
  admissions is built (v1.1).

## Goals

1. **Record a visit** from the app: name, phone and class at least; a camera photo of the student; the location,
   accuracy and time at the moment of the photo. It works offline.
2. **Leads on real data:** created in the field or by the office; assigned, reassigned and followed up; moved through
   the pipeline stages; visible in the website's Admissions pipeline and Enquiries tabs.
3. **Assignment:**
   - The office assigns one lead or many, filtered by area or PIN code. The person gets a push notification.
   - A lead found in the field belongs to whoever created it.
4. **No double-chasing:** a phone number that already exists attaches the visit to the existing lead, and the
   executive is told who has it.
5. **Who can do visits:**
   - a new **Sales executive** staff role, which sees only the Admissions tab in the app;
   - an **"Admissions visits"** switch on any staff member, which adds the Admissions tab next to their normal tabs.
6. **Oversight:**
   - each visit shows its photo, map pin, time and person;
   - a per-person, per-day visit list;
   - a scoreboard of visits, leads and admissions per person, for the principal and admin.

## Non-goals

- **No background or continuous location.** Location is never read except at the moment of a visit photo. No routes
  are recorded, there is no live map of executives, and no location permission beyond "while using the app".
- No location for parents, teachers or students.
- **Admit stays as it is.** Creating the student, guardian and fee account, seat counts, RTE seats and admissions
  analytics on real data are v1.1. When the office marks a lead **Admitted**, it still adds the student through
  Students → Add student as today. Linking the two is optional, done by hand.
- No incentive or commission calculation. The scoreboard shows counts only.
- No separate app, and no separate website portal for executives. Executives use the app; the office uses the
  existing website Admissions screens.
- iOS is Phase 5, but nothing here may be Android-only.

## Must not happen (anti-goals)

- **A fake proof:**
  - a gallery photo, or one taken earlier;
  - a location typed in or taken later;
  - a time from the phone's clock alone.
- A child's photo taken or kept without the parent's recorded agreement.
- An executive seeing another executive's leads, or any school data beyond their own leads.
- **Location data beyond the visit:** reading location in the background, or storing it anywhere except on the visit
  record.
- One school's leads reachable from another school (the usual cross-school rule).
- A visit lost because the network was poor.

## Constraints

- All rules in CLAUDE.md "Backend phase" apply:
  - zod validation;
  - `can()` on every endpoint;
  - RLS and a `school_id`-leading index on new tables, with cross-school leak tests;
  - an idempotency key on writes;
  - audit on sensitive writes;
  - forward-only migrations compatible with the previous release;
  - an injected clock;
  - masked logs.
- **App rules:**
  - the app session carries only app roles (`shared/app-auth.ts`);
  - desk roles (admin, accountant, front office, counsellor) get no app session, and this stays true;
  - the new Sales executive role is an **app role**;
  - writes made offline go through the existing outbox (`shared/outbox.ts`) with one idempotency key per item.
- **Photos:**
  - stored with the existing S3 upload-ticket pattern (as homework and claims do), private, served by short-lived
    links;
  - the shared limits pattern: jpeg only, a size cap, resized on the phone before upload.
- **DPDP:**
  - consent is recorded before the photo;
  - the purpose is stated: proof of the visit and the admissions record;
  - retention is limited;
  - deletion runs through the existing privacy machinery where it fits (`server/src/privacy`).
- **Play:**
  - foreground location only (`ACCESS_FINE_LOCATION`, requested at the first visit photo, with a plain reason);
  - no `ACCESS_BACKGROUND_LOCATION`;
  - the data-safety form gains "Approximate and precise location, collected, not shared, for app functionality".
    This is an owner action at release.
- **Translations:** en, hi and kn for every new app string.
  - The website Admissions screens are console screens and stay in English.

## Approaches considered

| Option | What | Verdict |
|---|---|---|
| **A (picked)** | Leads, visits, assignment, follow-ups and stages on real data, joined to the existing pipeline. Admit stays as it is. | Gets executives into the field fastest, and nothing is wasted when v1.1 builds full admissions on top. |
| B | A separate field-leads list, not connected to the pipeline | Dropped. The office would keep two lists and copy between them. |
| C | Full admissions on real data now (Admit, seats, RTE, analytics) | Complete but about twice the work. It brings v1.1 forward and delays the field work. |

**Separate app or inside ZoCampus:** inside ZoCampus, as the owner chose. A teacher who does visits needs one app,
and there is one Play listing.

## How it works

### People and switches

- **New staff role `sales_executive`** (label "Sales executive"):
  - it is added to the school roles, `ROLE_PRIORITY` and `APP_ROLES`;
  - in the app it lands on the Admissions tab and sees only that tab, plus Me (leave, payslips, claims) like other
    staff;
  - on the website it has no console menus; it signs in to the app only.
- **"Admissions visits" switch** on a staff member (teacher, principal or non-teaching staff), set by admin on the
  staff profile:
  - it is a per-person flag, not a role;
  - with it on, the person's app shows an **Admissions** tab after their usual tabs;
  - with it off, the tab is gone and their open leads return to **Unassigned**, audited.
- Permissions are new `can()` actions:
  - `admissions.field.visit`: record a visit and add or edit **own** leads. Granted to `sales_executive`, and to anyone
    with the switch on.
  - `admissions.leads.assign`: assign and reassign leads. Granted to admin, counsellor and front office (the office
    roles that already have Admissions), and to the principal.
  - `admissions.leads.view_all`, `admissions.visits.view` (visits include photos) and `admissions.scoreboard.view`:
    granted to admin, counsellor and principal. Front office gets the leads but not the visit photos.

### Leads (enquiries on real data)

- **New table `admission_leads`**, the server's version of the website's `Enquiry`:
  - `school_id`, `id`;
  - child's name, child's class (from the school's classes), parent's name, parent's phone (normalised, E.164);
  - optional: area or locality, PIN code, address line, the child's current school, notes;
  - `source`: field, walk-in, phone, fair, referral, website, import;
  - `stage`: the existing `EnquiryStage` values; New → Contacted → Visited → … → Admitted / Lost, with the lost
    reason;
  - `owner_id` (nullable = unassigned), `created_by`, `next_follow_up` (date and optional time);
  - `admitted_student_id` (optional, set by hand);
  - timestamps.
- **One lead per parent phone per academic year.** This is a unique index on (school, year, phone). It is how
  duplicates are caught.
- **The website's Admissions Pipeline and Enquiries tabs switch from mock data to these.** They keep their layout, and
  the selector and action names are kept so the screens barely change (CLAUDE.md rule). Stage drag-and-drop and the
  enquiry panel's notes and follow-up become real.
- **Admit stays demo** (non-goal). Moving a card to Admitted just sets the stage; the existing Admit dialog is hidden
  for real-data schools until v1.1, with a line saying "Add the student in Students".
- **Assigning (website):**
  - select leads → **Assign to** → a person who holds `admissions.field.visit`;
  - filters for area or PIN code and Unassigned help choose;
  - the owner gets a push, "N new families to visit", which taps into the app's Admissions list;
  - reassigning is the same action, audited.

### Visits

- **New table `admission_visits`:**
  - `school_id`, `id`, `lead_id`, `visited_by`;
  - `photo_key` (nullable when the parent refused);
  - `consent`: given yes/no, parent's name as typed, consent text version;
  - `lat`, `lng`, `accuracy_m`, `location_at` (the fix's time);
  - `captured_at`: the phone's time at the photo;
  - `received_at`: the server's time on upload;
  - `mock_location` (bool), `outcome` (interested / follow up / not interested / not home), note, `next_follow_up`;
  - `device_id`.
- **Recording a visit in the app.** The flow is "Record visit" on a lead, or "New family" then "Record visit":
  1. Fill or confirm the name, phone and class.
  2. Consent:
     - "Parent agreed to the photo" with the parent's name;
     - if they say no, the photo step is skipped but location and time are still recorded.
  3. Camera opens (`expo-camera` or the image picker in camera-only mode; **no gallery**). At the shutter, the app
     reads a fresh location (`expo-location`, high accuracy, foreground).
  4. If location permission is denied, or the fix is worse than **100 m**, or older than **2 minutes**, it asks to
     turn location on or step outside, and offers "Try again". It never saves a visit without a location.
  5. Outcome, note and next follow-up date, then Save.
- **Offline.** The visit (with the photo file kept on the phone) goes into the outbox:
  - the photo uploads first through an upload ticket, then the visit is posted with the same idempotency key until
    accepted;
  - the time and place are those captured at the photo, not at upload;
  - after 7 days unsent, the app shows it as stuck.
- **Duplicates.** If the phone number already belongs to a lead this year:
  - if it is someone else's lead, the visit is attached to that lead, its owner does not change, and the app says
    "This family is already with Ravi; your visit was added";
  - the office sees a "visited by another person" flag and decides;
  - if it is the executive's own lead, the visit is simply added.
- **Checks the server adds on every visit (flags shown to the office, never silent rejections):**
  - **Late upload:** `received_at − captured_at` over 24 hours (offline is fine, but long gaps are worth a look).
  - **Clock check:** `captured_at` more than 10 minutes ahead of `received_at`.
  - **Mock location:** the mock-location flag reported by Android.
  - **Duplicate place:** two different families' visits by the same person within 30 m and 5 minutes. This can be
    genuine, for example two families in one building.

### What the office sees (website, Admissions)

- **The lead's panel:** a Visits section, newest first, showing:
  - photo, time, person, outcome, note;
  - a small static map with the pin and the accuracy circle;
  - any flags.
- **New "Visits" tab:**
  - a day picker and a person picker;
  - that person's visits for the day as a list and on one map, in time order;
  - flags highlighted.
- **New "Scoreboard" tab:** per person, for a date range:
  - visits;
  - leads created;
  - leads assigned;
  - follow-ups overdue;
  - leads Admitted;
  - flagged visits.
- **Maps:** a static map image, with no paid map service required.
  - The builder picks between an OpenStreetMap static tile service (credited), a plain lat/lng link to Google Maps,
    or a paid Maps Static API key.
  - Signing up for any paid service needs the owner's OK (CLAUDE.md).

### The app's Admissions tab (executives and anyone with the switch)

- **Today:**
  - new families assigned to me;
  - follow-ups due today (and overdue);
  - visits I recorded today;
  - "New family" and "Record visit" buttons.
- **My leads:** a list with stage, next follow-up and search. Opening a lead shows its details, visits, notes,
  stage change (the field may set only Contacted, or Lost with a reason; interest is the visit's outcome) and
  call / WhatsApp buttons.
- The person sees only **their own** leads, plus visits they recorded on someone else's lead (read-only).

### Keeping and deleting

- **Lead Admitted** and linked to a student by hand: the visit photo is kept with the lead. Later, v1.1 may copy it
  into the student record.
- **Not admitted:** visit photos are deleted at the end of the academic year's admission season. The builder sets
  this as a school setting, defaulting to 31 July, by a scheduled job. The visit record keeps its location and time
  without the photo.
- **A parent asks to delete:** the office deletes the lead's photos (audited). The existing data-request flow is
  used if it fits.
- **Locations** are kept on the visit record only, and nowhere else.

## Decisions after the builder check (8 Dec 2026)

These override anything above that says otherwise. Each is marked as the owner's or as the builder-side call (mine,
for the owner to check).

1. **Admissions module for real schools** (my call):
   - `adm` leaves `V1_1_MODULES`. It becomes switchable for real schools, **default off**; admin turns it on in
     Settings → Modules.
   - The demo school stays on mock data.
   - For real schools, Pipeline, Enquiries, Visits and Scoreboard use real data. Seats, Analytics and Admit show a
     "Coming soon" note (Admit is hidden) until v1.1.
2. **Owner of a lead** (my call):
   - One `owner_id`. It can be **anyone who works leads**: a field person (`admissions.field.visit`) or an office
     person with Admissions (admin, counsellor, front office).
   - It replaces the panel's "Counsellor" control, relabelled "Assigned to".
   - Executives' "My leads" means `owner_id = me`.
3. **Stages** (my call):
   - Unchanged: `EnquiryStage` keeps new, contacted, visit (= campus visit scheduled), applied, test, offered,
     admitted and lost.
   - A home visit is a **visit record** with an outcome, not a stage.
   - Saving a visit moves a **New** lead to **Contacted**. It never moves a lead backwards and never past Contacted.
   - In the field, people can set Contacted, or Lost with a reason. Every other stage move happens on the website.
4. **Admission year** (my call):
   - Each lead has `admission_year`, the academic year the child would join.
   - The default is the **next** academic year from 1 October to 31 March, otherwise the current one. It can be
     edited.
   - Uniqueness is (school, admission_year, phone).
   - A phone matching a **Lost** lead in the same admission year **reopens** that lead to New, owned by the person
     adding it, with the visit attached. The office sees "Reopened".
   - Rollover doesn't touch leads.
5. **Credit for an admission** (owner, 8 Dec 2026):
   - The person who **owns the lead when it is marked Admitted** gets the credit.
   - The owner at that moment is stored on the lead (`admitted_owner_id`), not worked out from the audit log, so a
     later reassignment doesn't change it.
   - Reassigning after Admitted is blocked.
6. **Consent wording** (owner):
   - I draft it, the owner approves it, and a lawyer's check is recommended before schools use it.
   - It is stored as a versioned text in en, hi and kn. The visit records the version and language shown.
   - The draft is below. The Hindi and Kannada are machine-written and need a native speaker's review.
7. **Retention** (owner, 8 Dec 2026). For a family that was not admitted:
   - **Photos** are deleted at the school's admission-season end (default **31 July**).
   - **12 months after that season end**, the lead and its visits are **anonymised**:
     - child's and parent's names, phone, address, area, PIN code, notes and visit locations are cleared;
     - the parent's name in the consent is cleared too;
     - the rows stay, with stage, source, owner, dates and outcomes, so the scoreboard counts still add up.
   - It runs as a scheduled job through the existing retention machinery (`server/src/privacy/retention.ts`), audited.
   - **Admitted leads** keep their data. Photos of an Admitted lead never linked to a student follow the same 12
     months.
8. **Offline visits are never dropped** (my call):
   - Visits use the outbox with **no 7-day expiry**: a per-item-type TTL in `shared/outbox.ts`. Attendance keeps its
     7 days.
   - After 3 days unsent, the app shows the visit as stuck, with "Try again".
   - "Discard" needs a confirmation that says the proof will be lost.
9. **Front office** (my call): it gets the leads and assigning but not visit photos or locations. This is enforced in
   `can()` code, since front office isn't a column in the permission table.

### Consent text (draft v1, for the owner's approval)

The executive reads it to the parent, then taps "Parent agreed" and types the parent's name.

- **en:** "To show the school that I visited you today, I'd like to take one photo of your child. It is seen only by
  the school's admissions team. If your child does not join the school, the photo is deleted after the admissions
  season, and your details within a year after that. Is that all right?"
- **hi** (machine draft): "स्कूल को यह दिखाने के लिए कि मैं आज आपसे मिलने आया/आई, मैं आपके बच्चे की एक फ़ोटो लेना चाहता/चाहती हूँ। इसे
  केवल स्कूल की प्रवेश टीम देखती है। अगर आपका बच्चा स्कूल में नहीं आता, तो फ़ोटो प्रवेश सत्र के बाद हटा दी जाती है, और आपकी जानकारी
  उसके एक साल के अंदर। क्या यह ठीक है?"
- **kn** (machine draft): "ನಾನು ಇಂದು ನಿಮ್ಮನ್ನು ಭೇಟಿ ಮಾಡಿದ್ದೇನೆ ಎಂದು ಶಾಲೆಗೆ ತೋರಿಸಲು, ನಿಮ್ಮ ಮಗುವಿನ ಒಂದು ಫೋಟೋ ತೆಗೆಯಲು ಬಯಸುತ್ತೇನೆ. ಇದನ್ನು
  ಶಾಲೆಯ ಪ್ರವೇಶ ತಂಡ ಮಾತ್ರ ನೋಡುತ್ತದೆ. ನಿಮ್ಮ ಮಗು ಶಾಲೆಗೆ ಸೇರದಿದ್ದರೆ, ಪ್ರವೇಶ ಅವಧಿಯ ನಂತರ ಫೋಟೋವನ್ನು ಅಳಿಸಲಾಗುತ್ತದೆ, ಮತ್ತು ನಿಮ್ಮ
  ವಿವರಗಳನ್ನು ಅದರ ನಂತರ ಒಂದು ವರ್ಷದೊಳಗೆ. ಇದು ಸರಿಯೇ?"

## Testing

- Unit tests:
  - the duplicate-phone rule;
  - the flag rules: late upload, clock, mock, duplicate place;
  - consent with no photo;
  - the permission matrix for every role, plus the switch.
- Integration (real Postgres):
  - cross-school leak tests for leads, visits and photos;
  - an executive can't read another executive's leads;
  - assignment audit;
  - the switch turning off returns leads to Unassigned;
  - idempotent visit replay.
- App (Jest):
  - the visit flow with camera and location mocked: denied permission, low accuracy, a stale fix, offline outbox
    replay;
  - the duplicate message;
  - the tab appears or disappears with the switch and the role.
- Website (Chrome):
  - pipeline on real data;
  - assign and push;
  - the Visits tab and Scoreboard as admin and principal;
  - front office sees leads but no photos.
- Owner phone test (batched after Phase 5):
  - record a visit at home with a photo, and one with location off, then turn it on;
  - an offline visit uploading later;
  - check it in the website's Visits tab.

## Left to the builder

- **Table and column names, and endpoint shapes**, following existing patterns: `server/src/routes/*`, the
  `shared/api/endpoints` factories, and the upload tickets from homework and claims.
- **The camera library:** `expo-camera` or `expo-image-picker` in camera-only mode, as long as gallery picking is
  impossible. Also the jpeg size cap and resize, around 1600 px and under 1 MB.
- **The static map choice,** within the rule above.
- **The admission-season end setting's** default and where it lives.
- **How the website's mock-backed Admissions screens switch to real data** (as was done for earlier modules), and
  which demo-only pieces (Seats, Analytics, Admit) stay on mock data with a "demo" note.

## Owner decisions during the build (8 Dec 2026)

1. The principal gets the Admissions menus on the website by default (`DEFAULT_MENU_ROLES.adm` includes principal).
2. Only **admin** turns a staff member's "Admissions visits" switch on or off (`admissions.field.manage` = admin).
3. Visiting an **unassigned** family makes the visitor its owner (audited, reason `field_visit`). Kept.
4. The files bucket's 90-day copy of deleted objects is **kept**: no storage change for visit photos.
