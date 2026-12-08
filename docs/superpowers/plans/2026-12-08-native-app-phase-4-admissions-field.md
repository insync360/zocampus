# Native app, Phase 4 (Admissions field visits): Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Field staff record admissions visits in the ZoCampus app (a camera photo of the student, plus the location
and time at the shutter, with the parent's consent). Leads become real data in the website's Admissions pipeline,
where the office assigns them and sees the visits and a scoreboard.

**Architecture:**
- **Lane A1** fixes the contract first, so the other lanes can start against it:
  - shared types, rules and endpoint factories in `shared/`;
  - roles, permissions and the module switch;
  - the migration and the leads API.
- Then three lanes run in parallel worktrees:
  - **A2:** visits API, photos, flags, push and retention;
  - **W:** the website's Admissions screens on real data, the Visits and Scoreboard tabs, and the staff switch;
  - **M:** the app's Admissions tab and the visit flow.

**Tech Stack:** As in Phases 1–3. New app packages, pinned with `npx expo install`:
- `expo-location`, foreground only;
- `expo-image-manipulator`, to resize before upload.

The camera is the existing `expo-image-picker` in camera-only mode (`launchCameraAsync`). Its gallery entry point is
never used.

**Spec:** `docs/superpowers/specs/2026-12-08-admissions-field-visits-design.md`. Its section "Decisions after the
builder check" overrides the earlier sections.

## Global Constraints

- **Server rules** from CLAUDE.md "Backend phase":
  - zod on every input;
  - `can()` on every endpoint;
  - RLS and a `school_id`-leading index on each new table, with cross-school leak tests;
  - an Idempotency-Key on writes;
  - audit for assign, reassign, stage change, the switch, photo delete and anonymise;
  - forward-only migrations compatible with the previous release;
  - an injected clock, IST;
  - masked logs: never a phone number, name or coordinates.
- **Migration number:** write it as `server/db/migrations/0043_admissions_field.sql`. The main session renumbers at
  merge if needed.
- **Roles:** a new school role, `'sales_executive'`:
  - in `SCHOOL_ROLES`, in `ROLE_PRIORITY` just before `'parent'`, and in `APP_ROLES`;
  - scope `'self'`;
  - **not** a desk role.
- **Desk roles stay without app sessions:** admin, accountant, front_office and counsellor.
- **Permissions**, as actions in `shared/permissions.ts`:
  - `admissions.field.visit`: `sales_executive`, plus any staff member whose `staff.admissions_field = true`. The flag
    is read in `can()`; it is not a role.
  - `admissions.leads.work`, for owning leads, notes and stage changes on the website: admin, counsellor,
    front_office, principal.
  - `admissions.leads.assign`: admin, counsellor, front_office, principal.
  - `admissions.leads.view_all`: admin, counsellor, front_office, principal.
  - `admissions.visits.view` (photos and locations): admin, counsellor, principal. **Not** front_office.
  - `admissions.scoreboard.view`: admin, counsellor, principal.
- **Module:**
  - `'adm'` leaves `V1_1_MODULES`. It becomes switchable for real schools and is **off by default**.
  - The demo school stays on mock data.
  - For real schools, Seats, Analytics and Admit show "Coming soon" (Admit is hidden).
- **Constants** (exact, in `shared/admissions-field.ts`):

  | Constant | Value |
  |---|---|
  | `MAX_FIX_ACCURACY_M` | `100` |
  | `MAX_FIX_AGE_MS` | `120_000` |
  | `LATE_UPLOAD_MS` | `24 * 3600_000` |
  | `CLOCK_AHEAD_MS` | `10 * 60_000` |
  | `DUP_PLACE_M` | `30` |
  | `DUP_PLACE_MS` | `5 * 60_000` |
  | `VISIT_STUCK_AFTER_MS` | `3 * 24 * 3600_000` |
  | `VISIT_PHOTO_MAX_BYTES` | `1_000_000` |
  | `VISIT_PHOTO_MAX_EDGE_PX` | `1600` |
  | `VISIT_PHOTO_TYPES` | `['image/jpeg']` |
  | `CONSENT_VERSION` | `'v1'` |
  | `DEFAULT_SEASON_END` | `'07-31'` |
  | `ANONYMISE_AFTER_MONTHS` | `12` |
- **Consent text:** v1, exactly as in the spec's "Consent text (draft v1)". It lives in
  `shared/locales/{en,hi,kn}` under `native.admissions.consent`.
- **Location:** read only at the shutter, through `expo-location` `getCurrentPositionAsync` with
  `Accuracy.Highest`.
  - Never `watchPositionAsync`.
  - Never background permissions. The plugin is configured with `isAndroidBackgroundLocationEnabled: false`.
  - The permission text: "ZoCampus uses your location only when you photograph an admissions visit, as proof of the
    visit."
- **Translations:** app strings in en, hi and kn together. Website Admissions screens stay English (console).
- **Mobile tests** run with `npx jest --maxWorkers=2`. Never run the full root suite in a lane; run the touched
  files.

## Review Focus

1. **Two executives add the same family offline,** then both sync. Expected: one lead; both visits attached; the
   second person's app shows "already with <name>". (A2 test.)
2. **The switch is turned off while a person has queued visits.** Expected: visits **captured before** the switch-off
   are accepted (`captured_at < staff.admissions_field_off_at`); later ones are refused with
   `403 field_access_removed`; the app keeps the refused visit as stuck with a clear message. (A2 and M tests.)
3. **The app is killed between the shutter and Save.** Expected: no half-saved visit. Reopening the lead shows no
   visit. The captured photo file is cleaned up. (M test.)
4. **Admission year at the boundary,** in IST:
   - 30 Sep 2026 23:59 → `2026-27`;
   - 1 Oct 2026 00:00 → `2027-28`;
   - 31 Mar 2027 → `2027-28`;
   - 1 Apr 2027 → `2027-28`.

   (A1 test.)
5. **Phone formats:** `+91 98765 43210`, `098765 43210`, `9876543210` and `91-9876543210` are all one family.
   Expected: `normaliseIndianMobile` gives `+919876543210` for each, and refuses landlines or short numbers with a
   field error. (A1 test.)

---

## Lanes and order

| Lane | Work | Depends on |
|---|---|---|
| A1 | Contract: shared types/rules/endpoints, roles, permissions, module, migration, leads API | — |
| A2 | Visits API, photos, flags, assign push, retention job | A1 merged |
| W | Website Admissions on real data, Visits and Scoreboard tabs, staff switch | A1 merged |
| M | App Admissions tab, visit flow, outbox per-type TTL | A1 merged |

A2, W and M run in parallel. W and M run against A1's contract, using A1's fixtures where A2's endpoints aren't
merged yet.

---

## Lane A1: Contract, roles, leads API

### Task A1.1: Shared rules and contract

**Files:**
- Create:
  - `shared/admissions-field.ts`: constants, types, pure rules;
  - `shared/api/endpoints/admissions.ts`: endpoint factories for every route below, A2's included;
  - `shared/__tests__/admissions-field.test.ts`.
- Modify: `shared/auth.ts`, `shared/app-auth.ts`, `shared/permissions.ts`, `shared/modules.ts`, `shared/menus.ts`.

**Interfaces (Produces):**
- Types:
  - `LeadSource = 'field'|'walk_in'|'phone'|'fair'|'referral'|'website'|'import'`
  - `VisitOutcome = 'interested'|'follow_up'|'not_interested'|'not_home'`
  - `VisitFlag = 'late_upload'|'clock_ahead'|'mock_location'|'duplicate_place'`
- `ApiLead`:
  - `{ id, childName, classApplying, parentName, phone, area?, pinCode?, address?, currentSchool?, source, stage:
    EnquiryStage, lostReason?, ownerId: string|null, ownerName: string|null, createdBy, admissionYear: string,
    nextFollowUp: ISODate|null, followUpTime?: string, admittedOwnerId: string|null, admittedStudentId: string|null,
    reopened: boolean, visitedByOthers: boolean, notes: {at,by,text}[], createdAt, updatedAt }`
  - `EnquiryStage` is the existing union from `src/mock/types.ts`, moved into `shared/admissions-field.ts`. The web
    mock re-exports it.
- `ApiVisit`:
  - `{ id, leadId, visitedBy, visitedByName, hasPhoto: boolean, consent: { given: boolean, parentName: string|null,
    version, lang }, lat, lng, accuracyM, locationAt, capturedAt, receivedAt, mockLocation, outcome, note?,
    nextFollowUp?, flags: VisitFlag[] }`
  - `lat` and `lng` are null in front_office responses.
- `VisitInput` (POST body):
  - `{ lead: { id?: string; childName; classApplying; parentName; phone; area?; pinCode?; address?; currentSchool? },
    visit: { clientId: string (uuid); photoUploadId: string|null; consent; lat; lng; accuracyM; locationAt;
    capturedAt; mockLocation; outcome; note?; nextFollowUp? } }`
- Functions:
  - `normaliseIndianMobile(raw: string): string | null`, giving `+91XXXXXXXXXX`.
  - `defaultAdmissionYear(nowIst: Date): string`, giving `'2027-28'`.
  - `stageAfterVisit(stage: EnquiryStage): EnquiryStage`: new → contacted; otherwise unchanged.
  - `fieldMayMove(from: EnquiryStage, to: EnquiryStage): boolean`: only → contacted (from new), or → lost.
  - `fixProblem(fix: { accuracyM: number; locationAt: number }, shutterAt: number): 'no_fix'|'inaccurate'|'stale'|null`
  - `visitFlags(v: { capturedAt; receivedAt; mockLocation; lat; lng; leadId }, sameDaySamePerson: Array<{ lat; lng;
    capturedAt; leadId }>): VisitFlag[]`
  - `distanceM(a, b)` (haversine).
- **Endpoints**, all under `/v1/admissions`:

  | Method | Path | Purpose / shape |
  |---|---|---|
  | GET | `/leads` | Query: `mine`, `stage`, `ownerId`, `unassigned`, `area`, `pin`, `q`, `year`, `cursor`. Returns `Page<ApiLead>` |
  | POST | `/leads` | Office create |
  | PATCH | `/leads/:id` | |
  | POST | `/leads/:id/notes` | |
  | POST | `/leads/assign` | `{ leadIds: string[]; ownerId: string \| null }` |
  | GET | `/assignees` | `{ id, name, field: boolean }[]` |
  | POST | `/visits/upload` | Returns `{ uploadId, url, fields, key }` |
  | POST | `/visits` | Body `VisitInput`. Returns `{ lead: ApiLead; visit: ApiVisit; duplicateOwnerName: string \| null; reopened: boolean }` |
  | GET | `/leads/:id/visits` | |
  | GET | `/visits` | Query: `personId`, `date` |
  | GET | `/visits/:id/photo` | Returns `{ url, expiresAt }` |
  | GET | `/scoreboard` | Query: `from`, `to`. Returns `ScoreRow[]` |
  | PUT | `/staff/:id/field` | `{ on: boolean }` |

  `ScoreRow = { personId, name, visits, leadsCreated, leadsAssigned, followUpsOverdue, admitted, flaggedVisits }`.

- [ ] **Step 1:** Write the failing tests in `shared/__tests__/admissions-field.test.ts`:
  - **Review Focus 4 and 5:** the admission-year boundary and the phone-format cases exactly as listed.
  - `stageAfterVisit`: new → contacted; offered → offered.
  - `fieldMayMove`: new → contacted true; contacted → lost true; contacted → admitted false; lost → new false.
  - `fixProblem`:
    - accuracy 100 → null; 101 → `'inaccurate'`;
    - age 120 000 ms → null; 120 001 → `'stale'`.
  - `visitFlags`:
    - received 24 h + 1 ms after capture → `late_upload`;
    - captured 10 min + 1 ms after received → `clock_ahead`;
    - mock → `mock_location`;
    - another lead 29 m away and 4 min apart → `duplicate_place`;
    - the same lead → no flag.
  - **Permissions:**
    - `sales_executive` has `admissions.field.visit` and nothing from the console;
    - front_office lacks `admissions.visits.view`;
    - `appLandingRole(['sales_executive'])` is `'sales_executive'`;
    - `appLandingRole(['counsellor'])` is `null`.
  - **Modules:** `'adm'` is not in `V1_1_MODULES`; a real school's default modules don't include `'adm'`.
- [ ] **Step 2:** Run `npx vitest run shared/__tests__/admissions-field.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement. Update the permission matrix, `ROLE_SCOPES` and the menus. `sales_executive` gets no web
  menus; the web sign-in sends that role to "Use the ZoCampus app".
- [ ] **Step 4:** Run the test plus `shared/__tests__` permission, menus and app-auth tests. Expected: PASS. Run
  `npm run typecheck`.
- [ ] **Step 5:** Commit: "Admissions field: shared contract, role and permissions".

### Task A1.2: Migration and leads API

**Files:**
- Create:
  - `server/db/migrations/0043_admissions_field.sql`;
  - `server/src/db/admissions-schema.ts`;
  - `server/src/admissions/leads.ts`;
  - `server/src/routes/admissions.ts`;
  - `server/src/routes/admissions-schemas.ts`;
  - tests in `server/src/admissions/__tests__/`.
- Modify: `server/src/db/core-schema.ts` (staff gains `admissions_field boolean not null default false` and
  `admissions_field_off_at timestamptz null`), the routes index, and `can()` (the flag check), and the
  role-assignment validation so staff can be given `sales_executive`.

**Schema:**
- `admission_leads`:
  - columns as in `ApiLead`, plus `school_id`, `phone_e164`, `admitted_owner_id`, `anonymised_at`;
  - unique (`school_id`, `admission_year`, `phone_e164`) where `anonymised_at is null`;
  - indexes (`school_id`, `owner_id`, `stage`) and (`school_id`, `admission_year`);
  - RLS like the other school tables.
- `admission_lead_notes`.
- `admission_visits`:
  - columns as in `ApiVisit`, plus `school_id`, `photo_key`, `client_id` (unique per school, for idempotency) and
    `device_id`;
  - index (`school_id`, `visited_by`, `captured_at`).
- All three tables are created here; A2 fills in `admission_visits`' behaviour.

**Rules:**
- `GET /leads?mine=1` returns only `owner_id = me`. Anything wider needs `view_all`.
- Assigning is allowed only to someone holding `admissions.field.visit` or `admissions.leads.work`; otherwise
  `422 not_assignable`.
- Reassigning an Admitted lead → `409 admitted_locked`.
- Moving to Admitted sets `admitted_owner_id = owner_id`.
- Office stage moves are free. Field users go through `fieldMayMove`.
- `PUT /staff/:id/field {on:false}`:
  - sets `admissions_field = false` and `admissions_field_off_at = now`;
  - returns that person's open, non-Admitted leads to Unassigned;
  - is audited.

- [ ] **Step 1:** Write the failing integration tests (real Postgres):
  - cross-school leak for both tables;
  - an executive reading `/leads` sees only their own;
  - assigning to a non-assignable person → 422;
  - Admitted sets `admitted_owner_id`, and a later reassign → 409;
  - switch off → leads unassigned and audited;
  - office create with a duplicate phone in the same year → `409 duplicate_lead` with the existing id and owner name;
  - the same phone in another admission year → allowed;
  - front_office GET has no visit coordinates (once A2 adds visits; leave a pending test).
- [ ] **Step 2:** Run `npx vitest run server/src/admissions`. Expected: FAIL.
- [ ] **Step 3:** Implement the migration, schema, `leads.ts` and routes, with zod schemas from the shared contract.
- [ ] **Step 4:** Tests pass. Run `npm run typecheck`, `npm run lint`, and the existing permission and app-auth suites
  touched by the new role.
- [ ] **Step 5:** Commit: "Admissions field: leads on real data".

---

## Lane A2: Visits, photos, flags, push, retention

**Files:**
- Create: `server/src/admissions/visits.ts`, `server/src/admissions/photos.ts`, `server/src/admissions/retention.ts`,
  and tests.
- Modify:
  - `server/src/routes/admissions.ts`;
  - `server/src/privacy/retention.ts` (register the job);
  - the school settings schema (`admissions.seasonEnd`, default `DEFAULT_SEASON_END`);
  - the push fan-out (assign notification).

**Rules:**
- `POST /visits/upload` follows `requestReceiptUpload` in `server/src/hr/claims.ts`:
  - key `admissions/<school>/<visitor>/<uploadId>.jpg`;
  - type `image/jpeg`;
  - at most `VISIT_PHOTO_MAX_BYTES`.
- `POST /visits` (needs `admissions.field.visit`) runs in one transaction:
  1. Normalise the phone.
  2. Find a lead for (school, admission year from `defaultAdmissionYear(capturedAt)`, phone):
     - **none:** create it with source `field`, owner = visitor;
     - **Lost:** reopen to New with owner = visitor and `reopened = true`;
     - **someone else's:** attach, set `visited_by_others`, and return `duplicateOwnerName`.
  3. Insert the visit, idempotent on `client_id`. A replay returns the first result.
  4. Apply `stageAfterVisit`.
  5. Compute the flags.
- **Switch-off rule (Review Focus 2):** if the visitor lacks the permission now but had the flag with
  `capturedAt < admissions_field_off_at`, accept. Otherwise `403 field_access_removed`.
- **Validation:**
  - consent given with no photo → allowed;
  - a photo with no consent → `422 consent_required`.
- **Photo GET:** needs `admissions.visits.view`; a 5-minute signed URL; audited view.
- **Assign push:** the owner gets "N new families to visit" with link `/staff/admissions`, via the existing fan-out.
  It is batched per assign call.
- **Retention job** (daily):
  - for leads not Admitted, past the season end that follows their admission year: delete the photo objects and null
    `photo_key`;
  - past season end plus `ANONYMISE_AFTER_MONTHS`: clear the names, phone, address, area, PIN, notes text, visit
    lat/lng and consent parent name, and set `anonymised_at`;
  - Admitted leads never linked to a student follow the same 12 months;
  - everything is audited.

- [ ] **Step 1:** Write the failing tests:
  - **Review Focus 1:** two visitors post the same phone concurrently → one lead, two visits.
  - **Review Focus 2:** the switch-off rule, both sides of `admissions_field_off_at`.
  - A replayed `client_id` → the same visit id, no second row.
  - Reopen a Lost lead.
  - Each flag end to end.
  - Photo without consent → 422.
  - Front_office lead/visit reads have null coordinates and no photo access.
  - Retention with an injected clock: the photo is deleted on 1 Aug, the lead anonymised the next 1 Aug, Admitted kept.
  - The push is sent once per assign call, with no phone or name in the payload.
- [ ] **Step 2:** Run them; they FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npx vitest run server/src/admissions server/src/privacy`, typecheck and lint.
- [ ] **Step 5:** Commit: "Admissions field: visits, photos, flags, retention".

---

## Lane W: Website

**Files:**
- Create: `src/data/admissions/*` (queries and mutations over the shared endpoints), `VisitsTab.tsx`,
  `ScoreboardTab.tsx` and `VisitList.tsx` in `src/pages/admin/admissions/`.
- Modify:
  - `AdminAdmissions.tsx`, `PipelineTab.tsx`, `EnquiriesTab.tsx`, `EnquiryPanel.tsx`, `NewEnquiryPanel.tsx`;
  - the staff profile: the "Admissions visits" switch and the role picker gaining Sales executive;
  - Settings → Modules: Admissions switchable.

**Rules:**
- Real schools read and write through `src/data/admissions`; the demo school keeps `src/mock`. Follow how earlier
  modules switched over (`src/data/source.ts`), keeping selector and action names.
- **Panel:**
  - "Counsellor" becomes "Assigned to";
  - a Visits section shows the photo (from `/visits/:id/photo`), time, person, outcome, flags and a map link;
  - flags show as warn pills with a one-line explanation each.
- **Map:** no paid service. Show the coordinates with an "Open in Google Maps" link
  (`https://www.google.com/maps?q=<lat>,<lng>`) plus the accuracy in metres. A static map image is out of scope.
- **Assign:** bulk selection in Enquiries → "Assign to" → the `/assignees` list (field people marked). Filters:
  Unassigned, area, PIN code.
- **Visits tab:** person and day pickers; a time-ordered list with photos and flags.
- **Scoreboard tab:** a date range and a table of `ScoreRow` with a totals row.
- **Front office:** sees the leads and Assign, but no Visits tab, photos or coordinates.
- **Real schools:** Seats and Analytics show "Coming soon", Admit is hidden, and Admitted shows "Add the student in
  Students".

- [ ] **Step 1:** Write the failing tests (Vitest and Testing Library, following the existing `src` tests):
  - the panel renders visits and flags from fixture data;
  - front_office sees no Visits tab or photo;
  - bulk assign calls the endpoint with the selected ids;
  - Admit is hidden for a real school;
  - Scoreboard totals add up.
- [ ] **Step 2:** Run them; they FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests and `npm run typecheck`. Do a Chrome check against dev with the seed: as admin,
  principal and front office, the golden path plus one failure.
- [ ] **Step 5:** Commit: "Admissions field: website pipeline on real data, visits and scoreboard".

---

## Lane M: App

**Files:**
- Create:
  - `apps/mobile/app/(staff)/admissions/` (`_layout.tsx` as a Stack, `index.tsx` for Today and My leads,
    `[leadId].tsx`, `visit.tsx`);
  - `src/data/staff/admissions.ts`;
  - `src/components/admissions/*`;
  - `__tests__/admissions-*.test.tsx`.
- Modify:
  - `src/data/staff/tabs.ts`: a `admissions` tab; role `sales_executive` → `['admissions', 'me']`; other staff roles
    add `admissions` when `/v1/me` reports `admissionsField: true` or the role is `sales_executive`;
  - `shared/outbox.ts`: a per-item-type TTL (`ttlMs?: number | null` on `NewOutboxItem`; `null` = never expires;
    attendance unchanged at `OUTBOX_TTL_MS`);
  - `app.config.ts`: the `expo-location` plugin with the permission text and `isAndroidBackgroundLocationEnabled:
    false`;
  - the root routing for the `sales_executive` landing;
  - `shared/locales` under `native.admissions.*`.

**Visit flow (`visit.tsx`):**
1. Lead fields, prefilled for an existing lead. The phone is validated with `normaliseIndianMobile`.
2. Consent screen:
   - shows the v1 consent text in the app language, and the parent's name;
   - buttons "Parent agreed" and "Parent said no to the photo".
3. If agreed: `launchCameraAsync`, then read location at once. If refused: read location only.
4. Check `fixProblem`:
   - on a problem, show "Turn on location / step outside" with **Try again**;
   - permission denied → explain and open settings;
   - the visit is never saved without a fix.
5. Resize the photo with `expo-image-manipulator` to ≤ `VISIT_PHOTO_MAX_EDGE_PX` as jpeg, at a quality that keeps it
   ≤ `VISIT_PHOTO_MAX_BYTES`.
6. Outcome, note, next follow-up, then **Save**. Save writes one outbox item with `ttlMs: null` holding the local
   photo URI and the `VisitInput` (`clientId` a uuid).
7. The flush uploads the photo through `/visits/upload`, then posts `/visits` with the same Idempotency-Key.

**After sending:**
- The result's `duplicateOwnerName` shows "This family is already with <name>; your visit was added".
- `403 field_access_removed` is a permanent failure. It shows "You can no longer record visits. Ask the office."
  The item is kept as stuck.
- Items older than `VISIT_STUCK_AFTER_MS` show as stuck, with Try again. Discard needs a confirmation that says the
  proof will be lost.

**Mock location:** read `mocked` from the location result (Android); default false.

- [ ] **Step 1:** Write the failing tests:
  - **Tabs:**
    - `sales_executive` sees Admissions and Me only;
    - a teacher with `admissionsField` sees their tabs plus Admissions;
    - without it, no Admissions tab.
  - **Visit flow** (location and camera mocked):
    - accuracy 150 → the Try again screen and nothing saved;
    - permission denied → the settings prompt;
    - agreed, photo and fix → one outbox item with `ttlMs: null`;
    - refused photo → an item with `photoUploadId: null` and a location.
  - **Review Focus 3:** unmount between the shutter and Save → no outbox item, and the temp photo is deleted.
  - **Outbox:**
    - a `ttlMs: null` item survives 30 days;
    - an attendance item still expires at 7 days;
    - a stuck item after 3 days shows Try again.
  - **Messages:** the duplicate message; `403 field_access_removed` → the stuck message.
  - **Lists:** My leads lists only what `/leads?mine=1` returns; Today groups new, due and visits.
- [ ] **Step 2:** Run them; they FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the touched tests, then the full mobile suite once (`--maxWorkers=2`), typecheck and oxlint.
  Check that `npx expo config --type introspect` shows `ACCESS_FINE_LOCATION` and no `ACCESS_BACKGROUND_LOCATION`.
- [ ] **Step 5:** Commit: "Admissions field: app tab and visit flow".

---

## Done for Phase 4 when

- A1, A2, W and M are merged and each is reviewed. The full root and mobile suites are green on main.
- The seed has one real-data school with Admissions on, a sales executive (Kiran) and a teacher with the switch, so
  the Chrome checks and the batched owner test have data.
- The owner's checks join the batched test after Phase 5:
  - a home visit with a photo;
  - location off, then on;
  - an offline visit;
  - the website's Visits tab and Scoreboard.
