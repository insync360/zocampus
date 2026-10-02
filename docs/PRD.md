# School OS: product requirements (v1 production launch)

- **Owner:** Ganesh Palli
- **Date:** 2 October 2026
- **Status:** draft for review
- **Related:**
  - `docs/project-brief.md` (what the product is)
  - `docs/superpowers/specs/2026-10-02-backend-platform-design.md` (technical design)
  - `School-OS-Backend-Build-Prompts.md` (the phased build playbook that implements this PRD)

## 1. Summary

School OS runs the day-to-day operation of an Indian K-12 school. It has a parent portal, a staff portal (teachers, the principal, non-teaching staff) and an admin console, all in one app.

The full UI is built and clickable on mock data. This PRD defines **v1**: the version that runs real schools on real data. It adds a backend, real sign-in, a platform console for the company that runs School OS, and the production practices schools expect.

**Launch target:** 10 paying schools on real data, built and rolled out in 10 phases over about 12 weeks.

## 2. Problem

Indian K-12 schools still run most of their operation on paper registers, spreadsheets, a separate fee package, and WhatsApp groups. The result:

- Parents learn about an absence hours later, or never.
- Fee collection depends on a cashier's ledger and a queue at the counter. Receipts get lost, and reconciliation takes days.
- Marks, report cards and payroll are retyped between spreadsheets, which causes errors at the moments that matter most: results day and salary day.
- Principals have no single view of attendance, syllabus progress, money and staff.
- Schools are now accountable under the DPDP Act for children's data held in many scattered places.

## 3. Goals, non-goals and success measures

**Goals**

1. Run a school's daily operation (attendance, communication, fees, exams, payroll) in one product that teachers and office staff can use without training beyond a one-hour session.
2. Keep each school's data private to that school, inside India, and safe from loss.
3. Make money handling exact and auditable.
4. Onboard a new school in under a week, from contract to live.
5. Earn an 80–85% margin or better at ₹10,000 per school per month.

**Non-goals for v1**

- Groups or trusts owning several schools (one customer is one school).
- Self-service sign-up.
- Native iOS or Android apps beyond a Play Store wrapper of the web app.
- Admissions, transport, library and gate on real data (they stay in demo mode until v1.1).
- AI answers over real data.

**Success measures (first 3 months after launch)**

| Measure | Target |
|---|---|
| Schools live | 10 |
| Registers marked in School OS by 10:00 am on school days | ≥ 95% of sections |
| Parents who signed in at least once | ≥ 70% of families |
| Fee collected through School OS (counter + online) | ≥ 90% of each school's collection |
| Incidents where one school saw another's data | 0 |
| Receipt-number gaps or duplicates | 0 |
| Availability between 7:30 am and 4:30 pm on school days | ≥ 99.9% |
| Cash infrastructure cost per school | ≤ ₹1,200 a month after credits run out |

## 4. Users

| User | What they need from v1 |
|---|---|
| **Parent / guardian** | See today's attendance, homework, marks, fees and notices for each child. Pay fees online. Message the class teacher. Apply for leave. Book a PTM slot. Use it on a cheap Android phone, in their own language. |
| **Teacher** | See today's periods. Mark a register in under a minute between periods, even on poor mobile data. Post homework, update the syllabus, enter marks. Apply for leave and see payslips. |
| **Principal** | See the whole school's numbers and alerts each morning, approve leave, marks and claims, and send circulars. |
| **Office admin / front office** | Set up the school, keep student and staff records, run registers on behalf of teachers, manage the timetable, exams, communication and settings. |
| **Accountant** | Collect fees at the counter, close the day, handle concessions, refunds and defaulters, run payroll, and export to Tally. |
| **Non-teaching staff** | Check in, apply for leave, see payslips. |
| **Platform owner (you)** | Onboard schools, move them from setup to live, see usage, cost and margin per school, invoice schools, and support them safely. |
| **Platform support** | Help a school without being able to change its data, with every access recorded. |

## 5. Business model

- **Price:** ₹10,000 per school per month, plus 18% GST. An annual prepay discount is optional and set per school.
- **Messaging:** SMS and WhatsApp are billed monthly at provider cost plus a markup (default 20%, set per school). Push and in-app notifications are free and are the default channel.
- **Payments:** online fee payments settle straight into the school's own gateway account. The gateway's fees are the school's contract, so School OS never holds fee money.
- **Cost envelope:** costs that scale with schools stay at or under ₹15,000–20,000 a month at 10 schools. AWS (about ₹8,400–11,500 a month) is paid from credits for most of the first year.

## 6. Release plan

The work ships in phases. Each phase ends with something you can check, and the build pauses at every phase gate for your review. The prompt numbers refer to `School-OS-Backend-Build-Prompts.md`.

| Phase | Prompts | Ships | Gate (you can check) |
|---|---|---|---|
| 1 Foundation | 1–6 | Repo layout, AWS staging, CI/CD, API, database with school isolation, sign-in, permissions, audit | Staging URL is live; you sign in as each demo role on real sign-in; the leak tests pass |
| 2 Platform and onboarding | 7–11 | Platform console, school lifecycle, onboarding, school settings, imports, Students and Staff on real data, UAT and training sandboxes | You onboard a test school, import its students and staff, and move it to UAT |
| 3 Daily operations | 12–15 | Timetable, attendance (teacher, console, parent), staff check-in, student leave, push notifications | A teacher marks a register on a phone; the parent gets a push within a minute |
| 4 Fees | 16–20 | Fee setup, ledger, counter and receipts, day-end, concessions, late fees, refunds, online payment, defaulters, reports | A counter payment and an online test payment both produce gapless receipts and show to the parent |
| 5 Communication | 21–24 | Messaging service with caps and costs, circulars, calendar, messages, queries, PTM, homework, syllabus | A circular reaches parents by push; an SMS in UAT reaches only whitelisted numbers; costs appear |
| 6 Academics | 25–27 | Exams, marks entry, moderation, publishing, report cards, principal and admin dashboards on real data | Results publish and parents see a frozen report card |
| 7 HR and payroll | 28–30 | Staff leave, holidays, claims, salary structures, payroll run, payslips, statutory exports | A month's payroll locks, payslips publish, and the bank sheet and EPF file export |
| 8 Platform business | 31–33 | Usage and cost per school, margin, GST invoicing, support access, tickets, status and maintenance banner | You issue a GST invoice for a test school and see its margin |
| 9 Compliance and hardening | 34–38 | Student lifecycle, year rollover, DPDP, security hardening and VAPT, load and restore drills, Play Store app | VAPT findings fixed; load test passes; restore drill timed |
| 10 Launch | 39–41 | 2 pilot schools live, then the other 8 in batches, then the v1.1 backlog | 10 schools signed off and live |

**Optional early pilot:** after Phase 5, a friendly school could go live on attendance, communication and fees only, if you want real feedback before exams and payroll are ready.

**v1.1 (2–3 months after launch):** admissions, transport, library, gate, an automated TDS engine, release notes, feature flags, ID cards, custody restrictions, and a health dashboard for each school.

**Later:** biometric and RFID attendance, GPS buses, Ask AI on real data, self-service sign-up, automatic subscription charging, the iOS App Store.

## 7. Functional requirements

Priority: **M** = must have for launch, **S** = should have (it can slip to the week after launch without blocking go-live).

### 7.1 Platform console and school lifecycle (PLAT)

| ID | Requirement | P |
|---|---|---|
| PLAT-1 | A separate sign-in for the platform team (owner and support roles), with a password plus an authenticator-app code, kept apart from school users | M |
| PLAT-2 | A schools list with lifecycle state, plan, students, active users, last activity and go-live date | M |
| PLAT-3 | Lifecycle states Draft → Setup → UAT → Handover → Live → Suspended → Offboarded, with checks on each transition | M |
| PLAT-4 | An onboarding wizard: details, GSTIN, subdomain, plan and price, modules. It seeds the school's starting data and invites the first admin | M |
| PLAT-5 | Per-school settings: branding, grading scheme, number series, languages, messaging channels, cap, markup, UAT test whitelist | M |
| PLAT-6 | A go-live checklist and an in-app handover sign-off by the school admin, recording the date and the signer | M |
| PLAT-7 | A training sandbox per school, with fake people, that can be reset | S |
| PLAT-8 | The demo school (Aarambh) as a permanent tenant that can be reset | M |
| PLAT-9 | v1.1 modules switched off for real schools and kept available in the demo school | M |

### 7.2 Sign-in and access (AUTH)

| ID | Requirement | P |
|---|---|---|
| AUTH-1 | Parents sign in with a mobile number and a one-time code (WhatsApp, falling back to SMS). Sessions last 180 days and are extended by use | M |
| AUTH-2 | The parent's number links all their children. A number held at two schools gets a school picker | M |
| AUTH-3 | Staff are invited, set their own password, and reset it with a code | M |
| AUTH-4 | A school can require authenticator-app codes for its admin and accountant roles | S |
| AUTH-5 | One person can hold several roles and switch between them | M |
| AUTH-6 | Limits on code requests and failed attempts, and account lockout | M |
| AUTH-7 | Permissions by role, scope and state. The Settings permission table is the source of truth, with field rules for salaries, dues, phone numbers and health notes | M |
| AUTH-8 | An append-only audit log of every sensitive change, which admins can view and filter | M |

### 7.3 School setup, people and data import (CORE)

| ID | Requirement | P |
|---|---|---|
| CORE-1 | Academic years (April–March), classes, sections, subjects and the bell schedule | M |
| CORE-2 | Student and guardian records with enrolment history across years | M |
| CORE-3 | Staff records, documents and roles | M |
| CORE-4 | Spreadsheet import for students, guardians, staff, opening fee balances and last year's marks. Each import has a template, a dry run, a row-level error report, commits as one batch, and can be undone | M |
| CORE-5 | Student lifecycle: section change, withdrawal with a TC from a gapless series, readmission, alumni | M |
| CORE-6 | Year rollover: promotion, alumni, dues carried forward, the old year archived. It has a dry run | M |
| CORE-7 | The school's own Setup wizard (`/admin/setup`) saves to the backend | M |

### 7.4 Attendance and timetable (ATT)

| ID | Requirement | P |
|---|---|---|
| ATT-1 | Teachers mark morning and period registers. The submission works through a dropped connection and is never duplicated | M |
| ATT-2 | A period register starts from the morning's absences and approved leave | M |
| ATT-3 | Editing a submitted register needs a reason and writes a correction to the audit log | M |
| ATT-4 | Console views: today's marking status, marking on a teacher's behalf, monthly register, corrections, head counts | M |
| ATT-5 | The parent sees the latest register of the day, a month calendar and percentages, and can apply for leave. The class teacher approves | M |
| ATT-6 | Staff check-in and out, staff attendance, and manual entry | M |
| ATT-7 | Timetable builder with clash detection, substitutions, and teacher timetables, all on real data | M |
| ATT-8 | Absent alert to parents: push by default, WhatsApp if the school switches it on | M |

### 7.5 Fees (FEE)

| ID | Requirement | P |
|---|---|---|
| FEE-1 | Fee heads, structures versioned per year and class, instalments, route fees, one-time heads | M |
| FEE-2 | An append-only ledger. Balances are calculated from it, and payments go to the oldest dues first | M |
| FEE-3 | Counter collection in cash, cheque, DD, UPI or card, with a receipt from a gapless series per school per financial year | M |
| FEE-4 | Receipts are never edited or deleted. Cancelling is a reversal with a reason and needs approval | M |
| FEE-5 | Day-end close locks the counter and freezes its totals. Deposits are matched to day closings | M |
| FEE-6 | Concession rules and approvals, sibling rules, late fees by a daily rule | M |
| FEE-7 | Refunds with approval, advance payments held as credit, two guardians paying parts | M |
| FEE-8 | Online payment through the school's own Razorpay or Cashfree account. A payment is recorded only from a verified webhook, and every night is reconciled against the gateway | M |
| FEE-9 | Defaulters list, reminders (cost shown before sending), reports, Tally export | M |
| FEE-10 | The parent portal shows fees, instalments, receipts, pay-online and history on real data | M |

### 7.6 Communication and learning (COM)

| ID | Requirement | P |
|---|---|---|
| COM-1 | Circulars to a chosen audience, with templates in English, Hindi and Kannada, scheduling, and delivered and read stats | M |
| COM-2 | Web push and in-app notifications, with an install prompt for the app | M |
| COM-3 | SMS (DLT-registered) and WhatsApp through provider adapters. Every send is logged with its provider cost and billed amount | M |
| COM-4 | A monthly messaging cap per school, a warning at 80%, push-only fallback at 100%. Sign-in codes are exempt | M |
| COM-5 | In UAT and staging, messages go only to whitelisted numbers and emails | M |
| COM-6 | Parent and teacher message threads within messaging hours, and parent queries with replies and status | M |
| COM-7 | School calendar, holidays, PTM events and slot booking | M |
| COM-8 | Homework with attachments and a "seen by" count. Syllabus plans and progress | M |
| COM-9 | Email (invites, receipts, invoices) from an authenticated domain (SPF, DKIM, DMARC) | M |

### 7.7 Exams and report cards (ACA)

| ID | Requirement | P |
|---|---|---|
| ACA-1 | Exam setup and papers per section and subject, with a grading scheme per school | M |
| ACA-2 | Keyboard-fast marks entry, pasting, and Excel import with validation | M |
| ACA-3 | Paper workflow: submitted → moderated or approved → published. Papers are locked after submission | M |
| ACA-4 | Publishing is all-or-nothing and freezes every report card | M |
| ACA-5 | Report cards in the parent portal, and a whole-class print run | M |
| ACA-6 | Principal and admin dashboards, alerts and reports on real data | M |

### 7.8 HR and payroll (HR)

| ID | Requirement | P |
|---|---|---|
| HR-1 | Staff leave requests, approvals and balances. Holidays per school | M |
| HR-2 | Reimbursement claims, with approval and payment through payroll or separately | M |
| HR-3 | Salary structures and templates. Changes apply from a chosen month | M |
| HR-4 | Payroll run with loss of pay from attendance and leave. It moves draft → calculated → locked → payslips published, and a locked run never changes | M |
| HR-5 | EPF, ESI and professional tax calculated, with TDS entered by hand. Exports: bank sheet, EPF ECR, ESI and PT summaries, Form 16 data | M |
| HR-6 | Payslips on the staff portal, printable | M |

### 7.9 Platform business (BILL)

| ID | Requirement | P |
|---|---|---|
| BILL-1 | Monthly usage per school: messages by channel, storage, active users | M |
| BILL-2 | Cost and margin per school and for the platform. The AWS bill is shared by student count | M |
| BILL-3 | GST invoices (CGST and SGST, or IGST) from a gapless series per financial year, as a PDF, emailed | M |
| BILL-4 | Invoice payment by Razorpay payment link or marked paid by hand; reminders, a grace period, then a suspend action | M |
| BILL-5 | "View as school" support access: read-only, with a reason, at most 60 minutes, recorded in the school's audit log | M |
| BILL-6 | In-app Help and ticket queue, a public status page, and a maintenance banner | S |

### 7.10 Privacy and compliance (CMP)

| ID | Requirement | P |
|---|---|---|
| CMP-1 | Verifiable parental consent recorded per purpose (photographs, messaging, location) | M |
| CMP-2 | A grievance officer contact, and requests to view or correct data | M |
| CMP-3 | Data export per student and per school, a retention schedule, and offboarding with deletion | M |
| CMP-4 | A breach-notification runbook | M |
| CMP-5 | Statutory reporting stays as built in the UI (UDISE+ and similar checklists) on real data | S |

## 8. Non-functional requirements

| Area | Requirement |
|---|---|
| **Isolation** | No school can read or write another's data. This is enforced in the API and again in the database, and tested on every change |
| **Residency** | All data and backups stay in India (Mumbai, with copies in Hyderabad) |
| **Performance** | 300 registers submitted within 15 minutes with 3,000 users online. 95% of page loads finish under 2 s on a 4G phone |
| **Availability** | 99.9% between 7:30 am and 4:30 pm on school days. No deploys from 7:30 to 10:00 am on school days, or on fee due dates and results days |
| **Recovery** | At most 5 minutes of lost data. Recovery within 15 minutes after losing a server and about 1 hour for a database restore. Restore drill every quarter |
| **Security** | TLS, encryption at rest, signed file links, a strict CSP, rate limits, an external VAPT before launch with its findings fixed |
| **Audit** | Sensitive changes record who, what, before, after and when, and can't be edited |
| **Languages** | Parent and staff portals in English, Hindi and Kannada. Another Indian language can be added without changing screens |
| **Formatting** | Indian numbers (₹6,20,000, ₹6.2L), Indian dates, an April–March academic year, IST |
| **Devices** | Office use on desktops first. Parents and teachers on phones, as an installable PWA plus a Play Store app. The console works on tablets |
| **Accessibility** | Keyboard use, visible focus, labels where colour carries meaning, reduced motion respected |
| **Cost** | Within the cost envelope in section 5 |

## 9. Integrations

| Integration | v1 role | Owner of the account |
|---|---|---|
| Razorpay or Cashfree | Online fee payment; payment links for School OS invoices | Each school (fees); School OS (its own invoices) |
| SMS provider (DLT-registered, e.g. MSG91) | Sign-in codes, alerts | School OS (costs re-billed) |
| WhatsApp (Meta Cloud API or a BSP) | Sign-in codes, alerts, circulars | School OS (costs re-billed) |
| Amazon SES | Email | School OS |
| Web push (VAPID) | Free notifications | School OS |
| Tally | Export only | n/a |
| Biometric, GPS, government portals | Later | n/a |

## 10. Decisions needed from the owner

| Decision | Needed by |
|---|---|
| AWS account: upgrade from the free plan; confirm where and when the $1,000 credits land | Phase 1 |
| Product name and domain (the repo is "zocampus", the UI says "School OS") | Phase 2 |
| SMS provider and WhatsApp route (registration takes 1–3 weeks, so start in Phase 1) | Phase 5 |
| Security-test vendor; lawyer for terms, privacy policy, data-processing agreement and SLA | Phase 9 |
| Which 2 schools pilot first, and the batch order for the other 8 | Phase 9 |

## 11. Risks

| Risk | Mitigation |
|---|---|
| Schedule pressure with one person plus AI | Phase gates, parallel worktrees, a fixed v1.1 list, and an optional early pilot after Phase 5 |
| DLT and WhatsApp approvals take time | Register in Phase 1; push and in-app work without them |
| Messy legacy data | Dry-run imports with error reports and undo; onboarding starts early |
| A single database instance | Point-in-time recovery, drills, and a Multi-AZ upgrade at about 25 schools or once credits are confirmed |
| Messaging costs eat the margin | Push by default, per-school caps, billing with a markup |

## 12. Glossary

- **Tenant:** one school's isolated data.
- **UAT:** the school's own test stage on its real data before go-live.
- **Handover:** the school's signed acceptance that starts billing.
- **DLT:** India's registry for commercial SMS templates.
- **VAPT:** an external vulnerability and penetration test.
- **LOP:** loss of pay.
- **TC:** transfer certificate.
