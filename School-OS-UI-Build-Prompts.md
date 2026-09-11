# School OS — UI build playbook for an AI builder (web first)

36 prompts (Prompt 0 plus 35 build prompts), in build order, that take an AI builder (Lovable, Bolt, Replit Agent, v0, or similar) from an empty project to a clickable, demo-ready **web** UI for all three surfaces: Parent portal, Staff portal (teacher + principal), and the Admin console. Everything runs on mock data; no backend yet. Mobile responsiveness is a separate phase at the end.

## How to use this

1. Paste **Prompt 0** first. It gives the builder the whole product context. Paste it again any time the builder starts inventing its own colours, names or layouts.
2. Then paste **one prompt per message**, in order. Wait for it to finish. Open the screen and check the **Done when** list before moving on.
3. If something breaks or drifts, use the **Fix prompt** template at the end. Don't stack a fix and a new feature in the same message.
4. Commit (or snapshot) after every prompt that passes. Regressions are the main cost with AI builders, and a snapshot makes them free to undo.
5. Each prompt ends with the same line: *reuse the design system, don't change other screens*. Keep it there. It's what stops the builder from restyling your app every time.

## Assumptions

- **Web only, desktop first.** All three surfaces are web portals in one codebase, designed for a laptop screen (1280–1440px). No phone frames, no bottom tab bars, no mobile-only patterns. Layouts use fluid CSS grid and flex with max-widths, never fixed page widths, so the responsive pass in Phase 8 is mostly breakpoints.
- **Stack:** React + Vite + TypeScript + Tailwind CSS + shadcn/ui + lucide-react icons + react-router + recharts. If your builder defaults to Next.js, accept that; nothing below depends on Vite.
- **Mock data only.** All numbers come from a single `src/mock` folder so every screen agrees. Backend wiring (Supabase or your own API) is a separate playbook.
- **Design system = the blueprint.** Same module colours, status colours, role accents and rules as the Product Blueprint V2. Prompt 1 encodes them.
- **v0 users:** v0 works per component rather than per app. Use the same prompts, but paste the "Components" and "Layout" sections one component at a time.

## What you can demo after each phase

| Phase | Prompts | You can show |
|---|---|---|
| 1 Foundation | 0–3 | Role switcher, one app shell for all roles, design system |
| 2 Parent portal | 4–8 | Child dashboard, attendance, homework and marks, fees with online payment, inbox |
| 3 Teacher portal | 9–13 | Today screen, keyboard-fast attendance, syllabus, homework, marks, leave and payslips |
| 4 Principal portal | 14–16 | Today dashboard, alerts, drill-downs, Ask AI (mocked) |
| 5 Console V1 | 17–23 | Dashboard, students, staff, attendance register, timetable, academics, communication |
| 6 Console V1.5–V2 | 24–29 | Fees counter, admissions pipeline, payroll, transport, reports, settings and setup wizard |
| 7 Polish | 30–33 | Empty states, languages, printable receipts and report cards, QA pass |
| 8 Responsive | 34–35 | Parent and Staff portals on phones, console on tablets, PWA install |

---

## Prompt 0 — Project context (paste first, and again whenever the builder drifts)

```
You are building the UI for "School OS": one application that runs the complete day-to-day operation of an Indian K-12 school. This project is UI ONLY with mock data. No backend, no auth, no API calls. Every screen must be fully clickable with local state.

PRODUCT IN ONE LINE: One app. One school. Everything in one place.

THREE SURFACES, ONE WEB CODEBASE, ONE APP SHELL (left sidebar + top bar), DESKTOP FIRST:
1. Parent portal (routes under /parent) — parents see their children: attendance, homework, marks, fees, messages.
2. Staff portal (routes under /staff) — teachers mark attendance, update syllabus, post homework, enter marks, apply leave. The principal uses the same shell with a different navigation: Today dashboard, Academics, People, Money, Ask AI.
3. Admin console (routes under /admin) — admin/HM, accountant, front office: setup, students, staff, attendance registers, timetable, exams, communication, fees counter, admissions, payroll, reports, settings.
Build for a 1280–1440px laptop screen. Do NOT build mobile layouts now; that is a later phase. Use fluid grid/flex layouts with max-widths (no fixed page widths) so adding breakpoints later is easy.

TEN MODULES, EACH WITH ITS OWN COLOUR (use these exact hex values everywhere):
- Admissions #A21CAF (tint #FDF4FF)
- Students #2563EB (tint #EFF6FF)
- Attendance #0F766E (tint #F0FDFA)
- Academics #6D28D9 (tint #F5F3FF)
- Finance #047857 (tint #ECFDF5)
- HR & Payroll #C2410C (tint #FFF7ED)
- Communication #BE123C (tint #FFF1F2)
- Operations #4D7C0F (tint #F7FEE7)
- Reports #475569 (tint #F8FAFC)
- AI Copilot: the only gradient in the app, #4338CA to #DB2777

STATUS COLOURS (pills and dots only, never backgrounds): good #16A34A, attention #D97706, action #DC2626.
ROLE ACCENTS (primary button + active nav item): Principal indigo #4338CA, Teacher/staff teal #0F766E, Parent rose #BE123C, Admin blue #2563EB, Accountant green #047857.
NEUTRALS: ink #14213D (text), ink-2 #3D4663, ink-3 #6B7390, paper #FFFFFF, paper-2 #F4F6FB (section backgrounds), line #E3E7F0 (borders), brand #4338CA.

DESIGN RULES:
- Light theme only. Colourful, but every colour means something: module identity, status, or role. No decorative gradients.
- Typography: "Plus Jakarta Sans" for everything, with "Noto Sans" as fallback so Hindi/Kannada/Tamil text renders. Big numbers on stat tiles.
- Indian number formatting always: ₹6,20,000 and ₹6.2L, never ₹620,000. Dates like "Thu, 10 Sep".
- Web patterns: left sidebar navigation, page header with actions on the right, master-detail splits (list left, detail right), right-side panels (480px) for forms, centered dialogs for confirmations, data tables with sort/filter/selection, keyboard shortcuts where entry is repetitive (attendance, marks).
- The first screen of every role is a to-do list, not a menu: teachers see today's periods, principals see alerts, parents see their child.
- Empty states say what to do next ("No homework posted today. Post homework"), never just an illustration.
- Buttons name the action and keep the name: "Mark attendance" → toast "Attendance marked".

MOCK SCHOOL: Aarambh Public School, Bengaluru. CBSE. Academic year 2026-27. Today is Thursday 10 September 2026.
School-wide numbers (hard-coded constants for dashboards): 1,250 students, 75 teachers, today's student attendance 94.5%, staff attendance 96% (72 of 75), fee collected today ₹2,45,000, this month ₹18,40,000, outstanding ₹6,20,000 across 127 students, collection 89%, academic progress 72% vs expected 76%.
People: Principal Meera Nair. Teachers Priya Sharma (Maths, class teacher of 10-A), Ravi Kumar (Science), Anitha Rao (English). Parent login: the Sharma family — father Suresh Sharma, mother Kavita Sharma, children Rahul Sharma (10-A, roll 12) and Ananya Sharma (6-B, roll 7). Rahul: attendance 94%, annual fee ₹60,000 (Tuition 40,000, Transport 10,000, Activities 5,000, Exam 5,000), paid ₹40,000, ₹20,000 due on 15 Sep, bus Route 3 Jayanagar 7:42 AM.

WORKING RULES FOR YOU (the builder):
- Keep all mock data in src/mock, shared by every screen. Never hard-code numbers inside a screen.
- Reuse the shared components in src/components/app. Do not restyle existing screens when adding new ones.
- Every interactive element must do something visible (navigate, open a panel, update state, show a toast).
- When I ask for a screen, build only that screen and the components it needs. Do not touch other routes.
- End every task with a short list of what you built and any assumptions.
```

---

# Phase 1 — Foundation

## Prompt 1 — Project, design tokens, shared components

```
Set up the project and the design system. No product screens yet, only a /styleguide page that shows every component.

STACK: React + TypeScript + Vite, Tailwind CSS, shadcn/ui, lucide-react, react-router-dom, recharts. Load "Plus Jakarta Sans" (400/500/600/700/800) and "Noto Sans" from Google Fonts; body font stack "Plus Jakarta Sans", "Noto Sans", system-ui.

TAILWIND TOKENS — extend the theme with named colours using the exact hex values from the project context: ink, ink2, ink3, paper, paper2, line, brand; module colours adm, stu, att, aca, fin, hr, com, ops, rep each with a matching tint (adm-tint etc.); status good, warn, bad; role accents role-principal, role-teacher, role-parent, role-admin, role-accountant. Add a CSS class .bg-ai for the AI gradient (#4338CA to #DB2777, 100deg). Border radius: 8px controls, 12px cards, 16px panels and dialogs. Control height 40px; table row height 44px.

FORMAT HELPERS in src/lib/format.ts:
- formatINR(620000) → "₹6,20,000"; formatINR(2450000) → "₹24,50,000"
- formatINRShort(620000) → "₹6.2L"; formatINRShort(24500000) → "₹2.45Cr"; below 1 lakh → "₹45,000"
- formatDate(date) → "Thu, 10 Sep"; formatDateLong → "Thursday, 10 September 2026"; formatTime → "8:55 AM"
- pct(0.945) → "94.5%"; amountInWords(20000) → "Rupees twenty thousand only"

SHARED COMPONENTS in src/components/app (each with typed props and a story on /styleguide):
- StatTile: label, value, sub, module colour (solid module background, white text, big value). StatTileLight: tinted background, coloured value, for dense grids.
- StatusPill: variant good | warn | bad | neutral, with dot + label.
- ModuleChip: module name in its colour, small rounded chip.
- AlertRow: status dot, text, optional right-side action, clickable.
- PageHeader: title, subtitle, optional back link, right-side actions slot.
- Tabs: shadcn tabs styled with the role accent underline; support a ?tab= query param helper.
- SidePanel: right-side drawer, 480px wide (640px "wide" variant), title, scrollable body, sticky footer actions. This is the default container for forms.
- Dialog: centered modal for confirmations and short flows, with a step indicator option.
- EmptyState: icon, title, one-line description, primary action button.
- DataTable: columns config, sortable headers, row click, checkbox selection with a bulk action bar, sticky header, pagination, column visibility, empty state, dense/comfortable toggle.
- FilterBar: a row of selects/search/toggles with an "applied filters" chip strip and "Clear".
- MoneyText: renders formatINR with optional short form and colour.
- Avatar: initials fallback with a deterministic colour from the name.
- MasterDetail: two-column layout helper (list column 360px, detail fills the rest) with an optional collapse.
- Toast: shadcn toast with helpers toast.success / toast.info / toast.error.

RULES: visible keyboard focus rings everywhere; respect prefers-reduced-motion; no dark mode; fluid widths (percent/max-width), never fixed page widths.

DONE WHEN:
- /styleguide renders every component in every variant, the full palette with names and hex values, and the format helper outputs listed above.
- Tailwind classes like bg-att, text-fin, bg-adm-tint, text-good work.
```

## Prompt 2 — Mock data and role switcher

```
Create the shared mock data layer and a role switcher. No product screens yet.

FOLDER src/mock with typed fixtures and an index that exports selectors. Types (keep them simple, in src/mock/types.ts):
- School { name, board, academicYear, logoUrl, address }
- Section { id, className, sectionName, classTeacherId, room }  e.g. "10-A"
- Subject { id, name, code }
- Student { id, admissionNo, firstName, lastName, photoUrl?, sectionId, rollNo, dob, gender, house, guardianIds[], siblingIds[], routeId?, stopName?, apaarId, attendancePct, feeStatus: 'paid'|'due'|'overdue' }
- Guardian { id, name, relation, phone, email?, language: 'en'|'hi'|'kn', hasWhatsApp }
- Staff { id, employeeId, name, type: 'teaching'|'non-teaching', department, subjectIds[], sectionIds[], joiningDate, attendancePct, leaveBalance: { CL, SL, EL }, salary: { basic, allowances: {name, amount}[], deductions: {name, amount}[] } }
- TimetableSlot { id, sectionId, day: 1-6, period: 1-8, startTime, endTime, subjectId, teacherId, room }
- AttendanceRecord { id, studentId, date, status: 'present'|'absent'|'late'|'halfday'|'leave'|'holiday', period? }
- StaffAttendance { staffId, date, status, checkIn?, checkOut? }
- SyllabusPlan { id, sectionId, subjectId, teacherId, chapters: Chapter[] }
- Chapter { id, title, targetStart, targetEnd, actualEnd?, progressPct, status: 'not_started'|'in_progress'|'completed' }
- Homework { id, sectionId, subjectId, teacherId, title, description, dueDate, postedAt, attachmentName? }
- Exam { id, name, term, sectionIds[], subjects: {subjectId, maxMarks, date}[], status: 'draft'|'marks_entry'|'moderation'|'published' }
- Mark { examId, studentId, subjectId, marks: number|null, absent: boolean }
- FeeStructure { className, heads: {name, amount}[], instalments: {name, dueDate, amount}[] }
- FeeAccount { studentId, annualFee, paid, due, concessions: {name, amount}[], instalments: {name, dueDate, amount, status: 'paid'|'due'|'overdue', paidOn?, receiptNo?}[] }
- Payment { id, studentId, date, amount, mode: 'upi'|'card'|'netbanking'|'cash'|'cheque', receiptNo, head, status }
- Announcement { id, title, body, audience, channels: ('push'|'whatsapp'|'sms')[], sentAt, delivered, read, attachmentName?, unread: boolean }
- CalendarEvent { id, title, date, type: 'holiday'|'exam'|'ptm'|'event'|'fee_due' }
- LeaveRequest { id, staffId, type: 'CL'|'SL'|'EL', from, to, reason, status: 'pending'|'approved'|'rejected' }
- Enquiry { id, childName, classApplying, guardianName, phone, source: 'walk-in'|'website'|'whatsapp'|'referral'|'phone', stage: 'new'|'contacted'|'visit'|'applied'|'test'|'offered'|'admitted'|'lost', counsellorId, nextFollowUp, notes: {at, text}[], documents: {name, received: boolean}[] }
- Payslip { staffId, month, earnings: {name, amount}[], deductions: {name, amount}[], net }

DATA VOLUME: sections 10-A, 9-B, 8-A, 6-B with 40 students each (160 total) using realistic Indian names from across the country; the Sharma children as specified in the context (Rahul in 10-A roll 12, Ananya in 6-B roll 7, siblings, guardians Suresh and Kavita). 25 teachers including Priya Sharma, Ravi Kumar, Anitha Rao; 10 non-teaching staff. A full 6-day timetable for each section, 8 periods, 8:30 AM to 3:30 PM with a lunch break after period 4. 60 school days of attendance history with ~6% absence, Rahul at 94%. Grade 10 Maths syllabus with 20 chapters (Priya Sharma) where "Quadratic Equations" is at 75% in progress and overall actual is 61% vs expected 75%. Two exams: Unit Test 1 (published) and Mid-term (marks_entry). Fee structures for each class; Rahul's account exactly as in the context. 12 announcements, 10 calendar events in September–October 2026 (PTM on Sat 12 Sep, unit test Tue 15 Sep, Dussehra holidays), 25 enquiries spread across stages, 6 leave requests (2 pending), payslips for August 2026.

School-wide dashboard numbers are constants in src/mock/school.ts (1,250 students etc. from the context). Add a comment: lists show sample sections, aggregates show the whole school.

SELECTORS in src/mock/index.ts: getStudent(id), getStudentsBySection(id), getGuardiansOf(studentId), getChildrenOf(guardianId), getTodayPeriods(teacherId, date), getAttendance(studentId, month), getSyllabus(sectionId, subjectId), getFeeAccount(studentId), getHomework(sectionId), getMarks(examId, sectionId, subjectId), getEnquiriesByStage(), getPendingApprovals().

IN-MEMORY STORE: a small zustand store (src/store) holding mutable copies of attendance, homework, chapters, marks, leave, enquiries, announcements, payments, so screens can write during the session and every screen sees the change. Reset on page reload is fine.

APP CONTEXT: currentRole ('parent'|'teacher'|'principal'|'admin'|'accountant'), currentUser, selectedChildId (for parents), activeModules (all on by default).

ROLE SWITCHER at /switch: five large cards (Parent — Sharma family, Teacher — Priya Sharma, Principal — Meera Nair, Admin, Accountant) each with the role accent colour; clicking sets the context and navigates to that role's home (/parent, /staff, /staff, /admin, /admin/fees). Also a small "Switch role" item in the user menu (dev only). Make / redirect to /switch.

DONE WHEN: /switch works, the store and selectors exist, and a temporary /debug page lists counts (students, staff, slots, attendance records, enquiries) to prove the data is loaded.
```

## Prompt 3 — One app shell for every role

```
Build the app shell used by /parent/*, /staff/* and /admin/*. One component, configured per role.

LAYOUT: left sidebar 240px (collapsible to a 64px icon rail, state remembered), top bar 60px, content area with 28px padding and max-width 1440px, centered. Sidebar background paper, active item in the role accent (tinted background, accent text and a 3px accent bar on the left). Page transitions: none.

SIDEBAR CONTENT per role:
- Parent (rose): child switcher at the top (avatar + "Rahul, 10-A", dropdown to switch to "Ananya, 6-B"); items Home (/parent), Attendance (/parent/attendance), Learning (/parent/learning), Fees (/parent/fees), Inbox (/parent/inbox) with an unread badge.
- Teacher (teal): Today (/staff), Attendance (/staff/attendance), Class (/staff/class), Marks (/staff/class/marks), Students (/staff/students), Me (/staff/me).
- Principal (indigo): Today (/staff), Academics (/staff/academics), People (/staff/people), Money (/staff/money), Ask AI (/staff/ask) — the Ask AI item uses the AI gradient icon.
- Non-teaching staff (teal): Today (/staff), Me (/staff/me).
- Admin (blue), grouped by suite with a small square module-colour dot per item: Overview: Dashboard (/admin). Grow: Admissions (/admin/admissions). Run the day: Students (/admin/students), Staff (/admin/staff), Attendance (/admin/attendance), Timetable (/admin/timetable), Academics (/admin/academics), Exams (/admin/exams), Communication (/admin/communication). Money: Fees (/admin/fees), Expenses (/admin/expenses), Payroll (/admin/hr). Operate: Transport (/admin/transport), Library (/admin/library), Gate (/admin/gate), Reports (/admin/reports). Bottom: Settings (/admin/settings), Setup wizard (/admin/setup).
- Accountant (green): Dashboard, Fees, Expenses, Payroll, Reports, Settings only.
Hide any item whose module is off in activeModules.

TOP BAR: left = school logo + "Aarambh Public School" and the academic year "2026-27" as a select; centre = global search (students, staff, receipts — UI only, opens a results dropdown from mock data); right = "Thu, 10 Sep 2026", notifications bell with a dropdown of the 5 latest items, user menu (name, role, language selector English / हिन्दी / ಕನ್ನಡ — UI only for now, "Switch role" dev item, sign out → /switch).

PLACEHOLDERS: for every route listed above, create a page rendering PageHeader with the item name and an EmptyState "Coming in the next step", so navigation works end-to-end now.

DONE WHEN: each role sees its own sidebar in its accent colour; the parent's child switcher changes selectedChildId; collapse works; the accountant sees the reduced menu; layout holds at 1280px and 1440px.
```

---

# Phase 2 — Parent portal

## Prompt 4 — Parent Home

```
Build the Parent Home page at /parent for the selected child. Two-column layout: left column 40%, right column 60%.

LEFT COLUMN:
- Child card (tinted rose background, 12px radius): large avatar, full name, class-section, roll number, house, class teacher with a "Message" link. Below it, three StatTileLight side by side, each clickable and coloured by module: Attendance "94%" (att) → /parent/attendance; Fees due "₹20,000" (fin) → /parent/fees; Bus "7:42 AM" (ops) → opens a SidePanel with route name, stop, driver name and a mock "Bus arriving" status.
- One primary button in finance green, full width: "Pay ₹20,000 by 15 Sep" → /parent/fees. If nothing is due, show a disabled success state "All fees paid".
- "This week": a 7-day strip with dots on days that have events (PTM Sat 12, Unit test Tue 15, holiday); clicking → /parent/inbox?tab=calendar.

RIGHT COLUMN:
- "Today" feed: items for the selected child, each with a 36px module-coloured icon square, title, subtitle, time, and a chevron:
  - "Marked present, 8:55 AM" (att) — from today's attendance
  - "Maths: Exercise 4.2, due tomorrow" (aca) — latest homework → /parent/learning
  - "PTM on Saturday, book a slot" (com) — latest circular → /parent/inbox
  - "August report is ready" (stu) → /parent/learning?tab=reports
  If the child is absent today, the first item reads "Marked absent, 9:10 AM" with a bad status dot and a secondary action "Apply leave" (opens the leave SidePanel from Prompt 5).
- "Latest marks" mini table (subject, marks/max, grade) from the last published exam with a link "See all".
- EmptyState for the feed when nothing happened today ("Nothing new yet today. You'll see attendance, homework and circulars here.").

DONE WHEN: switching child in the sidebar changes every number and the feed; every card and feed item navigates; the pay button reflects the due amount.
Reuse the design system; do not change other screens.
```

## Prompt 5 — Parent Attendance

```
Build /parent/attendance for the selected child. Layout: calendar left (60%), summary right (40%).

SUMMARY (right): four StatTileLight — Working days, Present, Absent, Late — for the selected month; a large attendance % with a StatusPill (good ≥90%, warn 75–90%, bad <75%); a "Recent absences" list (date, status, reason or "No reason recorded"); a primary button "Apply leave" (rose).

MONTH CALENDAR (left): month name with previous/next arrows (default September 2026), 7-column grid with the day number and a coloured dot: present good-green, absent bad-red, late warn-amber, approved leave blue #2563EB, half-day half-filled, holiday grey, weekends muted, future days empty. Hover shows a tooltip with the status and time; click opens a small popover with the reason if a leave was recorded. A legend under the grid.

APPLY LEAVE: SidePanel with from/to date pickers, reason select (Sick, Family function, Travel, Other) and an optional note; "Submit request" → toast "Leave requested"; a new row appears at the top of a "Leave requests" list on this page with a neutral pill "Waiting for class teacher". Store it in the zustand store so the teacher's Requests tab can approve it later.

STATES: empty month → EmptyState "No attendance recorded for this month".

DONE WHEN: the calendar matches Rahul's mock attendance (about 94%), switching child updates it, and a submitted leave request appears immediately.
Reuse the design system; do not change other screens.
```

## Prompt 6 — Parent Learning: homework, timetable, marks, reports

```
Build /parent/learning with Tabs: Homework | Timetable | Marks | Reports. Support ?tab= in the URL.

HOMEWORK: MasterDetail. Left list grouped by day (Today, Yesterday, earlier dates): subject ModuleChip in academics violet, title, teacher, due date, attachment icon, and a "Done" checkbox the parent can tick (local state, strike-through when done). Filters above the list: All / Due tomorrow / Has attachment. Right detail: full description, attachment card (opens a mock preview), "Posted by Priya Sharma, Thu 10 Sep 3:10 PM".

TIMETABLE: the full week as a grid (Mon–Sat columns × 8 period rows) with subject, teacher, room in each cell, lunch break as a shaded row, today's column highlighted and the current period marked "Now". A "Print" button → /print/timetable/:sectionId (placeholder route for now).

MARKS: exam selector (Unit Test 1 published; Mid-term shows "Results not published yet"). DataTable: subject, marks/max, grade pill, class average, a small bar comparing the child to the class average. Footer row: total, percentage, rank if available. To the right, a recharts line of the child's percentage across exams.

REPORTS: MasterDetail. Left: monthly report cards (August 2026, July 2026). Right: the selected report: header with child + month, sections Attendance 94%, Academics "Good", Behaviour "Very good", Sports "Cricket", Interest "Drawing", Teacher observation ("Rahul has shown consistent improvement this month."), signed "Priya Sharma, Class teacher". Button "Download PDF" → toast "Report downloaded".

DONE WHEN: all four tabs render for both children with data from the store; homework "Done" persists within the session; the weekly timetable matches the mock.
Reuse the design system; do not change other screens.
```

## Prompt 7 — Parent Fees and the pay flow

```
Build /parent/fees for the selected child. Layout: left column 55% (summary + instalments), right column 45% (fee structure + history).

SUMMARY CARD: Annual fee ₹60,000, Paid ₹40,000, Due ₹20,000 with a progress bar (finance green) and a line "Next due: ₹20,000 on 15 Sep" with a warn pill if within 7 days, bad pill if overdue.

INSTALMENTS: three rows — Term 1 ₹20,000 paid 10 Jun (receipt no.), Term 2 ₹20,000 paid 10 Jul, Term 3 ₹20,000 due 15 Sep with a "Pay now" button. Paid rows show "Download receipt" → toast "Receipt downloaded" and "View" → /print/receipt/:id (placeholder).

FEE STRUCTURE (collapsible card): Tuition ₹40,000, Transport ₹10,000, Activities ₹5,000, Exam ₹5,000, total ₹60,000; show a concession row in green if the account has one (e.g. "Sibling discount −₹3,000" for Ananya).

PAYMENT HISTORY: DataTable with date, receipt number, mode (UPI/Card/Cash), amount, status pill, and a receipt action.

PAY FLOW in a Dialog with a step indicator: step 1 amount (editable, default ₹20,000, allow partial with the note "Partial payment allowed"), payment method radio (UPI, Card, Net banking) → "Pay ₹20,000" → step 2 processing spinner 1.5s → step 3 success (big green check, "Paid ₹20,000", receipt number like AY26-0187, date/time, "Download receipt", "Done"). On Done: update the store (paid 60,000, due 0), mark the instalment paid, add a payment row, and the Home page button changes to "All fees paid".

DONE WHEN: the full pay flow works and persists across pages during the session; partial payment updates the due amount correctly; Indian number formatting everywhere.
Reuse the design system; do not change other screens.
```

## Prompt 8 — Parent Inbox: circulars, messages, calendar, gallery, queries

```
Build /parent/inbox with Tabs: Circulars | Messages | Calendar | Gallery | My queries. Support ?tab=.

CIRCULARS: MasterDetail. Left list newest first with an unread dot, title, first line, date, attachment icon. Right: full text, attachment card ("PTM-schedule.pdf" → mock preview), "Sent to: Class 10 · Thu 10 Sep". Opening marks it read (store) and reduces the sidebar and bell badges.

MESSAGES: MasterDetail with one thread per child with the class teacher (Priya Sharma for Rahul). Chat bubbles with dates; a note at the top of the thread "You can message between 9 AM and 5 PM on school days"; composer with send → the message appears.

CALENDAR: month view (grid) with type-coloured events (holiday grey, exam academics violet, PTM communication rose, event operations green, fee due finance green) and an agenda list on the right. PTM events have "Book a slot" → SidePanel listing 15-minute slots on Sat 12 Sep, pick one → "Confirmed: 10:30 AM with Priya Sharma", and the event shows the booked slot.

GALLERY: grid of event albums (Independence Day 2026, Science Fair, Sports Day) with cover placeholders and photo counts; click → photo grid with a lightbox.

MY QUERIES: "Raise a query" button → SidePanel form (category: Fees / Transport / Academics / Other, message) → creates a ticket; DataTable of tickets with id, category, status pill (Open / In progress / Resolved), last update; click → thread view with the school's replies.

DONE WHEN: unread counts update; a sent message and a raised query persist in the session; a PTM slot can be booked once (booked slots become disabled).
Reuse the design system; do not change other screens.
```

---

# Phase 3 — Teacher portal

## Prompt 9 — Teacher Today

```
Build the Teacher "Today" page at /staff for role teacher (Priya Sharma). This is the most important teacher screen: her day, generated from the timetable. Three-column layout: left 25%, centre 50%, right 25%.

LEFT: greeting "Good morning, Priya" (time-aware) and "Thursday, 10 September"; a check-in card with a "Check in" button (teal) → "Checked in 8:21 AM · Inside school" with a map-pin icon; a second click offers "Check out" (store the status). Quick stats below: My classes 3, Students 120, Syllabus 61% with a "14% behind" bad pill, Pending marks 1 exam.

CENTRE: a vertical timeline of today's periods from getTodayPeriods(teacherId, today): time range, class-section, subject, room. The current period has a "Now" pill and a teal left border; past periods are muted; free periods render as a quiet "Free period" row. Each period card has three actions as buttons with icon + label:
- "Mark attendance" → /staff/attendance/mark/:sectionId?period=n; if already submitted today, show a done pill "Attendance marked · 38/40" that still opens the record.
- "Update syllabus" → /staff/class?section=…&subject=…&tab=syllabus
- "Post homework" → /staff/class?section=…&subject=…&tab=homework&compose=1

RIGHT: "Reminders" (AlertRow list): "10-A attendance not marked" (bad) until submitted; "Syllabus not updated for 6 days · 9-B Maths" (warn); "2 parent messages waiting" (neutral) → /staff/students; "Leave request approved: 18 Sep" (good). Below it, "This week" — a mini list of upcoming events (PTM Sat, Unit test Tue).

DONE WHEN: the periods match Priya's Thursday timetable from the mock; the Now pill lands on the correct period for the current time; every action button routes with the class preselected.
Reuse the design system; do not change other screens.
```

## Prompt 10 — Mark attendance and attendance history

```
Build attendance marking at /staff/attendance/mark/:sectionId and history at /staff/attendance.

MARK PAGE:
- PageHeader "10-A · Maths · Period 2" with the date; a live count strip on the right: Present 40 · Absent 0 · Late 0 (updates as you change rows).
- Toolbar: search by name or roll, "Mark all present", and a legend.
- DataTable of students: roll, avatar + name, and a status segmented control per row with P / A / L / HD / LV (present, absent, late, half-day, approved leave). Everyone starts Present (soft green row tint); absent rows tint red, late amber. Students with an approved parent leave request for today start as LV with a note icon.
- Keyboard: arrow up/down moves the focused row; keys P, A, L, H, V set the status; Enter opens the next row. Show the shortcuts in a small hint under the toolbar.
- Sticky footer: "Submit attendance (40)" in teal. Click → Dialog listing absentees by name → "Submit" → toast "Attendance marked · Parents of 2 absent students notified" → navigate back to Today, where the period card now shows the done pill.
- If already submitted today: open read-only with an "Edit" button; editing asks for a reason in a Dialog ("Marked wrongly", "Student arrived late", "Other") and records a correction note "Corrected by Priya Sharma at 11:05 AM" shown under the header.

HISTORY /staff/attendance: Tabs My classes | My attendance. My classes: DataTable of days × sections with "38/40 · 2 absent", click → the read-only mark page. My attendance: this month's calendar of the teacher's own check-ins with present/late/leave dots and a summary "22 of 23 days · 97%".

DONE WHEN: the mark → submit → done-pill loop works; keyboard marking works without the mouse; corrections show the note; the parent Home for an absent student's parent shows "Marked absent" (test with Rahul: mark him absent, switch to Parent, see it).
Reuse the design system; do not change other screens.
```

## Prompt 11 — Class: syllabus and homework

```
Build /staff/class with a class-subject selector and Tabs: Syllabus | Homework. Support ?section=&subject=&tab=&compose=1.

SELECTOR: a select at the top-left listing the teacher's class-subjects ("10-A Maths", "9-B Maths"), default from the query string or the first.

SYLLABUS TAB, two columns (chapters left 65%, progress right 35%):
- Right: a progress ring showing Actual 61% with "Expected 75%" underneath and a StatusPill "14% behind" (bad if gap >10, warn if 5–10, good otherwise); a small line "Expected is based on your chapter target dates"; a recharts line of expected vs actual across the term.
- Left: DataTable of 20 chapters: index, title, target dates, status pill (Not started / In progress / Completed), progress bar, actual completion date. Chapters past their target date and not completed get a red "Overdue" label. Row click → SidePanel "Update progress": slider 0–100 in steps of 5, status auto-derived (0 = not started, 100 = completed), optional note, "Save" → toast "Progress saved" and the ring recomputes (actual = mean of chapter progress). A "Mark completed" quick action on each in-progress row.

HOMEWORK TAB: DataTable of posted homework for the selected class-subject: title, description preview, due date, attachment name, posted time, "Seen by 31 of 40 parents" (mock). Button "Post homework" (teal) in the PageHeader → SidePanel form: subject (prefilled), title, description, due date (default tomorrow), attach (button → shows a fake file chip "worksheet-4.2.jpg"), "Post" → toast "Homework posted" → new row at the top, and it must appear in the Parent Learning tab for that section (store). If compose=1 is in the URL, open the panel immediately.

DONE WHEN: updating "Quadratic Equations" to 100% changes the ring; posting homework for 10-A shows up for Rahul's parent; switching class-subject swaps all data.
Reuse the design system; do not change other screens.
```

## Prompt 12 — Marks entry

```
Build marks entry at /staff/class/marks.

TOP: exam selector (Mid-term · marks entry; Unit Test 1 · published, read-only), class-subject selector, and a summary strip: max marks, exam date, "32 of 40 entered" with a thin progress bar.

ENTRY TABLE (spreadsheet-like DataTable): roll, name, marks input with "/80" suffix, an "Absent" checkbox that clears and disables the input, and an auto-computed grade pill using a CBSE-style scale (A1 91–100, A2 81–90, B1 71–80, B2 61–70, C1 51–60, C2 41–50, D 33–40, E below 33) on the percentage. Validation: marks above max show a red border and block submit. Keyboard: Enter or Down moves to the next row's input, Up moves back, Tab moves to Absent; typing replaces the value. Paste support: pasting a column of numbers fills consecutive rows.

ACTIONS in the PageHeader: "Save draft" (secondary) and "Submit for moderation" (teal, enabled only when all 40 rows are entered or marked absent), and "Import from Excel" → Dialog with a fake upload dropzone → "Preview" shows 40 parsed rows with 2 highlighted errors ("Marks 85 exceed max 80", "Roll 17 not found") → "Import valid rows" fills the inputs.

SUBMIT: confirm Dialog with class average and highest/lowest → submit → the exam-subject becomes locked, inputs read-only, header pill "Submitted · awaiting HOD", toast "Marks submitted".

READ-ONLY for published exams with a "Published on 28 Aug" pill.

DONE WHEN: grades compute correctly; validation blocks invalid submits; keyboard-only entry of all 40 rows is possible; the locked state persists in the session; the parent Marks tab still shows only published exams.
Reuse the design system; do not change other screens.
```

## Prompt 13 — Students and Me (teacher)

```
Build /staff/students, /staff/students/:id and /staff/me.

STUDENTS: MasterDetail. Left: section select (10-A, 9-B), search by name or roll, list rows with avatar, name, roll, attendance % pill, and small icons for an unread parent message or an open leave request; sorted by roll. Right: the selected student's profile:
- Header: photo, name, class-section, roll, house; guardian cards with "Call" and "WhatsApp" links (tel: and wa.me).
- Tabs: Overview (attendance % this month with a mini calendar, latest exam marks per subject, homework completion "8 of 10 marked done"; fee status is hidden for teachers — show "Fee details are visible to the office" unless the role has the permission flag), Remarks (list with category chips Positive / Needs attention / Academic / Behaviour and date; "Add remark" → SidePanel with category, text, "Share with parent" toggle), Requests (parent leave requests for this student with Approve / Reject; approving updates the parent's attendance calendar via the store).

ME (/staff/me): profile card (Priya Sharma · Employee ID · Maths · Class teacher 10-A) and Tabs:
- Leave: balance tiles CL 8/12, SL 5/10, EL 12/15; "Apply leave" → SidePanel (type, from/to, reason, half-day toggle) → the request appears with a "Pending" pill in a DataTable of requests.
- Payslips: DataTable by month (Aug 2026, Jul 2026) with net ₹33,500; row click → SidePanel detail: Basic ₹30,000, Travel allowance ₹3,000, Other allowance ₹2,000, Gross ₹35,000, Deductions ₹1,500 (PF, PT itemised), Net ₹33,500; "Download payslip" → toast; "Print" → /print/payslip/:id (placeholder).
- Claims: "Submit reimbursement" → SidePanel (type Travel/Other, amount, date, receipt upload chip) → row with "Submitted" pill; past claims with status.
- Timetable: the teacher's own weekly grid (days × periods).

DONE WHEN: approving Rahul's parent leave from Requests marks that date as leave on the parent's calendar; a submitted teacher leave shows on the principal's approvals later (store); payslip totals add up.
Reuse the design system; do not change other screens.
```

---

# Phase 4 — Principal portal (same shell, indigo accent)

## Prompt 14 — Principal Today

```
Build the Principal "Today" page at /staff when role is principal (Meera Nair).

HEADER: "Good morning, Meera", the date, and a "Quick actions" dropdown (Send circular, Approve leave, Ask AI).

ROW 1 — four StatTile (solid module colours, big numbers) from the school constants, each clickable:
- Student attendance 94.5% · "1,250 students" (att) → /staff/people?tab=students
- Staff attendance 96% · "72 of 75 present" (hr) → /staff/people?tab=staff
- Collected today ₹2.4L · "₹6.2L outstanding" (fin) → /staff/money
- Syllabus 72% · "expected 76%" (aca) → /staff/academics

ROW 2 — two columns:
- Left (60%) "Needs your attention" AlertRow list:
  - bad: "3 classes more than 10% behind syllabus" → /staff/academics?filter=behind
  - warn: "18 students below 75% attendance" → /staff/people?tab=students&filter=below75
  - warn: "4 teachers haven't updated progress this week" → /staff/academics?filter=stale
  - warn: "127 students with pending fees · ₹6.2L" → /staff/money
  - neutral: "2 classes not marked by 10:30" → /staff/people?tab=staff (only if the mock has unmarked sections)
- Right (40%) "Waiting for you": cards for pending leave requests (staff name, type, dates, reason) and reimbursement claims, each with Approve / Reject that update the store and toast; collapses to "Nothing waiting" when empty.

ROW 3 — "Ask AI" entry: a wide input with the AI gradient border and placeholder "Ask anything about the school…"; pressing Enter navigates to /staff/ask?q=… with the text. Next to it, three suggested question chips.

DONE WHEN: every tile and alert navigates with the filter applied; approving the two pending leave requests clears the block; the teacher's leave from Prompt 13 appears here.
Reuse the design system; do not change other screens.
```

## Prompt 15 — Principal Academics, People, Money

```
Build the three principal drill-down pages.

/staff/academics — Tabs Syllabus | Exams.
- Syllabus: FilterBar with chips All / Behind schedule / Not updated 7+ days driven by ?filter=. DataTable: class-subject, teacher, expected %, actual %, gap as a StatusPill (bad >10, warn 5–10, good otherwise), last updated; default sort by gap descending. Row click → SidePanel (wide) with the chapter-level table (read-only version of the teacher's list) and a "Nudge teacher" button → toast "Reminder sent to Priya Sharma".
- Exams: cards per exam with status (Published / Marks entry 6 of 12 subjects / Draft); click a published exam → class-wise averages table, top 3 students per class, and a recharts bar chart of subject averages.

/staff/people — Tabs Students | Staff.
- Students: FilterBar chips All / Below 75% / Absent today / Fee pending; DataTable with name, class, attendance % pill, fee status; row click → the same student profile as the teacher's (read-only remarks) with fee status visible for the principal. When ?filter=below75, show the 18 lowest-attendance students from the mock.
- Staff: DataTable matching the blueprint: teacher, attendance %, status pill (good ≥95, warn 90–95, bad <90), leave balance, periods/week; plus a "Leave requests" section with Approve / Reject.

/staff/money — top row StatTileLight: Collected today ₹2,45,000, This month ₹18,40,000, Outstanding ₹6,20,000, Collection 89%. Then two columns: left "Outstanding by class" horizontal bar chart (recharts, finance green; Grade 8 highest at ₹1.4L per the constants) and "Expenses this month" with 3 categories; right "Top defaulters" DataTable (name, class, due, days overdue, guardian phone) with a button "Send reminders to all pending" → Dialog "127 parents · ≈ ₹19 on WhatsApp" → toast "Reminders queued".

DONE WHEN: filters from the Today alerts land on the right pre-filtered lists; charts render with mock data; approve/reject persists.
Reuse the design system; do not change other screens.
```

## Prompt 16 — Ask AI (mocked Copilot)

```
Build /staff/ask, the AI School Copilot page, fully mocked.

LAYOUT: a centered chat column (max-width 880px). Header with the AI gradient title "Ask AI" and a one-line note "Answers use only your school's records". Message list; composer at the bottom with a mic icon (UI only) and a language toggle (EN / हि / ಕ, UI only). Read ?q= to prefill and auto-send. A right rail (280px) lists "Recent questions" and the suggested questions.

SUGGESTED QUESTIONS (chips when the chat is empty):
- "How much has Grade 10 completed?"
- "Which class has the highest pending fees?"
- "Which teachers were absent more than three times this month?"
- "Show me students below 75% attendance"
- "Which students improved in the last three months?"

MOCK ANSWERS: implement a simple matcher in src/mock/copilot.ts mapping each suggested question (and close variants by keyword) to an answer object { text, table?, sourcesLine, link? }. Answers must come from the mock data/constants, for example:
- Grade 10 → "Grade 10 is 72% complete. Expected progress is 76%, so the class is 4% behind. Social Science has the largest gap at 12%." plus a table of subjects and gaps.
- pending fees → "Total outstanding is ₹6.2 lakh across 127 students. Grade 8 has the highest outstanding amount at ₹1.4 lakh." plus a bar list.
- teacher absences → "6 teachers had more than three absence days this month." plus a table with names from the mock.
- below 75% → a table of students (name, class, %) with a link "Open list" → /staff/people?tab=students&filter=below75.
- improved → a summary paragraph built from mock remarks; if a student has no remarks, say so explicitly.
- anything else → "I can only answer from records in School OS. Try one of these:" plus the chips.

Every answer ends with a sources line in small grey text, e.g. "Based on 127 fee accounts, as of 8:05 AM today". Show a typing indicator for 800ms before each answer. Render tables with DataTable.

DONE WHEN: all five suggested questions produce correct, formatted answers with sources; unknown questions get the fallback; ?q= from the Today page works.
Reuse the design system; do not change other screens.
```

---

# Phase 5 — Admin console, V1 screens

## Prompt 17 — Admin Dashboard

```
Build /admin (Dashboard).

ROW 1 — six StatTileLight: Students 1,250 · Attendance today 94.5% · Staff present 72/75 · Collected today ₹2,45,000 · Outstanding ₹6,20,000 · Syllabus 72% (expected 76%). Each links to its module page.

ROW 2 — two columns:
- Left (2/3) "Attendance by class" DataTable: section, marked by (teacher), present/total, %, status pill; unmarked sections first in a red-tinted row with a "Mark now" link → /admin/attendance?section=…
- Right (1/3) "Needs attention" AlertRow list (the same five alerts as the principal) linking to admin pages.

ROW 3 — two columns:
- "Fee collection, last 30 days" recharts line (finance green) with a total and a comparison to the previous 30 days.
- "Syllabus behind schedule" DataTable: class-subject, teacher, expected, actual, gap pill → /admin/academics.

ROW 4 — "Recent circulars" (title, audience, delivered/read counts) and "Admissions this week" mini funnel (New 12 → Contacted 9 → Visit 5 → Applied 3 → Admitted 1), shown only if the Admissions module is active.

PageHeader "Quick actions" dropdown: Add student, Add staff, Send circular, Collect fee. Show a banner "Setup 5 of 7 complete · Continue" until the setup wizard (Prompt 29) is finished.

DONE WHEN: all links land on the right admin routes; the chart renders; unmarked classes show first.
Reuse the design system; do not change other screens.
```

## Prompt 18 — Students (console): list, profile, add, import

```
Build /admin/students, /admin/students/:id, and the add/import flows.

LIST: PageHeader "Students" with actions "Add student", "Import from Excel", "Export". FilterBar: class, section, fee status, "attendance below 75%" toggle, transport route, search. DataTable columns: photo + name, admission no, class-section, roll, primary guardian + phone, attendance %, fee status pill, last remark date. Row click → profile. Selection enables a bulk bar: "Send message (n)", "Generate certificates", "Export selected".

PROFILE: header band with photo, name, class-section, roll, admission no, house, APAAR ID, and actions "Message parent", "Generate certificate", "Edit". Tabs:
- Overview: stat tiles (attendance %, latest exam %, fees due, remarks count), this month's attendance mini calendar, latest homework completion.
- Guardians & siblings: guardian cards (relation, phone, WhatsApp yes/no, language, "App installed" pill) with "Edit" in a SidePanel; sibling links.
- Attendance: month grid + DataTable, with "Add correction" (SidePanel: date, new status, reason → audit note).
- Academics: exam-wise marks DataTable with grades.
- Fees: account summary + instalments + ledger DataTable (date, particulars, debit, credit, balance) + "Collect fee" → /admin/fees?student=…
- Health: blood group, allergies, height/weight by term (inline editable), emergency contact.
- Documents: list (Birth certificate, TC from previous school, Aadhaar (masked), Photo) with "Uploaded on" and a dropzone.
- Remarks & incidents: combined timeline with category pills; "Add" → SidePanel.
- Certificates: buttons Bonafide / Study / Conduct / Transfer certificate → Dialog with a preview of the certificate text using school name and student data, a serial number, "Print" → /print/certificate/:id (placeholder) and "Download PDF" → toast.

ADD STUDENT: SidePanel (wide) with a 4-step stepper (Student details → Guardians → Class & transport → Fees & concessions) and validation; on finish the student appears at the top of the list with a "New" pill.

IMPORT: Dialog with 3 steps: upload dropzone (fake) → column mapping (our fields vs "your columns" selects) → preview table with row-level errors highlighted (2 sample errors) and "158 valid, 2 need fixing" → "Import 158" → toast and list refresh.

DONE WHEN: filters and sort work on 160 rows; all profile tabs render for Rahul; add and import flows complete and persist in the session.
Reuse the design system; do not change other screens.
```

## Prompt 19 — Staff (console)

```
Build /admin/staff and /admin/staff/:id.

LIST: FilterBar (department, type teaching/non-teaching, status), search. DataTable: photo + name, employee ID, department, subjects & sections (chips), attendance %, leave balance (CL/SL/EL compact), status. Actions: "Add staff", "Export".

PROFILE tabs:
- Overview: tiles (attendance %, periods/week, pending leave, last appraisal), joining date, employment type, reporting to.
- Documents: PAN, Aadhaar (masked), certificates, bank details (masked) with upload.
- Attendance: month grid of check-ins with late marks; "Source: Biometric device 2"; manual entry via SidePanel with reason.
- Leave: balances, request history with approve/reject on pending ones.
- Timetable & workload: weekly grid; "24 periods/week" with a small bar against the school norm of 28.
- Payroll: salary structure card exactly as in the blueprint (Basic ₹30,000, Travel ₹3,000, Other ₹2,000, Gross ₹35,000, Deductions ₹1,500 itemised PF/PT, Net ₹33,500); payslip DataTable by month with view/print; "Edit structure" SidePanel with an effective date.
- Appraisal: observations DataTable (date, by whom, notes), syllabus pacing summary, parent feedback placeholder; "Add observation".

ADD STAFF: SidePanel (wide) with a 3-step stepper (Personal → Role & subjects → Salary structure from a template dropdown).

DONE WHEN: Priya Sharma's profile shows her real sections and timetable from the mock; payroll totals match; add staff persists.
Reuse the design system; do not change other screens.
```

## Prompt 20 — Attendance register (console)

```
Build /admin/attendance with Tabs: Today | Monthly register | Corrections | Staff.

TODAY: summary strip (school attendance %, sections marked x of y, absentees today with "Notify parents again"), then a grid of section cards (10-A, 9-B, 8-A, 6-B, plus compact cards for the rest of the school): present/total, %, marked by + time, or a red "Not marked" state with "Mark now" that opens the same marking table used by teachers (reuse the component from /staff/attendance/mark) in a wide SidePanel. Support ?section= to open one directly.

MONTHLY REGISTER: section + month selectors; a dense DataTable students × days with codes P / A / L / H / HD / LV, weekend columns shaded, a totals column (present, absent, %) and a footer row of daily totals; sticky first column and header. Actions "Export PDF" (→ /print/register/:sectionId/:month placeholder) and "Export Excel" (toast).

CORRECTIONS: audit DataTable: date, student, from → to, reason, corrected by, at; FilterBar by section and date range.

STAFF: today's staff attendance DataTable with check-in time, source (Biometric / App / Manual), late pills; "Sync from device" → spinner → toast "Synced 71 records from Device 2"; manual entry SidePanel.

DONE WHEN: marking a section from the console marks it everywhere (teacher Today, parent Home); the register matches the mock; exports open print routes or toast.
Reuse the design system; do not change other screens.
```

## Prompt 21 — Timetable builder and substitutions

```
Build /admin/timetable with Tabs: Class timetable | Teacher timetable | Substitutions | Settings.

SETTINGS: periods per day (8), period timings (editable list, default 8:30–3:30 with lunch after period 4), working days Mon–Sat, and subject–teacher mapping per section (DataTable: section × subject → teacher select, listing only teachers whose subjectIds include that subject).

CLASS TIMETABLE: section selector; a grid days × periods. Each cell shows subject + teacher + room or is empty. Click a cell → popover to choose subject (from the section's subjects) and teacher (auto-filled from mapping, changeable); if that teacher already teaches another section in the same day/period, show a red "Clash: teaching 9-B" warning and block save unless "Swap" is chosen. Right rail "Workload": teachers with periods/week and a bar; over 28 shows warn. Actions: "Auto-fill gaps" (fills empty cells round-robin from the mapping, respecting clashes), "Print" (→ /print/timetable/:sectionId placeholder), "Copy to section".

TEACHER TIMETABLE: teacher selector; their weekly grid; free periods highlighted.

SUBSTITUTIONS: date selector (default today). Three columns: teachers on leave today (from approved leave requests) with their affected periods; for a selected period, free teachers in that period sorted by same-subject first, then lowest workload, with "Assign"; today's substitution summary with "Notify teachers" → toast. Assigning writes "Sub: Anitha Rao" into the class grid for that day and adds the period to the substitute's Today page (store).

DONE WHEN: clash detection works; auto-fill fills without clashes; assigning a substitute updates the class grid and persists.
Reuse the design system; do not change other screens.
```

## Prompt 22 — Academics and Exams (console)

```
Build /admin/academics (syllabus plans) and /admin/exams.

ACADEMICS:
- DataTable of syllabus plans: class-subject, teacher, chapters, expected %, actual %, gap pill, last update; FilterBar by class and "behind only". Row click → plan detail page: chapter DataTable with inline-editable target dates, actual completion, progress; "Recalculate expected"; "Nudge teacher".
- "Create plan" as a SidePanel (wide) stepper: class + subject + teacher → term dates (Term 1 Jun–Sep, Term 2 Oct–Dec, Term 3 Jan–Mar) → add chapters (bulk paste, one per line) → "Spread target dates evenly across the term" toggle → preview → create.

EXAMS:
- Exam DataTable with status pills. "Create exam" SidePanel: name, term, classes (multi-select), subjects with max marks and dates, "Send exam timetable to parents" checkbox.
- Exam detail page: a status matrix subject × section with cells Not started / Draft / Submitted / Moderated / Published, colour-coded; click a Submitted cell → moderation SidePanel (marks table with editable values, "Approve"); "Publish results" enabled when all cells are Moderated → confirm Dialog → status Published → toast "Report cards generated for 160 students".
- Report card template preview: a Dialog showing an A4 CBSE-style report card for Rahul (school header, student details, subject rows with marks/grade, co-scholastic grades, attendance, class teacher remark, signatures); "Print run" → /print/report-card/:studentId/:examId (placeholder).
- Analysis tab per published exam: subject averages bar chart, distribution histogram, top 10 DataTable, "students who dropped vs last exam".

DONE WHEN: creating a plan produces a working chapter table; the moderation → publish flow makes the exam appear in the parent Marks tab; the report card preview renders with real mock data.
Reuse the design system; do not change other screens.
```

## Prompt 23 — Communication: composer, sent, templates, calendar, PTM, queries

```
Build /admin/communication with Tabs: Compose | Sent | Templates | Calendar | PTM | Queries.

COMPOSE (two columns: form left 60%, preview right 40%): title, body textarea with variable chips {student_name}, {class}, {due_amount}, {due_date}, attachments dropzone, audience builder with chips (All parents, All staff, Class…, Section…, Route…, Custom list) and a live recipient count ("Class 10 · 118 parents"), channel toggles: Push (always on), WhatsApp (on), SMS fallback for parents without WhatsApp (on) with a live cost line "≈ ₹18 for 118 WhatsApp messages + ₹4 for 23 SMS" (₹0.15 and ₹0.17 per message). Right preview: EN / हि / ಕ tabs showing the rendered message with a "Translation preview" note. Footer: "Schedule" (date-time) or "Send now" → confirm Dialog → the item appears in Sent with delivered/read counters that animate up over 3 seconds.

SENT: DataTable: title, audience, channels (icons), sent at, delivered/total, read/total, status. Row → SidePanel with per-recipient status list (Delivered / Read / Failed) and "Resend to failed".

TEMPLATES: cards for Attendance absent, Fee reminder, Fee receipt, Monthly report, PTM invite, Emergency; each with EN/HI/KN bodies and variables; edit in a SidePanel.

CALENDAR: month view with events; "Add event" SidePanel (title, type, date range, audience, "Notify parents" toggle); "Import Karnataka holidays 2026-27" (mock list).

PTM: create PTM (date, slot length 15 min, teachers, classes) → generates slots; a grid teachers × slots showing booked (parent name) / free; "Send invites".

QUERIES: ticket DataTable from parent-raised queries: id, student, category, status, assignee, age; SLA pill turns warn after 24h, bad after 48h; row → thread view with a reply box, status change, assign to staff.

DONE WHEN: a circular sent to Class 10 appears in Rahul's parent Inbox as unread; the cost line updates with the audience; the PTM slot booked by the parent in Prompt 8 shows as booked here.
Reuse the design system; do not change other screens.
```

---

# Phase 6 — Admin console, V1.5–V2 screens (demo value)

## Prompt 24 — Fees: counter, structure, concessions, defaulters, reports, day-end

```
Build /admin/fees with Tabs: Counter | Structure | Concessions | Defaulters | Reports | Day-end. The Accountant role lands here.

COUNTER (default), two columns: left = student search (name/admission no) with autocomplete and, once selected, the account panel (annual, paid, due, next instalment, concessions); right = "Collect" form: amount (default the due instalment, editable), mode (Cash / Cheque / DD / UPI at counter / Card), reference number for non-cash, remarks → "Collect ₹20,000" → receipt Dialog: receipt no. (series AY26-xxxx), school header, student, particulars, amount, amount in words, mode, cashier; "Print" (→ /print/receipt/:id placeholder) and "Send on WhatsApp" (toast). The account, ledger and parent portal update through the store. Support ?student= to preselect.

STRUCTURE: class selector; heads DataTable (name, amount, frequency) with inline edit; instalment plan (3 terms with due dates); "Copy from previous year"; per-route transport fee DataTable; one-time heads (Admission ₹10,000, Caution deposit ₹5,000).

CONCESSIONS: rules DataTable (Sibling 10% on tuition, Staff ward 50%, RTE 100%, Merit ₹5,000, Management discretionary); an approval queue (student, concession, requested by, approve/reject); a concession register.

DEFAULTERS: FilterBar (class, days overdue, amount above), DataTable (student, class, guardian phone, due, days overdue, last reminder), bulk "Send reminders" with the cost-estimate Dialog, "Export".

REPORTS: collection by day/month (line chart), by head, by mode (pie is fine here), by class; outstanding by class; cheque status DataTable; "Export to Tally (XML)" → toast.

DAY-END: today's collections by mode with counts, expected cash in hand, "Close day" → locks today's counter entries and shows a deposit slip summary; a log of previous closings.

DONE WHEN: collecting Rahul's Term 3 at the counter marks it paid in the parent portal; receipt numbers increment; day-end totals match the day's collections.
Reuse the design system; do not change other screens.
```

## Prompt 25 — Admissions pipeline (the CRM)

```
Build /admin/admissions with Tabs: Pipeline | Enquiries | Seats | Analytics.

PIPELINE (default): a Kanban board with columns New → Contacted → Visit scheduled → Applied → Test/Interaction → Offered → Admitted, and a collapsed "Lost" column at the end; horizontal scroll if needed. Cards: child name, class applying for, source icon, counsellor avatar, next follow-up date (red if overdue), documents "3/5" chip. Drag and drop between columns updates the stage in the store; dropping on Admitted opens the Admit dialog. Column headers show counts and the season total.

CARD → DETAIL SIDEPANEL (wide): guardian name and phone with "Call" and "WhatsApp" links, source, counsellor (changeable), stage stepper, notes timeline (add note), "Schedule follow-up" (date-time → shows on the card), WhatsApp template buttons ("Send visit reminder", "Documents pending") → toast, documents checklist with received toggles, application status, test/interaction slot with a result field, "Mark lost" with a reason select.

ADMIT DIALOG: section select (shows seats left), fee structure (auto by class), concessions, transport route/stop, "Create parent login" checkbox → "Admit" → creates a Student in the store, shows "Student created · Admission no. 2026-0412" with a link to /admin/students/:id and moves the card to Admitted.

ENQUIRIES: DataTable view of the same data with FilterBar (source, counsellor, class, overdue follow-ups) and "New enquiry" SidePanel (child, class, guardian, phone, source, notes).

SEATS: seat matrix DataTable: class, sections, seats, admitted, offered, waitlist, available; RTE seats in a separate column.

ANALYTICS: funnel chart (New → Admitted with conversion %), enquiries by source (bar), by counsellor (DataTable with conversion), lost reasons (bar), weekly trend line.

DONE WHEN: drag-drop persists; admitting an enquiry creates a real student visible in /admin/students; overdue follow-ups are highlighted; column counts are correct.
Reuse the design system; do not change other screens.
```

## Prompt 26 — HR and payroll (console)

```
Build /admin/hr with Tabs: Leave | Payroll run | Salary structures | Claims | Statutory | Holidays.

LEAVE: pending requests queue (approve/reject with a note), leave policy DataTable (type, annual quota, accrual, carry-forward, encashment), balances DataTable for all staff, and a month calendar showing who is on leave when.

PAYROLL RUN: month selector (August 2026 processed, September 2026 to run). DataTable: staff, days paid, LOP days (from attendance and unapproved leave), basic, allowances, reimbursements, gross, PF, ESI, PT, TDS, other deductions, net; exceptions flagged with a warn pill ("Attendance not locked", "Bank details missing"). Actions: "Preview" → totals card (gross, deductions, net, headcount) → "Approve and lock" → status Processed; "Generate payslips" (progress bar → toast "75 payslips ready"); "Bank transfer sheet (Excel)" and "Export to Tally" → toasts. Processed months are read-only.

SALARY STRUCTURES: template cards (PGT, TGT, PRT, Office, Support) with components; assign to staff; component editor supporting fixed, variable (per day) and claim-based types; effective-dated changes.

CLAIMS: reimbursement queue DataTable (staff, type, amount, receipt thumbnail, date) → approve / reject / "Pay in September payroll" or "Pay separately".

STATUTORY: cards with this month's totals for EPF, ESI, Professional Tax, TDS, each with "Download challan data" → toast; Form 16 DataTable (financial year, staff, status).

HOLIDAYS: 2026-27 holiday list (editable); a note that it affects LOP and attendance calculations.

DONE WHEN: running September payroll produces a locked run with correct row totals (basic + allowances − deductions = net), and Priya Sharma's payslip matches the ₹33,500 net shown in the Staff portal.
Reuse the design system; do not change other screens.
```

## Prompt 27 — Transport, library and gate (console)

```
Build /admin/transport, /admin/library and /admin/gate as lighter-weight demo pages.

TRANSPORT (Tabs Routes | Vehicles | Live | Alerts):
- Routes: DataTable of routes (Route 1 Koramangala … Route 6 Whitefield) with stop counts and students per route; route detail (MasterDetail) with an ordered stop list (name, pickup time, fee) and the student list per stop; "Assign student" SidePanel.
- Vehicles: DataTable (number, capacity, driver, attendant, insurance expiry, fitness expiry, permit) with expiring documents flagged warn/bad.
- Live: a map placeholder (static map image or a grey canvas with route dots) and a bus list with statuses like "On route · next stop Jayanagar 7:42" that tick every 5 seconds (mock).
- Alerts: settings for "Bus arriving" (minutes before), "Boarded / dropped" notifications, and a log DataTable.

LIBRARY (Tabs Catalogue | Issue & return | Overdue): catalogue DataTable (title, author, ISBN, copies, available); issue form (enter student ID → student card → pick book → due date default 14 days); return with fine calculation (₹2/day); overdue DataTable with "Send reminders".

GATE (Tabs Pickup persons | Early exit | Visitors): authorised pickup persons per student (photo, name, relation) with add/remove; early-exit passes (request → class teacher approval → pass with time); visitor log DataTable (name, purpose, in/out times, "Check out" action).

DONE WHEN: assigning a student to a route updates the transport fee in their fee structure preview; overdue fine math is right; document expiry flags follow the dates.
Reuse the design system; do not change other screens.
```

## Prompt 28 — Reports and compliance (console)

```
Build /admin/reports.

LIBRARY: a grid of report cards grouped by module, each card in its module colour with a one-line description and "Open": Attendance register, Below-threshold students, Fee collection, Outstanding by class, Concession register, Defaulters, Payroll register, Syllabus pacing, Exam analysis, Admissions funnel, Transport roster, Library overdue.

REPORT VIEWER (/admin/reports/:id): FilterBar (date range, class/section, teacher, etc. per report), a results DataTable with a totals row, a recharts chart where useful, and actions "Export Excel", "Export PDF", "Schedule email" (SidePanel: weekly/monthly, recipients).

COMPLIANCE tab: cards for UDISE+ export, Board registration list (CBSE LOC format), RTE quota & reimbursement claim, Statutory payroll filings, State fee-regulation return, Inspection pack (bundle of registers as PDF). Each opens a Dialog showing which fields are complete vs missing ("APAAR ID missing for 14 students · Fix" linking to the filtered student list) and a "Generate" button → progress → toast "File ready".

DONE WHEN: every report card opens a viewer with real mock data; the compliance dialog shows the missing-field checks with working links.
Reuse the design system; do not change other screens.
```

## Prompt 29 — Settings, modules, roles, integrations, and the setup wizard

```
Build /admin/settings and /admin/setup.

SETTINGS (left sub-navigation inside the page):
- School profile: name, logo upload, board (CBSE/ICSE/State), address, contact, academic year, financial year (Apr–Mar), languages offered.
- Modules: a grid of module cards in their colours with a toggle; turning a module off hides its sidebar items and pages across the app immediately (activeModules in context). Show "Active: 8 of 10 modules".
- Roles & permissions: matrix roles (Principal, Admin/HM, Accountant, Teacher, Counsellor, Parent) × modules with View / Edit / Approve checkboxes, plus field-level flags ("Teachers can see fee status", "HM can see salaries").
- Users: staff with login roles, invite, reset password (mock).
- Integrations: cards for WhatsApp Business API, SMS (with a DLT template ID list), Payment gateway, Biometric devices (list with last sync), GPS vendor, Tally, Google Workspace; each with a status pill (Connected / Not connected), a "Configure" SidePanel with fake fields, and "Test" → spinner → toast.
- Message templates and languages (link to Communication → Templates).
- Audit log: DataTable (time, user, action, entity, before → after), FilterBar, export.
- Data: export all (Excel bundle), scheduled backups status, DPDP consent records count, data retention settings.

SETUP WIZARD (/admin/setup): a 7-step stepper page: 1 School profile → 2 Academic year & terms → 3 Classes, sections, subjects (quick add from CBSE presets) → 4 Import staff → 5 Import students → 6 Fee structure (skippable if Fees is off) → 7 Messages & languages → Go-live checklist (green checks with "Fix" links for anything missing) → "Go live" → success page with three buttons: Invite parents, Open dashboard, Print class lists. Progress persists in the store and drives the dashboard banner.

DONE WHEN: toggling Fees off removes the Fees item from the parent sidebar and the admin sidebar; the wizard completes end-to-end; the audit log records the toggles you just made.
Reuse the design system; do not change other screens.
```

---

# Phase 7 — Polish

## Prompt 30 — States, consistency, accessibility pass (desktop)

```
Do a polish pass across every route. Do not redesign anything; fix consistency.

1. EMPTY STATES: every list/table uses EmptyState with an action verb ("Post homework", "Add student", "Send a circular"). Search with no results: "No students match 'xyz'. Clear filters".
2. LOADING: skeleton loaders (cards/table rows) for 400ms on first render of each page, so demos feel real.
3. ERRORS: a generic error boundary page ("Something went wrong. Try again" with a retry button); form validation messages inline under the field, never as alerts.
4. TOASTS: every write action shows a toast with the same verb as the button ("Attendance marked", "Homework posted", "Fee collected ₹20,000", "Leave approved").
5. LAYOUT: check every page at 1280px and 1440px: no horizontal page scroll (tables scroll inside their card), sidebar collapse works, SidePanels and Dialogs fit and scroll internally, sticky headers and footers don't overlap content.
6. ACCESSIBILITY: visible focus rings, buttons have labels, icons have aria-labels, colour is never the only signal (pills have text), prefers-reduced-motion disables animations, DataTables are keyboard navigable.
7. NUMBERS AND DATES: grep for any hard-coded currency or date strings inside pages and replace them with the format helpers and mock data.

Report back a checklist of routes reviewed and what changed.
```

## Prompt 31 — Language switcher (English, Hindi, Kannada)

```
Add real i18n for the Parent portal and the Staff portal (the Admin console stays English for now).

- Add react-i18next (or a simple JSON dictionary hook if the builder prefers) with locales en, hi, kn in src/locales. Translate every string in /parent and /staff pages: sidebar labels, headers, buttons, status pills, empty states, toasts. Use the Noto Sans fallback so Devanagari and Kannada render at the same size and weight.
- The language selector in the user menu switches the locale instantly and persists in the store per user; the parent's guardian record language sets the default.
- Dates and numbers stay in Indian format in all languages (₹ symbol, lakh grouping); month and day names translate.
- Mock content (circulars, homework) stays as authored, but add a "Translate" link on circulars that swaps to the hi/kn body from the template mock.
- Add a locale QA page at /i18n listing any keys missing a translation.

DONE WHEN: switching to Kannada translates the whole parent portal without layout breakage; /i18n reports zero missing keys.
```

## Prompt 32 — Print and PDF views

```
Build print-optimised routes that the "Print" buttons already link to. Each is a plain page without the app shell, A4 by default (A5 for receipts), with @media print styles, a school header (logo, name, address, board affiliation), and a footer with a generated timestamp.

- /print/receipt/:id — fee receipt: receipt no., date, student, class, guardian, particulars table, amount, amount in words, mode and reference, cashier signature line. Two copies on one A4 (school copy / parent copy) with a dashed cut line.
- /print/payslip/:id — payslip: employee details, month, earnings and deductions tables, net in words, employer signature.
- /print/report-card/:studentId/:examId — the CBSE-style report card from Prompt 22, one page.
- /print/certificate/:id — bonafide / study / conduct / transfer certificate text with serial number and signature blocks; the TC includes the standard fields (date of admission, class studied, date of leaving, reason, conduct).
- /print/register/:sectionId/:month — the monthly attendance register, landscape, students × days.
- /print/timetable/:sectionId — class timetable, landscape.

Add a "Print" button on each page (window.print) and make sure the browser's print preview shows one clean page per document with no app chrome.

DONE WHEN: every existing "Print" button opens the right route with real mock data, and print preview is clean in Chrome.
```

## Prompt 33 — Demo readiness and QA

```
Final QA pass. Walk these five demo scripts end to end, fix anything broken, and report the results as a checklist.

DEMO 1 — Parent: /switch → Parent → Home shows Rahul → switch to Ananya in the sidebar → back to Rahul → Attendance → Apply leave → Learning → tick a homework → Fees → Pay ₹20,000 → success → Home shows "All fees paid" → Inbox → open a circular → book a PTM slot.

DEMO 2 — Teacher: /switch → Teacher → Check in → Mark attendance for 10-A using only the keyboard, mark Rahul absent → submit → Today shows the done pill → Class → update Quadratic Equations to 100% → post homework → Marks: fill 5 rows of the Mid-term, save draft → Me → apply leave.

DEMO 3 — Cross-role: switch to Parent → Home shows "Marked absent" for Rahul and the new homework → switch to Principal → Today shows Priya's leave in approvals → approve → Academics filter "behind" → open 10-A Maths → Ask AI: "Which class has the highest pending fees?"

DEMO 4 — Console: switch to Admin → Dashboard → Students → open Rahul → Certificates → Bonafide → Print → back → Attendance Today → mark an unmarked section → Timetable → assign a substitute → Communication → send a circular to Class 10 → switch to Parent → Inbox shows it unread.

DEMO 5 — Money and growth: switch to Accountant → Fees counter → collect a Term 3 fee for any 9-B student → receipt → Day-end → close day → switch to Admin → Admissions → drag a card to Admitted → admit → open the new student → Settings → Modules → turn Transport off → parent Home no longer shows the Bus stat.

Also: remove the /debug route, keep /switch and the "Switch role" menu item behind a ?dev=1 query param or an env flag, and update the README with how to run the app and the five demo scripts.
```

---

# Phase 8 — Responsive (later stage)

## Prompt 34 — Parent and Staff portals on phones

```
Make /parent/* and /staff/* work on phones without changing the desktop experience. Breakpoints: desktop ≥1024px (unchanged), tablet 768–1023px, phone <768px.

SHELL on phones: hide the sidebar; render a bottom tab bar with the role's first five items (icon above label, active tab in the role accent); the child switcher moves into the top bar as a dropdown; the top bar keeps only the page title, the bell and the avatar. On tablets, use the 64px icon rail.

PATTERNS: SidePanel becomes a full-height bottom sheet; Dialog becomes full-screen; MasterDetail becomes list → detail navigation with a back button; two- and three-column pages stack into one column in the order left → centre → right; DataTables on phones render as card lists (define a mobile card renderer per table: name + 2–3 key fields + status pill), except the attendance marking table which becomes a tap-to-cycle list (tap a row to cycle P → A → L → P, long-press for HD/LV) with a sticky submit bar.

TOUCH: 48px minimum tap targets on phones, larger inputs, no hover-only affordances (tooltips become tap popovers), sticky bars respect safe-area insets.

PWA: add a manifest (name, icons, theme colour per role accent), a service worker for app-shell caching, and an "Install app" prompt in the profile menu.

DONE WHEN: every /parent and /staff page passes at 360px and 390px widths with no horizontal scroll; the five demo scripts from Prompt 33 also pass on a phone viewport; the desktop layout is pixel-identical to before.
Reuse the design system; do not change other screens.
```

## Prompt 35 — Admin console on tablets

```
Make /admin/* usable on tablets (768–1023px) and survivable on phones, without changing the desktop experience.

- Sidebar becomes a slide-over drawer opened from a menu button in the top bar; the icon rail on tablets.
- DataTables scroll horizontally inside their card with a sticky first column; column visibility defaults to the 4 most important columns on tablets.
- Dashboard tile rows wrap to 3 per row on tablets and 2 on phones; charts resize with their container.
- SidePanels take full width on phones; Dialogs become full-screen; the Kanban board scrolls horizontally with snap.
- The fee counter, attendance marking and timetable builder are tablet-first for the front office: verify they work at 1024×768 in both orientations.
- Phones: show a friendly banner on complex pages (Timetable builder, Payroll run): "Best on a laptop or tablet", but keep them functional.

DONE WHEN: every /admin page renders without layout breakage at 1024×768 and 820×1180; the five demo scripts pass on a tablet viewport; desktop is unchanged.
Reuse the design system; do not change other screens.
```

---

## Appendix

### Fix prompt template

```
On [route], [what is wrong] (expected: [what should happen]). Fix only this. Do not change any other page, component style, or mock data shape. Tell me what you changed.
```

### When the builder drifts

Symptoms: new colours appear, a page is restyled, navigation changes order, numbers stop matching between pages. Paste Prompt 0 again, then: "Compare the current app against the project context and list every deviation before fixing anything." Fix from the list, one item per message.

### After the UI: what comes next (not in this playbook)

1. Replace `src/mock` selectors with an API layer, one module at a time, starting with Students and Attendance (the spine).
2. Real auth with role claims; the role switcher goes away.
3. WhatsApp/SMS/payment gateway adapters behind the same interfaces the mock toasts stand in for.
4. Offline queue for attendance and homework in the Staff portal (PWA), then a native wrap (Capacitor) if you want store listings before any native rebuild.
