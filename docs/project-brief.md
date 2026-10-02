# School OS — project brief

A single system that runs the day-to-day operation of an Indian K-12 school, for parents, teachers, the principal and the school office.

This document describes **what the product is and what it must do**. It deliberately contains no architecture, no infrastructure and no technology choices beyond what already exists, so that the backend and hosting design stays open.

---

## 1. What we are building

One product, three portals, one shared design system, one database of school data.

| Portal | Who signs in | What they do |
|---|---|---|
| **Parent portal** | Parents and guardians | Follow their child: attendance, homework, marks, report cards, fees and payments, circulars, messages to the class teacher, school calendar, PTM booking, leave requests, bus details |
| **Staff portal** | Teachers, the principal, non-teaching staff | Teachers: today's periods, attendance, syllabus, homework, marks entry, student profiles, their own leave and payslips. The principal: whole-school dashboard, academics, people, money, and a question box answered from school data |
| **Admin console** | Office administrator, accountant, front office | Everything the office runs: students, staff, attendance registers, timetable, exams, fees counter, admissions, payroll, transport, library, gate, communication, reports and settings |

**Current status:** the entire user interface is built and clickable, running on mock data, with no backend. 36 screens across the three portals, in three languages, with print layouts, phone and tablet support. A live demo is deployed.

**What comes next:** the backend. The UI reads all its data through one layer of selectors and writes through one set of actions, so that layer is the seam a real backend plugs into.

---

## 2. Roles

Six sign-in roles, each with its own menu, its own home screen and its own permissions.

| Role | Scope of what they see |
|---|---|
| Parent / guardian | Their own children only. A parent with two children switches between them |
| Teacher | Their own sections and subjects. A class teacher sees more of their own class than a subject teacher does |
| Principal | The whole school, mostly read-only, plus approvals |
| Office administrator | The whole school, with edit rights across modules |
| Accountant | Fees, collections, payroll and finance reports |
| Non-teaching staff | Their own attendance, leave and payslips |

Admissions counsellors are staff with access to the admissions pipeline.

---

## 3. What each portal contains

### Parent portal — 5 screens
- **Home** — today at a glance: attendance, latest homework, latest circular, fees due, bus details, the week ahead
- **Attendance** — month calendar, percentage for the month and the term, absence reasons, apply for leave
- **Learning** — homework with attachments and a done tick, weekly timetable, marks per exam with class average and rank, monthly progress reports
- **Fees** — annual fee, what is paid, what is due, instalments, online payment, receipts and payment history
- **Inbox** — circulars, chat with the class teacher, school calendar, photo gallery, PTM slot booking, and raising a query with the office

### Staff portal — teacher, 6 screens
- **Today** — the day's periods, check-in, and what needs doing
- **Attendance** — mark a register (daily or per period, keyboard-fast), correct a submitted one with a reason, and see history
- **Class** — syllabus progress per chapter, and posting homework
- **Marks** — marks entry with validation, paste from a spreadsheet, import from Excel, submit for moderation
- **Students** — student profiles, remarks, and approving parents' leave requests
- **Me** — own leave, payslips, reimbursement claims, weekly timetable

### Staff portal — principal, 5 screens
- **Today** — whole-school numbers, alerts that need attention, an approvals queue
- **Academics** — syllabus progress across classes, exam status and results analysis
- **People** — students and staff, attendance, leave approvals
- **Money** — collections, dues, defaulters, expenses
- **Ask AI** — plain-language questions answered from the school's own data, with sources

### Admin console — 15 modules
- **Dashboard** — whole-school attendance, collections, alerts, admissions funnel, setup progress
- **Students** — list, filters, full profile, add one, import many from a spreadsheet, certificates
- **Staff** — directory, profile, documents, attendance, leave, timetable, payroll, appraisal
- **Attendance register** — today's marking status by class, marking on behalf of a teacher, monthly register, corrections audit, staff attendance
- **Timetable** — week-grid builder with clash detection, auto-fill, substitutions for absent teachers
- **Academics and exams** — syllabus plans, exam creation, marks moderation, publishing results, report cards
- **Communication** — compose circulars to a chosen audience, delivery and read stats, templates in three languages, calendar, PTM scheduling, parent queries
- **Fees** — collection counter, fee structure, concessions, defaulters, reports, day-end close
- **Admissions** — enquiry pipeline (a board from enquiry to admitted), follow-ups, admission, seat matrix, analytics
- **HR and payroll** — leave approvals, monthly payroll run, salary structures, claims, statutory filings, holidays
- **Transport** — routes, stops, riders, vehicles and documents, live bus view, alerts
- **Library** — catalogue, issue and return, fines, overdue list
- **Gate** — authorised pickup persons, early-exit passes, visitor log
- **Reports and compliance** — a library of reports, scheduled email delivery, and statutory filings
- **Settings** — school profile, modules on or off, roles and permissions, users, integrations, audit log, data export, and a go-live setup wizard

### Printed documents — 6
Fee receipt, payslip, class timetable, attendance register, certificates (bonafide, transfer), and report cards including a whole-class print run.

---

## 4. Requirements

### Multi-school
- One system serves many schools. Each school sees only its own data, with no exception.
- A school is set up by an automated onboarding: create the school, seed its classes, subjects, fee heads, templates and holidays, then invite its first administrator.
- Each school configures its own branding, modules, languages, grading scheme, academic calendar and numbering series.
- Onboarding usually starts with importing the previous system's data from spreadsheets: students, staff, fee balances, last year's marks.

### Permissions
- Permission is by role **and** scope **and** state: "a teacher may edit marks, for their own sections, in this exam, until the moderation window closes".
- Field-level rules matter: salaries, fee dues, guardian phone numbers and health notes each need their own answer.
- Approval chains for marks moderation, leave, concessions, fee waivers and payroll.
- Every sensitive change is recorded: who, what, before, after, when.

### Environments
- A place to develop, a place to test with realistic but non-real data, and production. A demo school for sales and support that is never a customer's data.
- Releases must avoid the school day's critical hours: first period, fee deadlines, exams, results day.

### Language and formatting
- English, Hindi and Kannada across the parent and staff portals. More Indian languages should be addable without touching screens.
- Indian number formatting everywhere (₹6,20,000 and ₹6.2L), Indian date formats, and the school's academic year (April to March).

### Devices
- Desktop-first for the office, phones for parents and teachers, tablets for the console. Installable as an app on a phone.

### Money
- Fee structures versioned per year and class; instalments, concessions, sibling rules, transport fees by route, fines.
- Online payment for parents and a cash/cheque/UPI counter for the office, with a day-end close.
- Receipt numbers in a gapless series per school per year. A wrong receipt is reversed, never edited or deleted.
- Payroll with attendance-driven loss of pay, and Indian statutory deductions (EPF, ESI, professional tax, TDS with Form 16).

### Messages to families
- In-app, push, SMS, WhatsApp and email, chosen by urgency and by what the family reads, in the family's language.
- Delivery status and per-school cost tracking, because schools are billed for messages and will query the count.
- Indian rules apply: SMS templates must be registered on the telecom regulator's DLT platform, and WhatsApp needs approved templates through a Business Solution Provider.

### Privacy and compliance
- This is children's data under India's DPDP Act. Parental consent per purpose (photographs, biometrics, bus location), the right to see and correct it, a retention schedule, and breach notification.
- Data stays in India.
- Statutory reporting: UDISE+, board portals, RTE quota figures.

### Integrations expected
Payment gateway, SMS provider, WhatsApp, biometric or RFID attendance devices, GPS bus tracking, accounting export (Tally is still the norm), and government portals.

---

## 5. Scale we are designing for

| | |
|---|---|
| Schools at launch | 10 |
| Students per school | ~1,000 |
| Parent logins | ~2 per student, so ~20,000 |
| Staff per school | ~75 |
| Busiest moments | Attendance 8:00–9:30am on school days; fee due dates; results publication day |
| Data growth | Attendance is the big one: roughly 2 million rows per school per year if every period is recorded |
| Documents | Student photographs, identity documents, generated receipts, report cards and payslips |

The system should stay affordable at 10 schools and not need rewriting at 100.

---

## 6. What exists today

- **A complete, clickable UI** built from a 36-step plan: React, TypeScript, Tailwind, running entirely on mock data held in the browser.
- **One fictional school** as fixtures — Aarambh Public School, Bengaluru, 160 students across four sections, a fixed date and time so every screen agrees — used for demos and as test data.
- **Everything is reachable**: every button does something visible, and the cross-portal flows work end to end. Marking a student absent shows on the parent's phone; collecting a fee updates the parent portal; publishing exam results makes them visible to families.
- **Three languages, print layouts, phone and tablet layouts, and a demo script per role.**
- **A live demo** on a public URL.
- **No backend, no authentication, no real data.** Refreshing the page resets everything.

Two things the UI already settles, which the backend should follow rather than re-decide: the permission matrix (six roles against every module, plus field rules) and the rules for attendance, fees and exam publishing.

---

## 7. Constraints

- **Cost matters more than sophistication.** The architecture should be the cheapest thing that is safe for children's data and school money, and should scale by adding schools, not by adding stacks.
- **Indian context is not optional**: DPDP consent, data residency, DLT-registered SMS, UPI payments, the April–March academic year, CBSE and state board conventions.
- **Schools notice breakage instantly** — attendance at 8am, fees on a due date, results on results day. Reliability during those windows matters more than features.
- **The people using it are not technical.** A class teacher marks attendance between periods on a phone; an office clerk collects fees at a counter with a queue in front of them.
