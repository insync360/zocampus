# School OS: backend build playbook (production v1)

This playbook has 42 prompts: Prompt 0 plus 41 build prompts, in build order, across 10 phases. Together they take the finished UI (Prompts 0–35 of `School-OS-UI-Build-Prompts.md`) to a production product that runs 10 real schools.

- **What to build:** the requirements are in `docs/PRD.md`. Requirement IDs such as FEE-3 are cited in each prompt.
- **How to build it:** the technical design is in `docs/superpowers/specs/2026-10-02-backend-platform-design.md`.
- **How we work:** the working rules are in `CLAUDE.md` under "Backend phase".

## How to use this

1. Paste **Prompt 0** at the start of every session, and again whenever the builder drifts.
2. Paste **one prompt per message**, in order. The main session splits the prompt into the parallel lanes it lists, runs each lane in a subagent in its own git worktree, reviews and verifies the result, merges it, and updates the status board.
3. A prompt is finished only when every item in its **Done when** list is true. That includes a clean code review, passing tests, and a check in Chrome for anything a user can see.
4. **Stop at each phase gate.** At the end of every phase the main session reports what you can now check, and waits for your go-ahead before starting the next phase.
5. For a fix, use the fix template at the end. Never send a fix and a new feature in the same message.
6. Each prompt ends with the same line: *follow Prompt 0, don't change other modules, don't restyle screens*. Keep it there.

## What you can check after each phase

| Phase | Prompts | Weeks | You can check |
|---|---|---|---|
| 1 Foundation | 1–6 | 1–2 | The staging URL is live; real sign-in as each demo role; the leak tests pass |
| 2 Platform and onboarding | 7–11 | 3–4 | Onboard a test school, import its people, take it to UAT; Students and Staff run on real data |
| 3 Daily operations | 12–15 | 5 | A teacher marks a register on a phone; the parent gets a push; the timetable is on real data |
| 4 Fees | 16–20 | 6–7 | Counter and online payments give gapless receipts; day-end matches; the parent sees fees paid |
| 5 Communication | 21–24 | 8 | Circulars by push; SMS and WhatsApp capped and costed; messages, PTM, homework, syllabus |
| 6 Academics | 25–27 | 9 | Marks to moderation to publish; frozen report cards; dashboards on real data |
| 7 HR and payroll | 28–30 | 10 | A locked payroll, published payslips, bank and EPF exports |
| 8 Platform business | 31–33 | 10 | Margin per school, a GST invoice, support access, status page |
| 9 Compliance and hardening | 34–38 | 11 | Year rollover, DPDP, VAPT fixed, load and restore drills, Play Store app |
| 10 Launch | 39–41 | 11–12 | 2 pilot schools live, then all 10 |

---

## Prompt 0: Backend context (paste first, and again whenever the builder drifts)

```
You are building the production backend and platform for "School OS" (repo: zocampus), a multi-school product that runs the day-to-day operation of Indian K-12 schools. The UI is COMPLETE (React 19 + Vite + TypeScript + Tailwind v4 + shadcn/ui, mock data in src/mock, zustand store in src/store). Your job is to make it real, phase by phase, without redesigning it.

SOURCE OF TRUTH, IN ORDER: this prompt → CLAUDE.md ("Backend phase" first, then the UI rules) → docs/PRD.md (requirement IDs) → docs/superpowers/specs/2026-10-02-backend-platform-design.md. If two conflict, follow the earlier one and flag the conflict.

FIXED DECISIONS (do not re-decide):
- Customers: one customer = one school (tenant). 10 schools at launch. ₹10,000/school/month + GST. Margin target 80–85%.
- Hosting: AWS Mumbai (ap-south-1), weekly snapshot copies to Hyderabad (ap-south-2). All data stays in India.
- Stack: CloudFront + S3 for the React app; Node 22 + Hono (TypeScript) API on 2 × EC2 t4g.small behind an Application Load Balancer; RDS PostgreSQL 16 (db.t4g.small, 7-day point-in-time recovery); Drizzle ORM + SQL migrations; pg-boss job queue in Postgres; S3 private bucket (signed URLs only); SES email; Terraform for infrastructure; GitHub Actions for CI/CD. NO NAT gateway, NO Redis, NO Cognito.
- Repo layout: src/ (React app, plus the new /platform routes), server/ (API, jobs, migrations, seeds), shared/ (types, zod schemas, pure business rules: fees, grades, format, permissions).
- Auth: our own small module on Hono + pg (Better Auth was dropped on 3 Oct 2026 because it stores session tokens and OTP codes in plain text). Session tokens and codes hashed at rest; passwords with node:crypto scrypt. Parents: phone + one-time code (WhatsApp, falling back to SMS), 180-day sliding sessions. Staff: invite + password (TOTP optional per school for admin/accountant). Platform team: email + password + TOTP always. HTTP-only cookies.
- Isolation: school_id comes from the session only. Every school table has row-level security (SET LOCAL app.school_id per transaction; app connects as app_user without BYPASSRLS) and a school_id-leading index. Only /platform/* uses the platform_app role.
- Money: integer paise; append-only ledger; gapless receipt and invoice series per school per financial year (locked counter row, same transaction); never edit or delete a financial record, reverse it.
- Writes: one transaction + idempotency key; payment webhooks signature-checked and idempotent; sensitive writes go to the append-only audit_log.
- Messaging: push and in-app by default (free). SMS/WhatsApp through provider adapters, logged per send with provider cost and billed amount (markup default 20%, per school), with a monthly cap per school. Staging and UAT send only to whitelisted numbers.
- Time: IST, April–March academic year, injected clock in server code.
- The existing UI stays as it is: selector and store-action names stay; screens get data through TanStack Query loaders feeding those selectors. src/mock stays as the demo school's seed and test fixtures.
- v1.1 modules (admissions, transport, library, gate, Ask AI on real data) stay in demo mode: switched off for real schools, available in the demo school.

WORKING RULES:
- The main session orchestrates: it splits each prompt into the lanes listed, runs each lane in a subagent in its own worktree (../zocampus-wt/<task-id>, branch be/<area>/<task-id>), re-verifies the result itself, merges, and updates the status board.
- Definition of done for every lane: tests first for business rules → typecheck, lint, tests green → code review with every finding fixed and the review re-run → Chrome check (Claude in Chrome) for anything users see, golden path plus one failure path per affected role → merge → board update → staging deploy.
- Never push or deploy to production, spend money, contact a vendor or send a real message without the user's OK.
- Build only what the current prompt asks. Do not touch other modules. Do not restyle screens.
- End every prompt with: what was built, the evidence (commands and their real output, Chrome results), assumptions, and anything left open.
```

---

# Phase 1: Foundation (weeks 1–2)

## Prompt 1: Repo layout, tooling and local database

```
Prepare the repo for a backend without changing what the UI does.

BUILD:
- server/ (its own package.json, TypeScript strict, tsx for dev) and shared/ (pure TypeScript, no browser or Node-only APIs). Path aliases: @shared/ → shared/ (app and server); @/ → src/ is app-only, because the server must never import the React app.
- Move src/lib/fees.ts, src/lib/grades.ts and src/lib/format.ts into shared/. Leave thin re-exports at the old paths so no screen import changes.
- docker-compose.yml with PostgreSQL 16 (and a test database). npm scripts: db:up, db:down, server:dev, test, test:watch, lint.
- Vitest for shared/ and server/, oxlint (TypeScript rules, no-explicit-any as an error; it replaced ESLint because typescript-eslint cannot run on TypeScript 7), Prettier settings that match the existing code style.
- .env.example for every variable the server will read. .env stays git-ignored.
- An initial set of unit tests for shared/: formatINR, formatINRShort, amountInWords, cbseGrade, instalmentRemaining.

PARALLEL LANES: (a) repo layout and shared/ move; (b) docker, scripts, lint and test tooling. Merge (a) first.

DONE WHEN:
- npm run build and npm run typecheck pass, and the app looks and behaves exactly as before (Chrome: /switch → parent home, teacher today, admin dashboard all render with no console errors).
- npm test runs the shared/ tests green. npm run db:up gives a reachable Postgres 16.
- Code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 2: Infrastructure as code and CI/CD

```
Create staging and production infrastructure as code, plus the delivery pipeline. Apply STAGING only. Production is planned, but not applied until I approve.

BUILD (Terraform, infra/ folder, one module per concern, envs/staging and envs/production):
- Network: VPC in ap-south-1 with 2 public subnets (app servers, load balancer) and 2 private subnets (database). No NAT gateway. Security groups: load balancer 443 from anywhere; app servers only from the load balancer; database only from the app servers.
- Compute: launch template and Auto Scaling group of 2 × t4g.small (Amazon Linux 2023, SSM Session Manager, no SSH), behind an Application Load Balancer with ACM TLS. Staging: 1 instance, on a 9 am–9 pm schedule.
- Database: RDS PostgreSQL 16 db.t4g.small (staging: db.t4g.micro), encrypted, 7-day point-in-time recovery, automated weekly snapshot copied to ap-south-2.
- S3: an app bucket (CloudFront origin) and a private files bucket (versioned, Block Public Access on, encrypted).
- CloudFront: the app from S3, /api/* to the load balancer, SPA fallback to index.html.
- SES domain identity (DNS records output for me to add), Parameter Store paths per environment, CloudWatch log groups (14-day retention), and alarms (5xx rate, latency, CPU, memory, database connections, health check) emailing me.
- Remote Terraform state in S3 with locking.
GITHUB ACTIONS:
- On pull request: typecheck, lint, unit and integration tests (Postgres service container), terraform fmt/validate.
- On merge to main: build, run migrations, roll out to staging one instance at a time, run the smoke test.
- Production: a manual "promote" workflow with an approval, a blackout check (no deploys 07:30–10:00 IST on school days, or on dates listed in infra/blackout-dates.txt), a rolling deploy, and a one-click rollback to the previous build.

PARALLEL LANES: (a) network, database and S3; (b) compute, load balancer and CloudFront; (c) GitHub Actions. Lane (c) can start immediately against a placeholder server.

DONE WHEN:
- terraform plan is clean for both environments; staging is applied; the staging URL serves the current UI over HTTPS.
- A pull request runs CI; a merge deploys to staging automatically; the promote workflow refuses to run inside a blackout window (proved with a dry run).
- Monthly cost estimate for staging and production, listed per resource, is under the PRD envelope.
- Code review is clean. Nothing is applied to production.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 3: API skeleton

```
Build the API foundation every module will use. No product endpoints yet.

BUILD in server/:
- Hono app with route groups /api/v1/* (schools) and /api/platform/* (platform). Typed config loaded from the environment and validated with zod at startup.
- Middleware: request id; structured JSON logging (pino) with school_id, user id and request id, masking phone numbers, emails and names; error handler with typed error codes ({ code, message, details }, no stack traces to clients); zod request validation; rate limiting (Postgres-backed, per IP and per user); security headers (HSTS, CSP, frame-ancestors none, no-sniff); CORS locked to our own domains.
- Idempotency: an Idempotency-Key header on every POST/PUT/PATCH/DELETE, stored in idempotency_keys with the response; a replay returns the stored response.
- Database: Drizzle + node-postgres pool, a migration runner (SQL files, forward-only), a transaction helper.
- Jobs: pg-boss started with the server, a sample recurring job, retry with backoff, failed jobs kept for inspection.
- Clock: an injected clock (now(), today() in IST) used by all server code; tests can fix the time.
- Sentry (free tier) with personal data stripped before sending.
- GET /api/health (database reachable, migrations current, queue running) and GET /api/version.
- A typed API client in src/lib/api.ts (fetch wrapper, cookies included, idempotency keys, typed errors).

TESTS: middleware unit tests; an integration test that boots the app against the Docker database.

DONE WHEN:
- /api/health is green locally and on staging. A forced error returns a typed error and appears in Sentry without personal data.
- A replayed idempotent request returns the first response and writes nothing twice (test).
- Code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 4: Core schema, school isolation and the demo school

```
Create the core data model with row-level security, and seed the demo school from the existing mock data. PRD: CORE-1, CORE-2, CORE-3, PLAT-8.

BUILD:
- Tables (all with school_id except schools): schools (lifecycle state, subdomain, GSTIN, settings JSON), academic_years, classes, sections, subjects, bell_schedule, students, guardians, student_guardians, enrolments (student, academic year, section, roll; history kept), staff, staff_documents, audit_log (append-only), idempotency_keys. UUID v7 ids; money as bigint paise; timestamptz.
- Database roles: app_user (no BYPASSRLS), platform_app (cross-school reads for /platform only), migrator.
- RLS on every school table: school_id = current_setting('app.school_id')::uuid, for select, insert, update and delete. An index whose first column is school_id.
- withSchool(schoolId, fn): opens a transaction, runs SET LOCAL app.school_id, and hands repositories a scoped transaction. Repositories cannot run without it.
- audit_log: a trigger that rejects UPDATE and DELETE.
- Seed scripts: the demo school (Aarambh Public School) built from src/mock (students, guardians, staff, sections, subjects) and a second synthetic school "Test School B" for leak tests. The seed can be reset.
- THE LEAK SUITE: a test harness that finds every table with a school_id column and, as a user of school A, tries select, insert, update and delete on school B's rows. It runs in CI on every pull request, and any new table is covered automatically.

TESTS: the leak suite; a mutation check showing the suite FAILS if one table's policy is dropped (do it in a test database, then restore).

DONE WHEN:
- Migrations apply on a clean database and on staging. The seed loads 160 students, 299 guardians and 36 staff for Aarambh.
- The leak suite passes, and the mutation check proves it catches a missing policy.
- Code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 5: Sign-in for every role

```
Replace the mock role switcher with real sign-in in production builds, keeping the dev switcher for development. PRD: AUTH-1, AUTH-2, AUTH-3, AUTH-4, AUTH-5, AUTH-6, PLAT-1.

BUILD:
- An auth module on the server (originally Better Auth; replaced by our own module, see Prompt 0) with sessions and users in Postgres. Tables: users, user_roles (school_id, role, scope), sessions, otp_challenges, platform_users.
- School resolution: the subdomain (<school>.<domain>; localhost uses ?school= in dev) picks the school before sign-in.
- Parents: enter a mobile number → a 6-digit code through an OtpSender interface (adapters: console/log for dev and staging now; WhatsApp and SMS adapters arrive in Prompt 21) → session (180 days, sliding). The number matches guardians, which links every child. A number held at two schools shows a school picker.
- Staff: admin invites by phone or email → invite link → set password → session (30 days on phones, 12 hours on desktops, "Remember this device" extends it). Forgot password by code. Optional TOTP for admin and accountant when the school setting requires it.
- Platform team: email + password + TOTP always, 8-hour sessions, separate from school users.
- Limits: 3 codes per number per 15 minutes and 10 a day, also per IP; lockout for 15 minutes after 5 failures; every sign-in, failure and reset written to audit_log.
- Roles: the existing AppRole set plus front office and counsellor. One person can hold several roles; the user menu's "Switch role" switches between the roles that user really has (production) or any role (dev).
- Frontend: sign-in screens in the existing design system (parent: phone → code; staff: email or phone + password; platform: email + password + code). The session store reads the signed-in user from the API. Signing out ends the server session.

PARALLEL LANES: (a) server auth and tables; (b) sign-in screens and session wiring. Agree the API contract first.

DONE WHEN:
- On staging: sign in as Suresh (parent, code from the log), Priya, Meera, Ramesh, Shalini and Mary; each lands on their home with their real roles (Chrome, each role).
- Failure paths: a wrong code 5 times locks the number; a parent of school A gets nothing at school B's subdomain (test and Chrome).
- Code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 6: Permissions and the audit log

```
Make permissions real: one check used by the API and the UI. PRD: AUTH-7, AUTH-8.

BUILD:
- shared/permissions.ts: can(user, action, record) checking role → scope (own sections, own children, whole school) → state (locked, moderated, closed). Pure and fully unit-tested.
- Tables: role_permissions (role × module → view/edit/approve) and field_permissions (salaries, fee dues, guardian phones, health notes), seeded from the matrix in src/mock/data/settings.ts.
- API middleware: every route declares its action. Requests without permission get 403 with a typed code. Field rules strip hidden fields from responses.
- Settings → Roles & permissions and Settings → Audit log read and write the API. Changes to permissions are audited.
- The UI hides controls with the same can(). Hiding is never the only protection.
- An audit helper: audit(action, entity, before, after), called inside the same transaction as the write.

TESTS: a can() matrix test for every role × module × action; API tests showing a teacher can't read another section's marks, and an accountant can't see salaries when the flag is off.

DONE WHEN:
- Toggling "Teachers can see fee status" in Settings changes what Priya sees after a refresh (Chrome), and the change appears in the audit log.
- Every route has a declared permission (a test fails if one doesn't).
- Code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

**Phase 1 gate:** report the staging URL, the sign-in for each role, the leak-suite result, the cost estimate, and the board. Wait for my go-ahead.

---

# Phase 2: Platform and onboarding (weeks 3–4)

## Prompt 7: Platform console and the school lifecycle

```
Build the platform console at /platform for the platform team. PRD: PLAT-2, PLAT-3, PLAT-8, PLAT-9.

BUILD:
- /platform shell using the existing AppShell pattern with its own menu (Schools, Usage & cost, Billing, Support, Audit) and the brand accent. Only platform users can reach it; school users get a 404.
- Schools list: name, subdomain, lifecycle state pill, plan and price, students, active users (last 7 days), last activity, go-live date. Filters and search.
- School detail: overview, lifecycle timeline, settings summary, users, and actions for each allowed transition.
- Lifecycle state machine in shared/ (Draft → Setup → UAT → Handover → Live → Suspended → Offboarded, plus Suspended → Live) with a check for each transition, for example "UAT needs at least one admin and imported students". Every transition is written to platform_audit.
- Suspended schools are read-only for every school user (the API rejects writes with a typed code; the UI shows a banner).
- v1.1 modules (admissions, transport, library, gate, Ask AI) are switched off for every school except the demo school, and can't be switched on in Settings for real schools (the switch shows "Coming in v1.1").
- Platform audit page: every platform action, filterable.

DONE WHEN:
- On staging (Chrome): the platform owner signs in, sees Aarambh and Test School B, opens one, moves Test School B Draft → Setup, and is blocked from moving it to UAT, with the reason shown.
- Suspending a school makes its admin's writes fail with the banner shown, and resuming restores them.
- Code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 8: Onboarding wizard and school settings

```
Onboard a new school end to end, up to the point where its admin can sign in. PRD: PLAT-4, PLAT-5, CORE-7.

BUILD:
- Platform → Schools → "Onboard school": a wizard with Details (name, board, city, state, address, GSTIN, contact), Subdomain (checked for availability), Plan (monthly price, default ₹10,000; annual prepay discount), Modules (v1 modules only), Review → Create.
- Creating a school seeds: academic year 2026-27, classes and sections from a chosen template, subjects for the board, grading scheme (CBSE by default; state board and ICSE as options), holidays for the state, message templates (EN/HI/KN), the permission matrix, and number series (receipts, TCs, invoices). Then the first admin is invited by email or phone.
- Per-school settings (platform side): branding (logo upload to S3, colours limited to the design system's role accent), grading scheme, number series formats, languages, messaging channels, monthly cap, markup %, UAT whitelist (numbers and emails).
- The school's own Setup wizard (/admin/setup) and Settings → School profile save to the API, so the wizard opens at the school's real progress.

DONE WHEN:
- On staging (Chrome): onboard "Pilot School One", open its subdomain, sign in as the invited admin, see an empty but working console, and complete Setup steps that persist across reloads.
- The seed matches the chosen board and state (test), and creating a duplicate subdomain is blocked.
- Code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 9: Move the UI onto the API (pattern), with Students and Staff

```
Establish the pattern every module will follow to move from mock data to the API, and apply it to Students and Staff. PRD: CORE-2, CORE-3.

BUILD:
- TanStack Query in the app. A loader per screen fetches its data and fills a client cache. The existing selectors (getStudent, getStudentsBySection, getAllStaff, getGuardian …) keep their names and read that cache. Store actions become API mutations that refresh the affected queries.
- A data-source switch: the demo school and dev can still run on src/mock when the API is unavailable (env flag), so demos keep working offline.
- Each page shows PageSkeleton during its first load and the existing ErrorFallback on failure, with a retry.
- API for students, guardians, enrolments and staff: list (paginated, filtered, sorted on the server), get, create, update, documents (upload to S3, signed links), notes, health. Field permissions applied.
- Screens moved: /admin/students (list, profile tabs, add student), /admin/staff (directory, profile, add staff), /staff/students (teacher view), and the parent's child switcher.
- Write a short guide, docs/backend/ui-migration-pattern.md, that later prompts follow.

TESTS: API integration tests including the leak suite for the new endpoints; a Playwright check of the students list and profile.

DONE WHEN:
- The listed screens look identical to before (Chrome screenshots side by side, mock versus API) and survive a reload with data intact.
- Adding a student on staging persists, appears for the teacher of that section, and is audited.
- The migration guide exists and the next prompts can follow it.
- Code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 10: Data import tooling

```
Let the onboarding team import a school's existing data safely. PRD: CORE-4.

BUILD:
- Import types in this prompt: students + guardians (one sheet), staff. (Opening fee balances come in Prompt 16; last year's marks in Prompt 25. Design for them now.)
- Flow: download template → upload (CSV/XLSX to S3) → dry run (parse, validate every row, match existing records, detect duplicates) → validation report (per-row errors with row number and column, downloadable) → commit (one transaction, one import_batches row) → undo (allowed while nothing depends on the batch).
- Mapping help: column-name matching for common headers, date and phone normalisation (Indian formats), class/section matching against the school's setup.
- Reuse the existing Import dialog UI (/admin/students → Import) and add the same for staff.
- Large files run as a background job with progress.

TESTS: the validation rules; commit and undo; a 1,500-row file within 60 seconds.

DONE WHEN:
- On staging (Chrome): import 1,200 students for Pilot School One from a sample sheet with deliberate errors; the report lists exactly those rows; fix and commit; undo; commit again.
- Code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 11: UAT, training sandbox and handover

```
Give every school a safe test stage and a signed handover. PRD: PLAT-3, PLAT-6, PLAT-7, COM-5.

BUILD:
- UAT mode on a school: a global outbound guard in the messaging layer (all channels) that sends only to the school's whitelist and logs the rest as "suppressed (UAT)". Payment gateway forced into test mode. A visible "Test mode" banner for every user of the school.
- Training sandbox: Platform → School → "Create training sandbox" makes a separate tenant with the same settings and generated fake people. It has its own subdomain (<school>-training) and a Reset action.
- Handover: a go-live checklist (data verified, fees reconciled, staff invited, gateway live, templates approved, contact for support) with each item ticked by the platform team, then a "Sign off and go live" step for the school admin, recording the date and signer. This moves the school to Live and sets the billing start date.
- Demo school reset: a platform action that reseeds Aarambh from src/mock.

DONE WHEN:
- Pilot School One in UAT: a test circular to all parents reaches only the whitelisted numbers in the log, and the rest show as suppressed (test).
- Handover sign-off on staging moves the school to Live and records the signer (Chrome).
- Code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

**Phase 2 gate:** demo onboarding, import, UAT and handover on staging. Wait for my go-ahead.

---

# Phase 3: Daily operations (week 5)

## Prompt 12: Timetable and substitutions on real data

```
Move the timetable to the API. PRD: ATT-7.

BUILD: tables timetable_slots, timetable_settings, subject_teachers, substitutions. API for the class grid (with clash checks on the server), teacher timetables, settings, substitutions, free teachers and notifying substitutes. The readers getSectionTimetable, getTodayPeriods (with the day's substitutes) and getTeacherTimetable read the API through the Prompt 9 pattern. Screens: /admin/timetable (all tabs), Teacher Today periods, parent Learning → Timetable, staff Me → Timetable. Print timetable from real data.

DONE WHEN: a clash blocks Save (server-side too); a substitute assigned on the console appears on that teacher's Today on staging (Chrome, both roles); leak tests cover the new tables; code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 13: Teacher attendance that survives bad networks

```
Make attendance marking real and reliable. PRD: ATT-1, ATT-2, ATT-3.

BUILD:
- Tables: attendance_registers (section, date, period or the morning register, submitted by and at), attendance_marks (unique per register and student), attendance_corrections.
- API: open a register (pre-filled from the morning absences and approved leave), submit (idempotent), read, correct with a reason (audited), history.
- Offline: MarkAttendance queues the submission in IndexedDB when offline, shows "Saved on this phone, will send when online", and retries with the same idempotency key. A register can't be submitted twice.
- Teacher Today, MarkAttendance and AttendanceHistory move onto the API through the Prompt 9 pattern, keeping the keyboard shortcuts and the phone tap-to-cycle.

TESTS: the pre-fill rules; double submission; an offline submission replayed three times creates one register.

DONE WHEN: on a phone-sized Chrome window on staging, Priya marks 10-A with the network switched off, reconnects, and the register appears once; the corrections flow works; code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 14: Console and parent attendance, staff check-in and leave requests

```
Finish attendance for the office and the parents, plus staff check-in. PRD: ATT-4, ATT-5, ATT-6.

BUILD:
- /admin/attendance (Today, Monthly register, Corrections, Staff) on the API, including marking on a teacher's behalf, head counts for sections without student records, and the print register.
- Parent: Home attendance tile, /parent/attendance calendar and percentages from the latest register of the day.
- Student leave: parent applies → class teacher approves or declines → the calendar shows approved leave.
- Staff check-in/out (staff_attendance), manual entries by the office, and the staff attendance tab.

DONE WHEN: a period absence marked by Priya shows on the parent's Home as absent on staging (Chrome, both roles); a parent leave request approved by the class teacher shows on the parent calendar; the console's "sections marked" count matches the registers; code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 15: Push notifications and the notification centre

```
Give everyone free, real notifications. PRD: COM-2, ATT-8.

BUILD:
- Web push with VAPID: push_subscriptions per user and device, subscribe on sign-in (with a friendly prompt), unsubscribe on sign-out, cleanup of dead subscriptions.
- The service worker (public/sw.js) handles push and notification clicks (deep link into the app). It stays production-only; staging counts as production for this.
- Notification centre: the bell reads notifications from the API (notifications table, per user, read/unread), keeping the existing titleKey/titleVars translation.
- Absent alert job: after a register is submitted, parents of absent students get a push (in their language). WhatsApp is added in Prompt 21.
- An "Install the app for alerts" prompt in the parent portal on Android Chrome and iOS Safari (instructions on iOS).

DONE WHEN: on staging with a real Android phone or Chrome desktop, marking Ananya absent sends Suresh a push within a minute, and the click opens her attendance (Chrome check plus device check by me); code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

**Phase 3 gate:** demo a teacher marking on a phone and a parent receiving the push. Wait for my go-ahead.

---

# Phase 4: Fees (weeks 6–7)

## Prompt 16: Fee setup and opening balances

```
Model fees correctly before any money moves. PRD: FEE-1, CORE-4 (opening balances).

BUILD:
- Tables: fee_heads, fee_structures (versioned per academic year and class), instalments, route_fees (a simple route → amount table; the transport module stays v1.1), one_time_heads, concession_rules (versioned), fee_accounts, ledger_entries (append-only; DB trigger rejects UPDATE/DELETE).
- Generating fee accounts for every enrolled student from the structure, including sibling rules (10% of tuition, capped at ₹3,000, configurable per school).
- Opening balances import (Prompt 10 tooling): one ledger entry of type opening_balance per student; never fake receipts.
- /admin/fees → Structure tab on the API (inline edits apply to new accounts only, "Copy from previous year").

TESTS: account generation for every class; sibling rule; the ledger rejects updates; balances = sum of the ledger.

DONE WHEN: Aarambh's accounts on staging match the mock figures (Rahul ₹60,000 annual, Ananya ₹45,000 with ₹3,000 sibling discount); opening balances import with a dry run; code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 17: Counter, gapless receipts and day-end

```
Make the fee counter real. PRD: FEE-2, FEE-3, FEE-4, FEE-5.

BUILD:
- Collect at counter (cash, cheque, DD, UPI at counter, card) in one transaction: a payment, ledger entries allocated to the oldest dues first, and a receipt numbered from receipt_counters locked with SELECT … FOR UPDATE (series per school per financial year, e.g. AY26-0001).
- Cancel a receipt: needs approval permission and a reason; writes a reversal entry; the original stays visible as cancelled.
- Day-end close: totals by mode, expected cash, close (locks the counter for the day, freezes totals), deposit slip, matching bank deposits to closings.
- Print receipt (/print/receipt/:id) from the API. Counter, Day-end and the receipt dialog on the API.

TESTS: 20 concurrent collections give 20 consecutive numbers with no gaps or duplicates; a closed day rejects new collections; a reversal restores the balance.

DONE WHEN: collecting Rahul's Term 3 at the counter on staging marks it paid in the parent portal and prints a receipt (Chrome, accountant and parent); the concurrency test is green; day-end totals match the counter; code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 18: Concessions, late fees, refunds and credits

```
Cover the fee cases accountants deal with every week. PRD: FEE-6, FEE-7.

BUILD: concession requests and approvals (approved amounts come off unpaid instalments, latest first); a daily late-fee job from the school's rule (skips holidays, never charges twice); advance and excess payments held as credit and used up by the next charge; refunds with approval (ledger entry, reason, receipt reference); two guardians paying parts of one instalment. Concessions tab and the account ledger on the API.

TESTS: each rule, including running the late-fee job twice on the same day.

DONE WHEN: on staging, an approved Merit concession reduces the right instalment, a refund needs approval and shows in the ledger, and the late-fee job adds exactly one charge (test plus Chrome); code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 19: Online payment through the school's gateway

```
Let parents pay online, with the money going straight to the school. PRD: FEE-8.

BUILD:
- gateway_accounts per school (Razorpay first; keys encrypted in the application; test and live modes). Settings → Integrations to connect it, with a "test connection".
- Pay flow: PayFeesDialog creates a gateway order on the server, opens Razorpay Checkout, and shows "Payment processing" until the webhook confirms. A payment is recorded ONLY from a webhook whose signature checks out; gateway_events stores raw events with a unique event id, so replays do nothing.
- Nightly reconciliation job against the gateway's payments and settlements; mismatches listed for the accountant.
- UAT and staging force test mode (Prompt 11).

TESTS: webhook signature failure; duplicate webhook; payment captured but the browser closed (the webhook still records it); reconciliation mismatch.

DONE WHEN: on staging in Razorpay test mode, Suresh pays Ananya's Term 3 online, the receipt appears, the counter's day totals include it as online, and replaying the webhook changes nothing (Chrome plus test); code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 20: Defaulters, reminders, reports and the parent fees screen

```
Finish fees for the office, the principal and parents. PRD: FEE-9, FEE-10.

BUILD: defaulters (filters, bulk reminders by push now, with the paid-channel cost estimate wired in Prompt 21), fee reports (collection by day, head, mode and class; outstanding; cheques), Tally export (XML), /parent/fees on the API, and the fee figures on the admin dashboard, Principal Money and Today tiles from live data.

DONE WHEN: the dashboard's fee tiles move when a payment is collected on staging; a Tally export opens in Tally's import format (validated against a sample); /parent/fees shows real instalments and receipts (Chrome, parent, accountant, principal); code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

**Phase 4 gate:** demo counter and online payment, receipts, day-end, and the parent view. Wait for my go-ahead.

---

# Phase 5: Communication (week 8)

## Prompt 21: Messaging service, costs and caps

```
Build one messaging service for every channel, with costs, caps and safety. PRD: COM-3, COM-4, COM-5, COM-9, AUTH-1.

BUILD:
- A MessageSender with channel adapters: push (Prompt 15), email (SES), SMS (the chosen DLT-registered provider), WhatsApp (Meta Cloud API or the chosen BSP). Provider credentials in Parameter Store. Only adapters for providers I have approved are wired; the rest stay as logging stubs.
- message_log: one row per send (school, channel, template, recipient hash, provider id, status, provider cost in paise, billed amount = cost × (1 + markup)). Delivery callbacks update the status.
- Caps: per-school monthly cap, a warning to the admin at 80%, push-only fallback at 100%. Sign-in codes are exempt.
- The UAT/staging guard from Prompt 11 applies to every adapter.
- Templates registry: platform-level templates with their DLT template id and WhatsApp template name per language.
- OtpSender switches to WhatsApp with SMS fallback.
- Email: SPF, DKIM and DMARC records documented for the domain; SES out of sandbox (I'll request it).

TESTS: billing maths; cap behaviour at 79%, 80% and 100%; the guard blocks a non-whitelisted number in UAT.

DONE WHEN: on staging, a sign-in code arrives on my whitelisted phone by WhatsApp (or SMS fallback), the message_log row shows cost and billed amount, and a non-whitelisted send is suppressed; code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 22: Circulars, templates and the calendar

```
Move circulars and the calendar onto the API. PRD: COM-1, COM-7.

BUILD: compose (audiences, variables, attachment upload to S3, live recipient count and estimated billed cost from Prompt 21), schedule and send now, delivered and read stats, resend to failed, templates in EN/HI/KN with "Translate" for parents, calendar events and holidays (one source shared with HR and attendance), and the parent Inbox → Circulars and Calendar tabs. Unread counts on the tab, sidebar and bell come from the API.

DONE WHEN: a circular to Class 10 sent from the console on staging arrives unread in Suresh's inbox with a push, the read count rises when he opens it, and the parent's "Translate" shows the Kannada template (Chrome, admin and parent); code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 23: Messages, queries and PTM

```
Move two-way communication onto the API. PRD: COM-6, COM-7.

BUILD: parent and teacher threads within messaging hours (with a push to the other side), parent queries (raise, reply as the school, status, assignee, 24 h/48 h response pills), PTM events, slots and bookings (one booking per child per event; a taken slot is rejected on the server), and Send invites. Screens: parent Inbox (Messages, Queries, PTM booking), console Communication (PTM and Queries tabs), Teacher Today's waiting messages.

DONE WHEN: a message from Suresh appears on Priya's Today and her reply pushes to Suresh; two parents booking the same slot at the same time get one success and one clear failure (test plus Chrome); code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 24: Homework and syllabus

```
Move learning content onto the API. PRD: COM-8.

BUILD: homework (post with attachment, due date, "seen by N of M" from real reads, parent "Done" tick), syllabus plans and chapters (teacher progress updates, admin plans and inline edits, recalculate expected, nudge teacher), and the readers used by Teacher Class, Parent Learning → Homework, Principal Academics and the dashboard's syllabus widget.

DONE WHEN: homework posted by Priya on staging appears first for 10-A parents with a push, "seen by" rises as parents open it, and a syllabus update moves the principal's gap figure (Chrome, three roles); code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

**Phase 5 gate:** demo circulars, a capped and costed paid message, threads, PTM and homework. This is the earliest point for an optional early pilot (attendance, communication, fees). Wait for my go-ahead.

---

# Phase 6: Academics (week 9)

## Prompt 25: Exams and marks entry

```
Move exams and marks entry onto the API. PRD: ACA-1, ACA-2, ACA-3, CORE-4 (last year's marks).

BUILD: exams and exam_papers (section × subject, max marks, date, status), marks (with absent), grading schemes from school settings, keyboard entry with server validation, paste, Excel import with the error-row preview, submit for moderation (locks the paper), teacher view of published exams, and the import of last year's marks through the Prompt 10 tooling. Screens: /staff/class/marks, /admin/exams (list, create).

TESTS: validation of marks against max; a submitted paper rejects edits; grading per scheme.

DONE WHEN: Priya enters the 10-A Mid-term Maths marks on staging with the keyboard, two invalid rows block submit, and after submitting the paper is locked (Chrome); code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 26: Moderation, publishing and report cards

```
Make results day safe. PRD: ACA-3, ACA-4, ACA-5.

BUILD: the exam status matrix, moderation (edit with audit, send back, approve; principal approvals), "Approve all", Publish behind a confirm (all-or-nothing in one job: every paper must be approved; it writes a frozen report_cards row per student with marks, grades, rank, attendance and remarks), report-card view for parents, the console report-card preview and "Print run" from the frozen data, and the Analysis tab from published data.

TESTS: publishing with one unapproved paper fails and changes nothing; a mark corrected after publishing doesn't change the frozen card; rank calculation.

DONE WHEN: publishing the Mid-term on staging makes Rahul's report card visible to Suresh (398/480, rank as calculated), and the whole-class print run renders 40 cards (Chrome, admin, principal, parent); code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 27: Dashboards and reports on real data

```
Point every dashboard and report at real data. PRD: ACA-6, CMP-5.

BUILD: school stats aggregates from the database (cached per school for 60 seconds), getAttentionAlerts on the server (shared by the admin dashboard and Principal Today), Principal Academics, People and Money, the admin dashboard widgets, and the reports library and viewer for v1 modules. Reports for v1.1 modules show "Coming in v1.1" for real schools. Compliance checklists read real data.

DONE WHEN: every tile and alert on the admin dashboard and Principal Today matches a direct database query on staging (a test lists each figure and its query); a report export opens with the same totals as the screen; code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

**Phase 6 gate:** demo marks → moderation → publish → report card, and the dashboards. Wait for my go-ahead.

---

# Phase 7: HR and payroll (week 10)

## Prompt 28: Staff leave, holidays and claims

```
Move HR's everyday flows onto the API. PRD: HR-1, HR-2.

BUILD: leave requests (apply with half day, approve or decline with a note, the principal's queue and bell), leave balances from entitlements, who's away, the holidays list (shared with attendance and calendar), reimbursement claims (submit with a receipt upload, approve, pay through payroll or separately). Screens: /staff/me Leave and Claims, /admin/hr Leave, Claims and Holidays, Principal Today's "Waiting for you".

DONE WHEN: Priya applies for leave on staging, Meera sees it in her bell and approves it, and Priya's Me tab shows it approved (Chrome, both roles); code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 29: Payroll run and payslips

```
Make payroll exact and locked. PRD: HR-3, HR-4, HR-6.

BUILD: salary templates and structures (changes take effect from a chosen month), the payroll run (draft → calculated → locked → payslips published) with loss of pay from staff attendance and approved leave, skipping holidays; flagged exceptions (missing bank details, attendance not locked, loans); adjustments in the next run (a locked run never changes); payslips on /staff/me and /print/payslip/:id; the bank transfer sheet.

TESTS: loss-of-pay maths; a locked run rejects every write; the totals of 36 rows equal the run total.

DONE WHEN: running September for Aarambh on staging gives Priya ₹75,600 net, matching her payslip, and the locked total matches the sum of rows (test plus Chrome, accountant and teacher); code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 30: Statutory deductions and exports

```
Add the statutory side of payroll. PRD: HR-5.

BUILD: EPF (12% of wages capped at ₹15,000), ESI (0.75% and 3.25% for wages up to ₹21,000), professional tax by state slab (Karnataka first; slabs as data), TDS entered by hand per employee per month, exports (EPF ECR file, ESI and PT summaries, Form 16 data), and the Statutory tab on the API.

TESTS: each rule at and around its threshold; an ECR file validated against the EPFO format.

DONE WHEN: the September exports for Aarambh generate on staging and the ECR passes the format check (test); code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

**Phase 7 gate:** demo a locked payroll, payslips and the exports. Wait for my go-ahead.

---

# Phase 8: Platform business (week 10)

## Prompt 31: Usage, cost and margin per school

```
Show what each school costs and earns. PRD: BILL-1, BILL-2.

BUILD: a daily usage job writing usage_daily per school (messages by channel with cost and billed amounts, storage in S3, active users); a monthly AWS cost entry (entered by hand or from the Cost Explorer API) shared across schools by student count; Platform → Usage & cost with a per-school table (revenue, messaging cost, billed messaging, infra share, margin %) and platform totals, plus a month picker.

DONE WHEN: the platform totals on staging equal the sum of the schools, and the margin for the demo month is shown with each figure traceable to its source (test plus Chrome); code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 32: Billing and GST invoices

```
Invoice schools correctly. PRD: BILL-3, BILL-4.

BUILD: plans per school (monthly, or annual prepay with a discount); a monthly invoice job (subscription + messaging billed with markup) as a draft for my review, then Issue; GST at 18% (CGST + SGST within the state, IGST otherwise) with both GSTINs and the SAC code; numbers from a gapless series per financial year; the invoice PDF from a print view; email to the school; a Razorpay payment link (School OS's own account); mark paid by hand; reminders, a grace period, then a "Suspend" action (never automatic). Credit notes instead of edits.

TESTS: GST split for in-state and out-of-state schools; gapless numbering under concurrency; a credit note reverses an invoice.

DONE WHEN: on staging, issuing October's invoice for Pilot School One produces a correct GST invoice PDF and email, and paying the test link marks it paid (Chrome plus test); code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 33: Support access, tickets, status and maintenance

```
Support schools safely. PRD: BILL-5, BILL-6.

BUILD: "View as school" (read-only, reason required, at most 60 minutes, banner on every page, written to the school's own audit log), in-app Help → raise a ticket (with page and browser details attached), the platform ticket queue (status, assignee, replies by email and in-app), a maintenance banner switchable from the platform console, and a public status page (a free-tier provider) linked from Help.

DONE WHEN: on staging, the support user views Pilot School One, can't save anything, and the school admin sees the access in their audit log (Chrome, both sides); code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

**Phase 8 gate:** demo the margin view, a GST invoice and support access. Wait for my go-ahead.

---

# Phase 9: Compliance and hardening (week 11)

## Prompt 34: Student lifecycle and year rollover

```
Handle students over time and the April rollover. PRD: CORE-5, CORE-6.

BUILD: section change (keeps history), withdrawal with a TC from a gapless certificate series (print view), readmission, alumni; the year-rollover job with a dry run showing every promotion, exception (detained, leaving), alumni move and dues carried forward, then commit (one school at a time) and archive the old year as read-only.

TESTS: rollover dry run equals commit; dues carried forward equal outstanding balances; the old year rejects writes.

DONE WHEN: a dry-run rollover of the demo school on staging lists every student's next class, committing it creates 2027-28 correctly, and resetting the demo school restores 2026-27 (test plus Chrome); code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 35: DPDP: consent, rights and offboarding

```
Meet India's DPDP Act for children's data. PRD: CMP-1, CMP-2, CMP-3, CMP-4.

BUILD: consents per purpose (photographs, messaging channels, location) recorded per guardian with time and method, asked on first parent sign-in, and enforced (no photo shown or paid message sent without it); a grievance officer contact in Help; requests to view or correct data (raised by a parent, handled by the school admin, audited); exports per student and per school (zip of CSV and files); a retention schedule per school; offboarding (export, then deletion on the agreed date, with a certificate of deletion); the breach-notification runbook in docs/runbooks/.

DONE WHEN: a parent who declines photo consent no longer sees photos of their child on staging, a full school export downloads and opens, and an offboarding dry run lists what would be deleted (Chrome plus test); code review is clean.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 36: Security hardening and the external test

```
Get the product ready for an external security test, then fix what it finds.

BUILD: a full internal security review (the security-review skill plus a reviewer subagent) of authentication, isolation, permissions, uploads, payments and the platform console; fixes; dependency audit; secrets review; CSP and headers check; upload type and size checks; a VAPT scope document and a test account set for the vendor on staging. When the vendor's report arrives, each finding becomes a fix prompt; re-test before closing.

DONE WHEN: the internal review has no open high or critical findings; the vendor has a scope and accounts; after the vendor's report, every critical and high finding is fixed and re-tested (report attached in docs/security/).
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 37: Load test, restore drill and runbooks

```
Prove the system holds on a busy morning and comes back after a failure.

BUILD: a k6 script for the 8 am peak (3,000 users online, 300 registers in 15 minutes, parents reading attendance) run against a production-sized stack (production before its first school, or a temporary copy); tune queries and indexes from the results; a restore drill (point-in-time restore to a new instance, time it, check the data); a server failover drill (terminate one app instance during traffic); a release rollback drill; runbooks in docs/runbooks/ for each.

DONE WHEN: the load test meets the PRD targets (report attached), the restore drill completes inside 1 hour, failover causes no failed requests beyond retries, and the rollback takes under 10 minutes.
Follow Prompt 0. Don't change other modules or restyle screens.
```

## Prompt 38: Play Store app and install experience

```
Put the app where Indian parents look for it.

BUILD: a Trusted Web Activity wrapper (Bubblewrap) for the PWA, with Digital Asset Links on the domain; app icon and screenshots from the existing design; the Play Store listing text in English, Hindi and Kannada; a privacy policy URL; push through the wrapped app; install prompts that point Android users to the Play Store.

DONE WHEN: the signed app bundle installs on a test Android phone, signs in and receives a push (checked by me on the device), and the listing is ready for me to submit.
Follow Prompt 0. Don't change other modules or restyle screens.
```

**Phase 9 gate:** VAPT fixed, drills passed, Play Store ready. Then production gets applied (with my OK). Wait for my go-ahead.

---

# Phase 10: Launch (weeks 11–12)

## Prompt 39: Pilot: the first 2 schools

```
Take the first 2 schools live in production.

DO: apply production infrastructure (with my OK); onboard both schools; import their data with dry runs; reconcile opening fee balances with their old system; run UAT with their staff (training sandbox ready); fix anything they find through fix prompts; complete the handover checklist and the school admin's sign-off; watch the first three mornings closely (alarms, error rates, registers marked by 10 am).

DONE WHEN: both schools are Live with signed handovers, their first week shows ≥ 95% of registers marked in School OS, and every issue raised is either fixed or on the board.
```

## Prompt 40: Rollout: the remaining 8 schools

```
Bring the other 8 schools live in batches of 2–3.

DO: for each batch, the same steps as Prompt 39; between batches, review issues and fix before the next batch; keep deploys out of the blackout windows.

DONE WHEN: 10 schools are Live with signed handovers, the platform margin view shows the month's figures, and the board shows Phase 10 deployed.
```

## Prompt 41: Post-launch review and the v1.1 backlog

```
Close v1 and plan v1.1.

DO: a review of the launch (what broke, what was slow, support tickets by type, messaging costs against caps, margin per school); update the PRD with what changed; write the v1.1 playbook (admissions, transport, library, gate, TDS engine, release notes, feature flags, ID cards, custody restrictions, health dashboard) in the same format as this one.

DONE WHEN: the review is in docs/, the PRD is updated, and the v1.1 playbook is ready for my review.
```

---

## Appendix

### Fix prompt template

```
On [environment] at [route], as [role]: [what is wrong] (expected: [what should happen]). Fix only this. Don't change other modules, data shapes or styles. Add a test that fails before the fix. Run the review and the Chrome check, then tell me what you changed.
```

### When the builder drifts

Symptoms: a decision from Prompt 0 gets re-opened, a new service appears (Redis, a NAT gateway, Cognito), a screen gets restyled, a financial record is edited in place, a query runs without the school's session variable, or a figure on one screen stops matching another.

Paste Prompt 0 again, then: "Compare the current work against Prompt 0 and CLAUDE.md and list every deviation before fixing anything." Fix from the list, one item per message.

### Phase gate checklist (the main session runs this before asking for the go-ahead)

- Every prompt in the phase meets its **Done when**, with the evidence linked on the board.
- The leak suite, unit, integration and end-to-end tests are green on `main`, and staging is deployed from `main`.
- No open review findings, and no open high or critical security issues.
- The phase's cost impact is checked against the PRD envelope.
- The PRD and CLAUDE.md are updated if anything changed.
- A short demo script for me to try on staging.
