# School OS backend and platform: design

- **Date:** 2 October 2026
- **Status:** the technical reference behind `docs/PRD.md` (what to build) and `School-OS-Backend-Build-Prompts.md` (the phased build, one prompt per message). Where the playbook and this document differ on sequencing, the playbook wins.
- **Inputs:** `docs/project-brief.md`, the finished UI (Prompts 0–35), and the design conversation of 2 Oct 2026. The AWS inventory sheet (`docs/aws-inventory-10-schools.xlsx`) is superseded by this document.

## 1. Goal and success criteria

Turn the clickable UI into a production-grade, multi-school product and launch it with 10 schools.

Launch is successful when:

1. 10 schools are live on real data by the end of week 12, each having passed its own UAT and signed a handover.
2. No school can read or change another school's data. This is proven by an automated leak test for every table and endpoint.
3. Fee money is exact: receipt numbers are gapless, every online payment is matched to a gateway record, and day-end totals match the counter.
4. Mornings hold: 300 teachers can submit registers within 15 minutes, with about 3,000 users online, without errors (k6 test before go-live).
5. Monthly cash cost stays within the margin target (section 3).

## 2. Scope

**v1 (launch), live on real data**

- Platform console: schools, school lifecycle, onboarding, per-school settings, usage and cost, billing and GST invoices, support access.
- Core: academic years, classes, sections, subjects, students, guardians, staff, imports, year rollover, student lifecycle (section change, withdrawal and TC, readmission, alumni).
- Sign-in for all school roles and the platform team.
- Attendance (students and staff), timetable and substitutions.
- Communication: circulars, messages, calendar, PTM, queries, homework, syllabus.
- Fees: structures, concessions, counter, online payment, refunds, day-end, defaulters, reconciliation.
- Exams: marks entry, moderation, publishing, report cards.
- HR and payroll: leave, payroll run, payslips, claims, statutory exports.
- DPDP consent, data export and offboarding, support tooling, and the Play Store app (a wrapper around the PWA).

**v1.1 (within 2–3 months of launch):** admissions, transport, library, gate, an automated TDS engine, in-app release notes, per-school feature flags beyond module switches, ID cards, custody restrictions, and a per-school health dashboard. Until then, these screens stay in demo mode behind their module switch.

**Later:** biometric and RFID devices, GPS bus tracking, Ask AI over real data, self-service sign-up, automatic subscription charging, and the iOS App Store.

**Out of scope:** organisations that own several schools. One customer is one school; a trust with two schools has two tenants.

## 3. Business model and cost targets

| Item | Figure |
|---|---|
| Price | ₹10,000 per school per month, plus GST |
| Revenue at 10 schools | ₹1,00,000 a month |
| Margin target | 80–85%, so costs that scale with schools stay at or under ₹15,000–20,000 a month |
| AWS (production + staging) | ~₹8,400–11,500 a month, paid from credits: the $100 free tier during the build, then $1,000 (about 8–10 months) |
| Other running costs | ~₹300 a month (domain, SES, free tiers for Sentry and the status page) |
| Messaging | Billed to each school at provider cost plus a markup (default 20%, set per school) |
| One-time | Security test (VAPT) ~₹40,000–1,00,000; Play Store ₹2,200; legal review |

All prices are estimates to confirm against current AWS and provider pricing before budgeting.

## 4. Architecture

```
 Parents / staff / office / platform team (browser or installed PWA, Play Store wrapper)
                │ HTTPS, one domain per school: <school>.<product-domain>
        CloudFront ──► S3 (React build)
                │ /api/*
        Application Load Balancer (Mumbai)
        ├─ EC2 t4g.small  app-1 (ap-south-1a) ─┐  Node 22 + Hono API, TypeScript
        └─ EC2 t4g.small  app-2 (ap-south-1b) ─┤  same build; pg-boss worker runs on both
                                               ▼
        RDS PostgreSQL 16 (db.t4g.small, private, 7-day PITR, encrypted)
        S3 private bucket (files; signed URLs only) · SES (email)
        SMS provider (DLT) · WhatsApp (Meta Cloud API or BSP) · Razorpay/Cashfree (per school)
```

- **Region:** `ap-south-1` (Mumbai) for everything, with weekly snapshot copies to `ap-south-2` (Hyderabad). All data stays in India.
- **No NAT gateway, no Redis.** The app servers sit in public subnets, and their security groups accept traffic only from the load balancer. The database is in private subnets and accepts connections only from the app servers. Sessions and the job queue (pg-boss) live in Postgres.
- **One codebase, three folders:**
  - `src/` is the existing React app. The platform console is added as new routes under `/platform`.
  - `server/` is the Hono API, the job worker, the migrations (Drizzle) and the seed scripts.
  - `shared/` holds types, zod schemas and pure business rules (fees, grades, formatting, permissions), imported by both. `src/lib/fees.ts`, `grades.ts` and `format.ts` move here.
- **Infrastructure as code:** Terraform describes dev (local Docker), staging and production. Staging is the same shape as production but smaller, and is switched off outside 9 am–9 pm.
- **Moving the UI onto the API:**
  - Today's selectors are synchronous reads from a zustand store. Each screen gets a TanStack Query loader that fetches its data and fills a client cache, and the selectors read that cache under their existing names.
  - Store actions become API calls that refresh the affected queries.
  - Each page shows the existing `PageSkeleton` while its first load is in flight.
  - The mock data stays as the demo school's seed data and as test fixtures.
- **PDFs:** v1 has no server-side PDF engine. Report cards, receipts and payslips render from data through the existing print views. Parents and staff save them as PDFs from the browser, and emails and WhatsApp messages carry signed links to them.

## 5. Environments, releases and the school lifecycle

**Code environments:** dev (laptop and pull-request previews), staging, production.

- **Release path:** branch → CI (typecheck, lint, unit, integration, leak suite) → merge to `main` → automatic deploy to staging → Playwright end-to-end run → manual promotion to production.
- **Rollout:** a rolling deploy across the two app servers, so there's no downtime. A rollback redeploys the previous build.
- **Deploy window:** never 7:30–10:00 am on school days, on fee due dates or on results days. The deploy job checks a blackout calendar.
- **Migrations:** expand, migrate, then contract, so the previous release still runs against the new schema.

**School lifecycle**, held on the `schools` row:

| State | Behaviour |
|---|---|
| Draft | Contract and plan recorded. No school users yet. |
| Setup | The onboarding team configures the school and runs imports. Each import batch has a dry run, a validation report and an undo. |
| UAT | The school tests on its real data. Messages go only to a whitelist of test numbers and emails, and the gateway runs in test mode. |
| Handover | A go-live checklist: data verified, fees reconciled to the old system, staff invited, gateway live, DLT and WhatsApp templates approved. The school's admin signs off in the app, and the date and signer are recorded. Billing starts on the handover date. |
| Live | Real messages and real payments. |
| Suspended | Read-only (for non-payment or on request). Data is kept. |
| Offboarded | A full export is handed over, then the data is deleted on the agreed retention date. |

Every school also gets a **training sandbox**: a separate tenant with the same configuration and generated fake people, which can be reset. It is used to train staff who join mid-year.

The **demo school** (Aarambh Public School, seeded from `src/mock`) is a permanent tenant used for sales and support. It never holds customer data.

## 6. Multiple schools, data model and isolation

**Isolation, enforced twice**

1. **In the API:** `school_id` comes only from the session, and repository functions require it.
2. **In the database:** the API connects as `app_user`, a role without `BYPASSRLS`. Each request runs in a transaction that begins with `SET LOCAL app.school_id = '<uuid>'`. Every school table has the policy `school_id = current_setting('app.school_id')::uuid` and an index whose first column is `school_id`.

Background jobs set the same variable for the school they belong to. Only the platform console may read across schools, and it does so through a separate `platform_app` role used only by `/platform/*` routes.

**Main tables.** All have `school_id` except the platform ones.

- **Platform:** `schools` (lifecycle state, plan, subdomain, GSTIN, messaging cap, markup), `platform_users`, `platform_audit`, `plans`, `invoices`, `invoice_counters`, `usage_daily`, `support_sessions`.
- **Identity:** `users`, `user_roles` (role and scope; one user can hold several), `sessions`, `otp_challenges`, `consents`.
- **School structure:** `academic_years`, `classes`, `sections`, `subjects`, `school_settings` (grading scheme, report-card layout, number series, branding, enabled modules, languages, holidays).
- **People:** `students`, `guardians`, `student_guardians`, `enrolments` (student, year, section, roll; history is kept across years), `staff`, `staff_documents`.
- **Attendance:** `attendance_registers` (section, date, period or the morning register; submitted by and at), `attendance_marks`, `attendance_corrections`, `staff_attendance`.
- **Timetable:** `timetable_slots`, `substitutions`, `timetable_settings`.
- **Fees:** `fee_heads`, `fee_structures` (versioned per year and class), `instalments`, `concession_rules`, `concessions`, `fee_accounts`, `ledger_entries` (append-only), `payments`, `receipts`, `receipt_counters`, `refunds`, `day_closings`, `gateway_accounts` (keys encrypted), `gateway_events` (raw webhooks, unique by event id).
- **Academics:** `syllabus_plans`, `chapters`, `homework`, `exams`, `exam_papers` (with status), `marks`, `report_cards` (a frozen copy taken at publish).
- **HR:** `leave_requests`, `leave_balances`, `salary_structures`, `payroll_runs`, `payroll_lines`, `payslips`, `claims`, `holidays`.
- **Communication:** `announcements`, `threads`, `messages`, `calendar_events`, `ptm_events`, `ptm_bookings`, `queries`, `message_log` (one row per send: channel, provider id, status, cost in paise, billed amount), `push_subscriptions`, `templates`.
- **Operations:** `audit_log` (append-only), `import_batches`, `idempotency_keys`.

**Conventions**

- IDs are UUID v7. Money is a `bigint` of paise.
- Times are `timestamptz`, shown in IST. Dates follow the April–March academic year.
- Soft-delete is used only where the UI offers restore. Financial and audit rows are never deleted.

**Growth:** attendance is about 20 million rows a year across 10 schools. Indexes on `(school_id, section_id, date)` handle that. Partitioning by year is deferred until about 50 schools.

## 7. Sign-in, roles and permissions

- **Parents:** mobile number plus a 6-digit one-time code.
  - The code goes by WhatsApp, falling back to SMS.
  - Sessions last 180 days and slide with use.
  - The number matches guardian records, which links all their children. If the same number exists at two schools, the parent picks a school.
- **Staff:** phone or email plus a password, set from an invite link.
  - Sessions last 30 days on phones and 12 hours on desktops ("Remember this device" extends that).
  - A school can require an authenticator-app code (TOTP) for its admin and accountant roles.
- **Platform team:** email plus a password, TOTP always required, 8-hour sessions.
- **Protection:**
  - codes are limited to 3 per number every 15 minutes and 10 a day, and also limited per IP address;
  - an account locks for 15 minutes after 5 failures;
  - sessions are in HTTP-only, Secure, SameSite=Lax cookies.
- **Roles:**
  - school roles are parent, teacher, principal, non-teaching staff, admin, accountant, front office and counsellor;
  - platform roles are owner and support;
  - someone holding several roles switches between them in the user menu.
- **Permissions:** `can(user, action, record)` checks role, then scope, then state.
  - **Role:** the existing permission table from Settings, with View, Edit or Approve per module, plus rules for sensitive fields.
  - **Scope:** own sections, own children, or the whole school.
  - **State:** a moderated paper, a locked payroll run or a closed day blocks the write.
  - The UI uses the same function only to hide controls.
- **Support access:** "View as school" is read-only, needs a reason, lasts at most 60 minutes, and is written to that school's audit log, which the school can see.

## 8. Business rules

**Every module**

- Each write is one transaction with an idempotency key, and a replayed key returns the first result.
- Sensitive writes add an `audit_log` row with who, what, before, after and when.

**Attendance**

- There is one mark per student per register.
- A phone queues a submission while offline and resends it when the connection returns. The idempotency key prevents duplicates.
- A period register starts from that day's morning absences and approved leave.
- Edits after submission need a reason and are written as corrections.
- Absent alerts go out as a job after submission: push by default, WhatsApp only if the school has switched it on.

**Fees**

- **Ledger:** every charge, payment, concession, reversal, refund and opening balance is a `ledger_entries` row. Balances are calculated from the ledger, and payments go to the oldest open instalment first.
- **Receipts:** each school has one gapless series per financial year, taken with `SELECT … FOR UPDATE` on `receipt_counters` inside the payment transaction.
  - A wrong receipt is cancelled with a reversal entry. Cancelling needs the approver's permission and a reason, and the original stays visible.
- **Online payment:**
  - Each school links its own Razorpay or Cashfree account, so money settles straight into the school's bank account.
  - A payment is recorded only from a webhook whose signature checks out. The event id is unique, so a replay does nothing.
  - A nightly job reconciles the day against the gateway's settlement report and lists any mismatches.
- **Other cases:**
  - Late fees are calculated by a daily job from the school's rule.
  - An advance or excess payment becomes a credit that the next charge uses up.
  - Two guardians can each pay part of an instalment.
  - Refunds need approval and add a ledger entry.
  - Bank deposits are matched to day closings.
- **Day-end:** closing locks the counter for the day and freezes its totals.
- **Concessions:** an approved amount comes off unpaid instalments, latest first. Concession rules are versioned per year.

**Exams and report cards**

- Each paper (exam × section × subject) moves draft → submitted → moderated or approved → published. A submitted paper is locked unless it's sent back.
- Publishing is all-or-nothing for the whole exam. It freezes a copy of every report card in `report_cards`, so the cards don't change if marks are corrected later.
- Grading schemes and report-card layouts are school settings (CBSE first, then state boards and ICSE).

**Payroll**

- **Stages:** draft → calculated → locked → payslips published.
- **Loss of pay** comes from staff attendance and approved leave, skipping holidays. A locked run never changes; a mistake becomes an adjustment line in the next run.
- **Statutory deductions:**
  - EPF: 12% on wages capped at ₹15,000.
  - ESI: 0.75% employee and 3.25% employer, for staff earning up to ₹21,000.
  - Professional tax: state slabs, Karnataka first.
  - TDS: a monthly amount entered by hand per employee.
- **Outputs:** a bank transfer sheet, an EPF ECR file, ESI and PT summaries, and Form 16 data for the school's accountant.

**Student lifecycle and year rollover**

- Section changes, withdrawal (which issues a TC from a gapless certificate series) and readmission all write `enrolments` history.
- **Year rollover** is a guided job that runs in the order:
  1. Create the new academic year.
  2. Copy fee structures for review.
  3. Promote each section to the next class, with exceptions marked by hand (detained or leaving).
  4. Move final-year students to alumni.
  5. Carry unpaid dues forward as opening entries.
  6. Archive the old year as read-only.

  It has a dry run and runs one school at a time.

**Imports**

- There are templates for students, guardians, staff, opening fee balances and last year's marks.
- Each batch has a dry run and a row-level error report.
- The batch commits as one transaction, and the whole batch can be undone while nothing depends on it yet.

## 9. Messaging and notifications

| Message | Default channel | Paid option |
|---|---|---|
| Circulars, homework, marks, fee reminders, report card ready | In-app + web push | WhatsApp or SMS, if the school switches it on |
| Same-day absent alert | Push | WhatsApp |
| Sign-in code | WhatsApp authentication template | SMS fallback |
| Urgent (closure, emergency) | Push + WhatsApp + SMS, chosen by the admin | n/a |

- **Spending caps:**
  - Each school has a monthly cap (for example ₹2,000).
  - The admin is warned at 80%.
  - At 100%, paid channels stop and messages fall back to push until the admin raises the cap.
  - Sign-in codes are exempt from the cap, so nobody is locked out.
- **Before sending:** the compose screen shows the recipient count and the estimated billed cost.
- **Cost tracking:** every send writes a `message_log` row with its provider cost and billed amount. The provider's delivery callbacks update the status.
- **Templates** are registered at the platform level in English, Hindi and Kannada (DLT for SMS, Meta for WhatsApp).
- **Web push** uses VAPID. It works on Android and on iOS 16.4+ once the app is installed, and the parent portal prompts parents to install.

## 10. Platform console (`/platform`)

1. **Schools:** lifecycle state, plan, student count, active users, last activity and go-live date. Filters, and the actions for each state change.
2. **Onboard school:** a wizard for details (name, board, city, GSTIN, contacts, subdomain), plan and price, and modules. It seeds the school's starting data and invites its first admin. The school's own Setup wizard (`/admin/setup`) takes over from there.
3. **School settings:** branding, grading scheme, number series, messaging channels, cap and markup, and the test whitelist for UAT.
4. **Usage and cost**, per school and month:
   - **exact costs:** messages by channel, from `message_log`;
   - **shared costs:** storage and active users;
   - **AWS share:** the AWS bill split across schools in proportion to student count;
   - **margin:** revenue minus cost, per school and for the whole platform.
5. **Billing:**
   - **Plans:** monthly, or an annual prepay with a discount.
   - **Monthly invoice:** the subscription plus messaging with the markup.
   - **GST:** 18%, split into CGST and SGST within the state or IGST across states. The invoice carries both GSTINs and the SAC code, and numbers come from a gapless series per financial year.
   - **Delivery and payment:** the PDF is generated from a print view and emailed. The school pays through a Razorpay payment link, or you mark it paid.
   - **Overdue:** reminders, then a grace period, then a "Suspend" action.
6. **Support:** "View as school" (section 7) and a ticket queue fed by the in-app "Help" form.
7. **Platform audit:** every action taken in the console.

## 11. Security, privacy and compliance

- **Data residency:** all data in India (Mumbai, with backups in Hyderabad).
- **Encryption:** TLS everywhere. RDS and S3 are encrypted with KMS, and the gateway keys inside the database are encrypted again by the application.
- **Files:** no public URLs. Signed links expire after 5 minutes. Uploads are checked by type and size.
- **Headers and limits:** a strict CSP, HSTS and frame-ancestors, plus rate limits on authentication and on write endpoints.
- **Dependencies and secrets:** dependency audits in CI. Secrets in Parameter Store, separate for each environment, and staging never holds a production secret.
- **DPDP:**
  - verifiable parental consent, recorded per purpose (photographs, messaging, bus location);
  - a grievance officer contact in the app;
  - requests to view or correct data;
  - a data export per student and per school;
  - a retention schedule;
  - a written breach-notification runbook.
- **Before launch:** an external security test (VAPT), with its findings fixed before the first school goes live.
- **Legal documents:** terms of service, privacy policy, a data-processing agreement with each school, and the SLA. These are drafted by a lawyer the user chooses.
- **Email:** SPF, DKIM and DMARC on the sending domain.

## 12. Reliability and operations

- **Targets:** at most 5 minutes of lost data. Recovery within 15 minutes after losing a server, and within about 1 hour for a database restore.
- **Backups:**
  - RDS point-in-time recovery for 7 days;
  - a weekly snapshot copied to Hyderabad;
  - S3 versioning;
  - a restore drill before go-live and then every quarter.
- **Monitoring:**
  - CloudWatch alarms on error rate, latency, CPU, memory and database connections;
  - a `/health` check every minute;
  - tighter alarms from 8:00 to 9:30 am on school days, and on fee due dates and results days.
- **Errors:** Sentry's free tier, with personal data stripped before an event is sent.
- **Logs:** structured JSON tagged with `school_id` and a request id, with personal data masked. Kept 14 days.
- **Status and maintenance:** a public status page (free tier) and a maintenance banner the platform console can switch on.

## 13. Testing

| Layer | What it covers |
|---|---|
| Unit (Vitest) | Ledger and allocation, concessions, late fees, receipt formatting, payroll and statutory maths, grading, `can()` |
| Integration (real Postgres in Docker) | Every endpoint. **The cross-school leak suite** (school A tries every read and write against school B). Concurrent receipts (20 at once, no gaps, no duplicates). Webhook replay. Idempotency replay. Migrations applied over the previous release's schema |
| End-to-end (Playwright, staging) | The five demo scripts in `README.md`, plus onboarding → UAT → handover for a new school |
| Browser check (Claude in Chrome) | Every change a user can see: the golden path and one failure path, per affected role |
| Load (k6) | 3,000 users online, with 300 teachers submitting registers within 15 minutes, against a production-sized stack |
| Drills | Restore from backup, server failover, rollback of a release |

## 14. Delivery plan

| Week | Deliverables |
|---|---|
| 1 | Terraform (staging and production skeleton), CI/CD with rollback, the API skeleton, logging, error tracking, health checks, the shared folder |
| 2 | Core schema with row-level security, the leak-test harness, sign-in (codes, passwords, TOTP), `can()`, the audit log, the demo school seed |
| 3 | Platform console: schools, lifecycle, onboarding wizard, per-school settings, subdomains |
| 4 | Imports (dry run, undo, opening balances), Students and Staff moved onto the API (proving the UI migration pattern), UAT and training sandboxes |
| 5 | Attendance (works offline), timetable and substitutions, staff check-in, web push |
| 6 | Fees, part 1: ledger, counter, gapless receipts, reversals, day-end, structures, concessions, late fees |
| 7 | Fees, part 2: Razorpay and webhooks, reconciliation, refunds, advances, split payments, defaulters |
| 8 | Communication, homework and syllabus, messaging providers, caps, message log and markup, email authentication |
| 9 | Exams and report cards, leave, student lifecycle. **The first 2 schools enter UAT** |
| 10 | Payroll and statutory exports, GST invoicing, support tooling, DPDP features. **External security test (VAPT)** |
| 11 | Year rollover, the Play Store app, the load test, the restore drill, security-test fixes. **The first 2 schools go live** |
| 12 | The remaining 8 schools in batches (UAT → handover → live), and launch support |

- **The build runs in 10 phases of numbered prompts** (`School-OS-Backend-Build-Prompts.md`), one prompt per message, pausing for the owner's review at every phase gate.
- **If the plan slips,** payroll and invoicing can move by up to 2 weeks, since neither is needed before the first month-end.
- **What never moves:** school isolation, the money rules in section 8, the security test before go-live, and zero-downtime deploys.

## 15. Open decisions (tracked on the status board)

1. AWS account: upgrade from the free plan before go-live, and confirm where and when the $1,000 credits land.
2. Product name and domain: "zocampus" or "School OS", and the domain schools get subdomains on. Needed by week 3.
3. SMS provider and WhatsApp route. Start registration early; it is needed by week 8.
4. Security-test vendor (week 10) and the lawyer for the legal documents.

## 16. Risks

| Risk | Mitigation |
|---|---|
| 12 weeks is tight for this scope with one person plus AI | Parallel worktrees; payroll and invoicing can slide; v1.1 items are fixed in advance |
| DLT and WhatsApp template approval delays | Start registration in week 1; push and in-app messaging work without them |
| School data imports are messy | Dry runs, row-level error reports, undoable batches, and onboarding starting in week 4 |
| A single database instance (no standby) | 7-day point-in-time recovery, restore drills, and a Multi-AZ upgrade (~₹3,000 a month) once the credits are confirmed or at about 25 schools |
| Mistakes in row-level security policies | Two layers (API and database) plus the leak suite in CI on every change |
| Moving synchronous selectors to API data | Proved on Students and Staff in week 4 before the other modules move |
