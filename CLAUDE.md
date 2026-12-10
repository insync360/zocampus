# ZoCampus (repo: zocampus; called School OS until Dec 2026)

One app. One school. Everything in one place.

ZoCampus runs the day-to-day operation of an Indian K-12 school. **The UI is complete** (Prompts 0–35, mock data, no backend). **From 2 Oct 2026 we are in the backend phase**: turning it into a production-grade, multi-school product. The rules in "Backend phase" below apply to all new work and take precedence over the UI-phase rules further down.

## Backend phase: how we work

### Where things stand
- **Status board** (live Kanban, updated by the main session): https://claude.ai/artifact/Bp8AgogGMoKZjgQEv2J8iB
- **What to build:** `docs/PRD.md` (requirement IDs such as FEE-3).
- **How it's built:** `School-OS-Backend-Build-Prompts.md`, which has Prompt 0 plus 41 prompts in 10 phases. Prompts run **in order**. The main session splits each prompt into its parallel lanes, runs them in worktrees, verifies the result, and merges it. **At a phase gate it records the gate summary on the status board and carries on with the next phase without waiting** (the user asked for continuous building on 2 Oct 2026). It still never applies production, pushes, changes GitHub settings or signs up for a paid vendor without asking; a prompt that needs one of those uses a stub or log adapter and puts the decision on the board. Build only what the current prompt asks.
- **Technical reference:** `docs/superpowers/specs/2026-10-02-backend-platform-design.md`.
- **Decisions agreed so far:** the product is **ZoCampus**, on **zocampus.in** (schools on `<school>.zocampus.in`; decided 3 Oct 2026; renamed everywhere people can see in Dec 2026. Internal identifiers such as `school-os-*` buckets, packages and storage keys keep the old name on purpose). 10 schools at launch, ₹10,000 per school per month, 80–85% margin target. One customer = one school. Lean AWS in Mumbai (`ap-south-1`): CloudFront + S3 for the app, Node 22 + Hono API on EC2 (2 instances behind a load balancer), RDS Postgres 16, S3 for files, SES for email, pg-boss for jobs (no Redis, no NAT gateway). Our own small auth module on Hono + pg (not Better Auth: it stores session tokens and OTP codes in plain text and has one global session lifetime; decided 3 Oct 2026). Parents: phone OTP; staff: password (scrypt) + invites; platform team: password + TOTP. Session tokens and codes are hashed at rest. A platform console (`/platform`) for onboarding, the school lifecycle (Draft → Setup → UAT → Handover → Live → Suspended), usage and cost per school, and GST invoices. Messaging is push first; SMS and WhatsApp are capped per school and billed with a 20% markup. 11–12 week plan. Deferred to v1.1: admissions, transport, library, gate, Ask AI over real data, TDS engine.

### Sessions and parallel work
- **The main session is the orchestrator.** It owns this file, the spec, the plan, the status board, and merges into `main`. It keeps its context for decisions and coordination: it delegates broad reading and implementation to subagents and reads their conclusions, not file dumps.
- **Work runs in parallel by default.** Each plan task goes to a subagent in its own git worktree: `../zocampus-wt/<task-id>` on branch `be/<area>/<task-id>`. Run independent tasks at the same time; run tasks that touch the same files, the same migration sequence or the same shared types one after another.
- **Every subagent brief includes:** the task id, the spec and plan sections it implements, the files it owns, the acceptance criteria, the tests it must write, and "do not edit CLAUDE.md, the spec or the board". It reports back with what changed, the commands it ran with their real output, and open questions.
- **The main session verifies before merging.** It re-runs the checks itself and reads the diff; a subagent's "done" is a claim, not evidence.
- **Database migrations** are created on one branch at a time and numbered by the main session at merge, so parallel branches never collide.
- When a choice belongs to the user (scope, money, vendors, legal, anything outward-facing), stop, put the card in **Decision pending** with the question, and ask. Don't guess.

### Definition of done (every task)
1. **Tests first** for business rules (TDD), then the code.
2. Typecheck, lint, unit and integration tests pass, locally and in CI.
3. **Code review, always.** Run a review of the diff (the `code-review` skill, or a reviewer subagent that didn't write the code). Fix every correctness, security and data-safety finding, then review again. Nothing merges with open findings.
4. **Check it in the real browser.** Any change a user can see is verified with Claude in Chrome (the user has granted access) against dev or staging: the golden path and at least one failure path, as each affected role, with a clean console. Record a GIF for flows the user should review. Work in a new tab; never touch the user's other tabs; never make a real payment or send a real message.
5. Merge to `main` (one squashed commit per task, with the attribution lines) and update the status board.
6. Deploy to staging automatically. **Production deploys and `git push` need the user's OK** until the user says otherwise, and only inside the deploy window (never 7:30–10:00 am on school days, fee due dates or results days).

### Production-grade engineering standards
- **TypeScript strict**, no `any`. Validate every API input with zod. Types and business rules shared by the app and the API live in one shared folder, written once.
- **School isolation:** `school_id` comes from the session, never from the request. Every school table has row-level security and a `school_id`-leading index. Every new table or endpoint gets a cross-school leak test (school A must never read or write school B).
- **Permissions:** every endpoint calls `can(user, action, record)` (role + scope + state). Hiding a button in the UI is not security.
- **Money:** integer paise. The fee ledger is append-only. Receipt and invoice numbers are gapless, taken from a locked counter inside the same transaction. Never edit or delete a financial record; reverse it with a reason.
- **Writes:** one transaction each, with an idempotency key. Payment webhooks are signature-checked and idempotent; the browser saying "success" is never proof of payment.
- **Audit:** every sensitive write records who, what, before, after and when.
- **Migrations:** forward-only and compatible with the previous release (expand, migrate, then contract). Never edit a merged migration.
- **Time:** IST and the April–March academic year. Server code takes an injected clock so tests can fix the date.
- **Secrets** never enter the repo (only `.env.example`); they live in Parameter Store. Staging can never send to a real phone or email.
- **Logs** are structured JSON with `school_id` and a request id, with phone numbers, emails and names masked. Errors use typed codes; clients never see stack traces.
- **Dependencies:** no new package without a stated reason; pin versions and audit them.
- **Code shape:** follow existing patterns, keep files focused (split anything heading past ~400 lines), paginate lists, avoid N+1 queries. When wiring the UI to the API, keep the existing selector and store-action names so screens barely change.

### Testing
- Unit tests (Vitest) for the money, payroll, grading and permission rules.
- Integration tests against a real Postgres (Docker), including the cross-school leak suite, concurrent receipt numbering and webhook replay.
- End-to-end tests (Playwright) built from the five demo scripts in `README.md`, run against staging.
- A k6 load test of the 8 am attendance peak before any school goes live.
- Report results as they are: paste the failing output, and say what was not tested.

### Status board
- Update it at every transition, using the `ArtifactData` tool on the board URL above (`tasks` collection, `meta/board` document; write with `if_version`, and use `batch` for several cards).
- Lanes: **To do** → **In progress** (work started) → **Completed** (code done and reviewed) → **In testing** → **Testing completed** (tests and the Chrome check passed) → **Deployed** (say which environment in the note). **Decision pending** needs a `question` for the user. **Paused** needs a reason in the note.
- Set `owner` (main, a subagent's task id, or you), `area`, `week` and `updatedAt` (real time, ISO). Add a line to `meta/board.activity` (newest first, keep the last 40) and keep `meta/board.phase` current.

## How the UI was built (Prompts 0–35, complete)

The UI was built from a numbered prompt playbook (Prompts 0–35), **one prompt per message, in order**. These rules still apply to UI fixes made during the backend phase, except where "Backend phase" above says otherwise.

- Prompt 0 (product context) is the source of truth for colours, names and layouts. If a later request seems to contradict it, follow this file and flag the conflict.
- Build **only** the screen or component the current prompt asks for. Do not touch other routes, and do not restyle existing screens.
- Reuse the design system and the shared components in `src/components/app`. Check `/styleguide` before creating anything new.
- Fix prompts and feature prompts arrive separately. A fix touches only what is broken.
- End every task with a short list of what was built and any assumptions, and update the progress log at the bottom of this file.
- **Commit automatically** after each prompt once its build passes and it has been checked in the browser. The user has approved this, so don't ask first. Use one commit per prompt on `main`, with the attribution lines. Don't push.
- **Parallel tracks (Prompts 11–29, complete 11 Sep 2026):** three track agents built these in their own worktrees and branches: `staff` 11–16 and then 22–23 (moved from console to balance the load), `console` 17–21, `ops` 24–29. The main session merges each prompt into `main` and owns this file. Track rules are in `docs/parallel-tracks.md`: add to shared files only inside your `#region track-<name>` blocks, and don't edit CLAUDE.md. Prompts 30–35 run on `main` afterwards. The track worktrees were removed once merged. Phase 7 is built by one polish agent in `../zocampus-polish` (branch `lane/polish`), one prompt at a time, and the main session merges each prompt.

## Stack and commands

React 19 + Vite 8 + TypeScript 7 + Tailwind CSS v4 (`@tailwindcss/vite`, CSS-first config in `src/index.css`) + shadcn/ui (Radix via the `radix-ui` package) + lucide-react + react-router-dom v7 + recharts + sonner (toasts).

```
npm run dev        # dev server (5173 is often taken on this machine; use: npm run dev -- --port 5199)
npm run build      # typecheck (tsc -b) + production build
npm run typecheck  # tsc -b: app, shared/ (no DOM or Node types), server/ and the shared tests
npx shadcn@latest add <component>   # add a shadcn/ui primitive into src/components/ui
npm test           # Vitest: shared/**/*.test.ts and server/**/*.test.ts
npm run lint       # oxlint on shared/ and server/ (typescript-eslint can't run on TypeScript 7)
npm run format     # Prettier on the backend code (the UI in src/ isn't formatted yet)
npm run db:up      # local Postgres 16 in Docker (dev db school_os + test db school_os_test); db:down, db:reset
npm run server:dev # API server with tsx watch (reads ../.env); server:build bundles it with esbuild
```

- **Backend layout:** `shared/` is pure TypeScript shared by the app and the server; it never imports `src/`. `server/` is an npm workspace and never imports the app (there is no `@/` alias there). The old `src/lib/fees.ts`, `grades.ts` and `format.ts` are one-line re-exports of `shared/`.

- `README.md` covers how to run the app, the six demo users, the `?dev=1` rule, and the five demo scripts.
- Path alias: `@/` → `src/`.
- In dev, editing a file under `src/mock/data` hot-reloads the store and wipes session state. Finish data edits before checking flows in the browser. Editing a locale file in `src/locales` reloads the whole page too.
- **After every `shadcn add`**, check that the generated files import `cn` from `@/lib/utils`. The CLI has written `from "cn"` and installed an unrelated npm package called `cn`; fix the imports and `npm uninstall cn`. Do not install `next-themes` (the app is light only).
- Primitives that were edited after generation: `button` (default height `h-control` = 40px, semibold), `input` and `select` (40px), `checkbox` (indeterminate state shows a dash), `sonner` (light theme, status-coloured icons).
- lucide-react v1 removed old aliases: use `ChartColumn` rather than `BarChart3`. If an icon name fails to resolve, check `node_modules/lucide-react/dist/lucide-react.d.ts`.

## Directory conventions

| Path | Contents |
|---|---|
| `src/mock/` | **All** mock data. `types.ts` (types) · `data/*.ts` (fixtures, generated with fixed seeds so every reload is identical) · `index.ts` (exports + selectors; import from `@/mock`) · `styleguide.ts` (styleguide-only samples). |
| `src/store/` | zustand. `data.ts`: mutable session copies + actions + `useLiveData()`. `session.ts`: role, current user, selected child, active modules (persisted in localStorage) + `ROLE_PROFILES`. Import from `@/store`. |
| `src/lib/format.ts` | Indian formatting helpers (below). |
| `src/lib/design.ts` | Design metadata: `MODULES` (name, hex, icon and class names per module), `ROLE_ACCENTS`, `STATUS`, `NEUTRALS`. Class names are full literals so Tailwind sees them. |
| `src/lib/utils.ts` | `cn()` class-name helper. |
| `src/components/ui/` | shadcn/ui primitives (generated, lightly edited). |
| `src/components/app/` | Shared School OS components. Import from `@/components/app`. |
| `src/pages/` | Route screens. `src/pages/styleguide/` is the living styleguide. |
| `src/components/shell/` | The app shell: `AppShell` (layout + role guard), `Sidebar` (+ parent child switcher), `TopBar`, `GlobalSearch`, `Notifications`, and `nav.ts`. **`nav.ts` is the single source of the menus**: per-role `NAV` groups, `visibleNav` (hides switched-off modules), `findActiveItem` (longest path wins) and `portalPaths` (route generation). |
| `src/components/parent/` | Pieces shared by parent screens: `ApplyLeavePanel` (student leave SidePanel, used on Home and Attendance) and `PayFeesDialog` (amount + method → 1.5 s processing → receipt; records the payment when it succeeds). |
| `src/lib/fees.ts` | `instalmentRemaining`, `nextReceiptNo` (AY26-0001 series), `PAYMENT_MODE_LABEL`. (`src/lib/grades.ts` has `cbseGrade`.) |
| `src/pages/parent/` | Parent screens: `ParentHome` (/parent) + `BusPanel`; `ParentAttendance` (/parent/attendance) + `AttendanceCalendar` (month grid, `DAY_META` dot colours, `LEAVE_STATUS` labels); `learning/ParentLearning` (/parent/learning, `?tab=homework|timetable|marks|reports`) with `HomeworkTab`, `TimetableTab`, `MarksTab`, `ReportsTab`. `ParentFees` (/parent/fees); `inbox/ParentInbox` (/parent/inbox, `?tab=circulars|messages|calendar|gallery|queries`, `?to=<staffId>` opens that teacher's thread, `?date=YYYY-MM-DD` opens the calendar on that day) with `CircularsTab`, `MessagesTab`, `CalendarTab` (+ PTM booking panel), `GalleryTab`, `QueriesTab`, and a shared `Chat` (`ChatThread` + `Composer`). `src/pages/print/` holds the real print layouts: `PrintTimetable` (/print/timetable/:sectionId), `PrintReceipt` (/print/receipt/:id, a payment id), `PrintPayslip` (/print/payslip/:id), `PrintCertificate` (/print/certificate/:id), `PrintRegister` (/print/register/:sectionId/:month) and `PrintReportCard` (/print/report-card/:studentId/:examId), all sharing `printUi.tsx`. |
| `src/pages/staff/` | `StaffHome` (/staff: teachers get `TeacherToday`, the principal gets `principal/PrincipalToday` with `WaitingCard` and `SendCircularPanel`, non-teaching staff get a placeholder), `TeacherToday`, the principal's read-only drill-downs `principal/` Academics (/staff/academics: Syllabus / Exams), People (/staff/people: Students / Staff) and Money (/staff/money), which never link into the console because the principal's menu has no `/admin` routes, and `principal/AskAi` (/staff/ask; `?q=` is asked on arrival), `attendance/MarkAttendance` (/staff/attendance/mark/:sectionId?period=n[&date=YYYY-MM-DD]; no `period` = the morning register) and `attendance/AttendanceHistory` (/staff/attendance, `?tab=classes|mine`; teachers only, other staff roles get the placeholder). `class/TeacherClass` (/staff/class, `?section=&subject=&tab=syllabus|homework&compose=1`) with `SyllabusTab`, `UpdateProgressPanel`, `SyllabusProgressCard` and the homework tab. `marks/TeacherMarks` (/staff/class/marks, `?exam=&section=&subject=`) with `MarksEntry`, `MarksImportDialog`, `SubmitMarksDialog` and `grading.ts`. `students/TeacherStudents` (/staff/students, list-detail of the teacher's classes) and `StudentProfile` (/staff/students/:id: guardians, Overview / Remarks / Requests tabs). `me/` (/staff/me: profile + Leave / Payslips / Claims / Timetable tabs; non-teaching staff get it without Timetable). |
| `src/pages/admin/` | Console screens, one folder per module. `dashboard/AdminDashboard` (/admin) with `FeeCollectionCard` and `Widgets`. `fees/` (/admin/fees, `?tab=counter|structure|concessions|defaulters|reports|day-end`, `?student=` preselects the counter) with one file per tab and `chartColours.ts`. `admissions/` (/admin/admissions, `?tab=pipeline|enquiries|seats|analytics`, `?stage=` highlights a column) with `PipelineTab`, `SeatsTab`, `meta.ts` and the enquiry panel and Admit dialog; helpers in `src/lib/admissions.ts`. `students/` (/admin/students list with `?filter=below75`, `?add=1`; /admin/students/:id 9-tab profile) with `StudentsList`, `StudentProfile`, `ProfileTabsA` / `ProfileTabsB`, `AddStudentPanel` (4 steps), `ImportDialog`, `CertificateDialogs`, `MessagePanel` and `studentsUi`. `hr/` (/admin/hr, `?tab=leave|payroll|structures|claims|statutory|holidays`) with one file per tab and `meta.ts`; data in `src/mock/data/hr.ts`. `staff/` (/admin/staff directory with `?add=1`; /admin/staff/:id 7-tab profile) with `StaffList`, `StaffProfile`, `StaffTabsA` / `StaffTabsB`, `AddStaffPanel` and `staffUi`. `transport/` (/admin/transport: routes, assign panel with a fee preview, vehicles, live replay, alerts; `?tab=`, `?route=`, `?student=`), `library/` (/admin/library: catalogue, issue desk, returns with fines, overdue), `gate/` (/admin/gate: pickup persons, early-exit passes, visitor log); helpers in `src/lib/transport.ts`. `attendance/` (/admin/attendance, with Today, Monthly register, Corrections and Staff tabs; `?filter=unmarked`, `?section=`) contains `AdminAttendance`, `TodayTab`, `MonthlyRegisterTab`, `CorrectionsTab`, `StaffAttendanceTab` and `RegisterPanel`. `RegisterPanel` reuses the exported `STATUSES`, `META`, `HOTKEYS` and `StatusControl` from the teacher's `MarkAttendance`, so both screens mark the same way. `reports/` has three views:
- `/admin/reports`: a library of 12 report cards grouped by module, plus a Compliance tab with six filings.
- `/admin/reports/:id`: the report viewer. Filters also read from the URL, and it has a totals row, a chart, mocked exports and "Schedule email".
- `/admin/reports/data-gaps`: a hidden report listing students with no APAAR ID.

`academics/` is admin only (other roles get the placeholder):
- `/admin/academics`: every plan, with `?filter=behind|stale`, a class filter, and "Create plan" (a 5-step wide panel).
- `/admin/academics/:planId`: inline chapter edits, "Recalculate expected" and "Nudge teacher".
- `/admin/exams` and "Create exam".
- `/admin/exams/:examId`: a subject × class status matrix, moderation, "Approve all", "Publish results", a report-card preview with "Print run", and an Analysis tab.

`timetable/` (`/admin/timetable`, `?tab=`, `?section=`, `?teacher=`): `AdminTimetable` with Class timetable, Teacher timetable, Substitutions and Settings tabs, plus `plan.ts`.

`communication/` (`/admin/communication`, `?tab=compose|sent|templates|calendar|ptm|queries`; `?compose=1`, `?tab=sent&id=`) has six tabs:
- Compose: form + preview, variable chips, audiences, live recipient count and cost, EN / हि / ಕ preview, schedule or send.
- Sent: delivered and read counters, recipients, "Resend to failed".
- Templates: six templates in three languages.
- Calendar: Add event, "Import Karnataka holidays" (from HR's list).
- PTM: a teacher × slot grid with each family's booking, Create PTM, Send invites.
- Queries: 24 h / 48 h response pills, a thread, reply, status and assignee.

`settings/`:
- `/admin/settings`, with sections in a left sub-nav (`?section=`): School profile, Modules, Roles & permissions, Users, Integrations, Templates & languages, Audit log, Data.
- `settings/setup/SetupWizard` at `/admin/setup`: 7 steps that open at the real state (5 of 7), then a go-live checklist with Fix links, then Go live and a success page. |
| Deep links between screens | Honour these query params so dashboard links land correctly: `/admin/students?filter=below75`, `?add=1` · `/admin/staff?add=1` · `/admin/academics?filter=behind|stale` · `/admin/attendance?filter=unmarked`, `?section=` · `/admin/communication?compose=1`, `?tab=sent&id=` · `/admin/fees?tab=counter`, `?tab=defaulters` · `/admin/admissions?stage=`. |
| Routes | `/` → `/switch` (role switcher) · `/parent/*`, `/staff/*` (teacher, principal, non-teaching staff), `/admin/*` (admin, accountant; the accountant lands on `/admin/fees`), each a nested route under `AppShell` · `/styleguide` · `/i18n` (locale QA: missing keys, placeholder/plural errors, untranslated source). `/debug` was removed in Prompt 33. `/switch` and the user menu's "Switch role" are dev-only, gated by `isDevMode()` in `src/lib/dev.ts` (a dev server, or `?dev=1` remembered per tab); signed in without dev mode, `/switch` redirects to the role's home. Every menu path currently renders `src/pages/PlaceholderPage.tsx`. **To build a screen, add it to `SCREENS` in `App.tsx`** under its path from `nav.ts`. Deep links that aren't menu items go in `EXTRA_ROUTES`. Placeholder pages show a preselected class from `?section=&subject=&tab=`. Paths outside the role's menu redirect to the role's first visible item; the wrong portal redirects to the role's home. |

## Surfaces

All three are web portals in one codebase, sharing **one app shell** (left sidebar + top bar).

1. **Parent portal** (`/parent`): parents see their children's attendance, homework, marks, fees and messages.
2. **Staff portal** (`/staff`): teachers mark attendance, update syllabus, post homework, enter marks and apply for leave. The **principal** uses the same shell with different navigation: Today dashboard, Academics, People, Money, Ask AI.
3. **Admin console** (`/admin`): admin/HM, accountant and front office handle setup, students, staff, attendance registers, timetable, exams, communication, fees counter, admissions, payroll, reports and settings.

**Desktop first, then breakpoints.** Design for a 1280–1440px laptop, and add phone and tablet behaviour at the breakpoints below rather than rebuilding a screen. Use fluid grid/flex with max-widths; never fixed page widths.

| Width | Shell | Layout |
|---|---|---|
| Phone (`<md`) | no sidebar; `BottomTabs`; compact `TopBar` (title or the parent's child switcher, bell, avatar); 16px padding | one column; sheets and full-screen dialogs |
| Tablet (`md`–`lg`) | sidebar forced to the 64px rail | one column; 16px padding |
| Desktop (`lg+`) | 240px sidebar, 28px padding | unchanged |

`useIsPhone` / `useIsTablet` live in `src/lib/responsive.ts`.

**The admin console is laptop-first** and reads differently: it keeps the 64px rail from 768 to 1023, and below 768 the top bar gets a menu button that opens the sidebar as a 280px slide-over drawer (no bottom tabs). At 1024 and above it has the full 240px sidebar, so 1024×768 is a desktop layout.

## Design system (exact values, use everywhere)

Tokens live in `src/index.css` (`@theme`). Use the named Tailwind classes, **never raw hex in screens**.

### Modules: each has one colour + tint
| Module | Colour | Tint | Classes |
|---|---|---|---|
| Admissions | `#A21CAF` | `#FDF4FF` | `bg-adm` `text-adm` `bg-adm-tint` |
| Students | `#2563EB` | `#EFF6FF` | `bg-stu` … `-tint` |
| Attendance | `#0F766E` | `#F0FDFA` | `bg-att` … |
| Academics | `#6D28D9` | `#F5F3FF` | `bg-aca` … |
| Finance | `#047857` | `#ECFDF5` | `bg-fin` … |
| HR & Payroll | `#C2410C` | `#FFF7ED` | `bg-hr` … |
| Communication | `#BE123C` | `#FFF1F2` | `bg-com` … |
| Operations | `#4D7C0F` | `#F7FEE7` | `bg-ops` … |
| Reports | `#475569` | `#F8FAFC` | `bg-rep` … |
| AI Copilot | gradient `#4338CA` → `#DB2777`, 100deg (the **only** gradient in the app) | | `bg-ai`, `text-ai` (gradient text) |

For the AI module, `text-ai` makes text transparent, so it can't colour an SVG. Use `MODULES.ai.iconText` (`text-brand`) for icons.

### Status: pills and dots only, never section backgrounds
good `#16A34A` (`text-good`, `bg-good`) · attention `#D97706` (`warn`) · action `#DC2626` (`bad`). Use `<StatusPill>` / `<StatusDot>`.

### Role accents: primary button + active nav item
Principal indigo `#4338CA` · Teacher/staff teal `#0F766E` · Parent rose `#BE123C` · Admin blue `#2563EB` · Accountant green `#047857`. Fixed classes: `bg-role-principal`, `text-role-teacher` and so on. Front office uses the admin accent.

**The active accent is dynamic:** call `useRoleAccent(role)` (it sets `<html data-role="…">`), then use `bg-role`, `text-role`, `border-role` and `bg-role-tint`. shadcn `primary` and `ring` map to the active accent, so `<Button>` and the focus rings follow it automatically, including inside portalled panels and dialogs. Each portal shell calls `useRoleAccent` once.

### Neutrals
`ink` #14213D (text) · `ink2` #3D4663 · `ink3` #6B7390 · `paper` #FFFFFF · `paper2` #F4F6FB (section backgrounds) · `line` #E3E7F0 (borders) · `brand` #4338CA

### Radius and sizes
`rounded-control` 8px (controls; shadcn's `rounded-md` is also 8px) · `rounded-card` 12px · `rounded-panel` 16px (panels, dialogs). `h-control` 40px controls · `h-row` 44px table rows · `h-row-dense` 36px.

### Rules
- Light theme only (`dark:` only matches inside a `.dark` ancestor, which is never rendered). Colourful, but every colour means something: module identity, status or role. No decorative gradients.
- Font: **Plus Jakarta Sans** (400–800), falling back to **Noto Sans** (plus Noto Sans Devanagari/Kannada/Telugu/Tamil) so Hindi, Kannada, Telugu and Tamil render. Loaded in `index.html`. Stat tiles use big numbers (`text-3xl font-extrabold tabular-nums`).
- **Languages (English / हिन्दी / ಕನ್ನಡ / తెలుగు):** the parent and staff portals are translated; the admin console stays English.
  - Every new parent or staff string goes through `useT(namespace)` (`src/i18n/`), with the English, Hindi, Kannada and Telugu keys added together in `shared/locales/`. A deliberate English literal gets `// i18n-ignore`.
  - Data values stay as they are: names, subjects, circular and event titles, fee heads and grades.
  - Check `/i18n` for missing keys, placeholder or plural errors, and untranslated source strings.
  - Kannada and Telugu: a case ending right after a word placeholder comes out wrong, so reword it (e.g. "{language} ಭಾಷೆಗೆ"). After numbers, dates and codes it's fine.
  - Notification titles translate through `NotificationItem.titleKey` / `titleVars`; circular and event titles stay as data. Ask AI answers are still English, and the page says so in Hindi, Kannada and Telugu.
  - The Hindi, Kannada and Telugu were machine-written and still need a native speaker's review.
- **Indian formatting, always**, through `src/lib/format.ts`: `formatINR` (₹6,20,000) · `formatINRShort` (₹6.2L, ₹2.45Cr; below one lakh prints the full amount) · `formatNumber` · `formatDate` (Thu, 10 Sep; `{ year: true }` adds 2026) · `formatDateTime` ("2026-09-09T17:30" → "Yesterday, 5:30 PM" when given `TODAY_ISO`) · `formatDayMonth` (15 Sep) · `formatMonthYear` ("2026-09" → September 2026) · `formatRelativeDay` (today / tomorrow / yesterday / Tue, 15 Sep) · grades via `cbseGrade(pct)` in `src/lib/grades.ts` · `formatDateLong` (Thursday, 10 September 2026) · `formatTime` (Date or "08:55" → 8:55 AM) · `pct` (0.945 → 94.5%) · `amountInWords` (Rupees twenty thousand only) · `parseISODate` ("2026-09-15" → a local Date). For translated UI: `weekdayName`, `monthName` and a `lang` option on the date helpers. Compare `relativeDay`, never the translated text. ₹, lakh grouping and English digits stay the same in every language.
- Visible keyboard focus everywhere (global `:focus-visible` outline in the role accent; shadcn primitives draw a ring). `prefers-reduced-motion` disables animations and transitions.
- Web patterns: left sidebar nav · page header with actions on the right · master-detail splits · 480px right-side panels for forms · centred dialogs for confirmations · data tables with sort/filter/selection · keyboard shortcuts where entry is repetitive (attendance, marks).
- Each role's first screen is a to-do list, not a menu: teachers see today's periods, principals see alerts, parents see their child.
- Empty states say what to do next and include the action. An illustration alone is not enough.
- Buttons name the action, and the toast reuses that name: "Mark attendance" → `toast.success('Attendance marked')`.
- Every interactive element does something visible: navigate, open a panel, update state or show a toast.
- **Calendar event colours** come from `EVENT_STYLE` in `src/lib/design.ts`: holiday grey, exam Academics violet, PTM Communication rose, event Operations green, fee due Finance green. Parent Home's week strip and the Inbox calendar both use it. Read events through `getCalendarEvents()` / `getEventsOn`: fixture events plus any added in Communication → Calendar. `getHoliday` and `getUpcomingEvents` read the same list.
- **Charts** (recharts):
  - **Check colours first:** follow the dataviz skill and run its palette validator before choosing series colours.
  - **Validated pair:** "this child/entity" = rose `var(--color-role-parent)` (#BE123C) against "the class/group" = Students blue `var(--color-stu)` (#2563EB). Muted ink #6B7390 fails as a series colour (too grey), and violet with blue fails colour-blind separation.
  - **Categorical series** use the validated tokens `--color-chart-1` … `--color-chart-6` in `src/index.css` (via `src/pages/admin/fees/chartColours.ts`), never raw hex.
  - **Marks:** 2px lines, 8px dots with a paper-coloured ring, a hairline grid, one y-axis.
  - **Labels:** an HTML legend in ink text, direct labels on the last point only, a hover tooltip, and a small table view beside every chart.

## Shared components (`@/components/app`)

All are demonstrated on `/styleguide`.

| Component | Use |
|---|---|
| `StatTile` / `StatTileLight` | `label`, `value`, `sub`, `module`, optional `icon` / `onClick`. Solid module colour for headline numbers; the light version is tinted, for dense grids. `compact` (light only) gives tighter padding and a smaller value for narrow columns. |
| `StatusPill`, `StatusDot` | `variant` good/warn/bad/neutral; the label defaults to Good/Attention/Action/Neutral. |
| `ModuleChip` | `module`, optional `label` and `icon`. |
| `AlertRow` | `status`, `title`, `meta`, `module`, `action {label,onClick}`, `onClick` (the whole row is clickable, Enter works too), `wrap` (text uses up to two lines, for narrow columns). |
| `PageHeader` | `title`, `subtitle`, `back {to,label}`, `module`, `actions` (primary last). |
| `SectionCard` | White card with a titled header: `title`, `aside` (muted text), `action` (e.g. "See all"). Use it for dashboard sections and lists. (Parent Home still has an identical local copy.) |
| `Tabs`, `TabsList`, `TabsTrigger` (`count`), `TabsContent`, `useTabParam(default, param='tab')` | Underline tabs in the role accent; `useTabParam` syncs `?tab=`. |
| `SidePanel` | `open`, `onOpenChange`, `title`, `description`, `size` default (480px) or wide (640px), `footer`. **The default container for forms.** |
| `Dialog`, `ConfirmDialog`, `StepIndicator` | Centred modal for confirmations and short flows; `steps` + `currentStep` show a step indicator. `ConfirmDialog` takes `confirmLabel` and `tone="destructive"`. |
| `EmptyState` | `icon` or `module`, `title`, `description`, `action`, `compact`. |
| `AttachmentPreview` | Mock document preview dialog: `fileName`, `title`, `subtitle`, with Download → toast. |
| `DataTable<T>` | `columns: Column<T>[]` (`id`, `header`, `accessor`, `cell`, `sortable`, `align`, `width`, `hideable`, `defaultHidden`), `getRowId`, `onRowClick`, `selectable` + `bulkActions`, `toolbar` (put a FilterBar here), `emptyState`, `pageSize`, `defaultDensity`, `maxHeight` (sticky header), `footerRow` (a totals row keyed by column id), `pagination={false}` (show all rows), `controls={false}` (hide the density toggle and Columns menu), `rowClassName(row)` (per-row tint), `onRowKeyDown(e, row, index)` (makes rows focusable for keyboard entry; rows carry `data-row-index` so a screen can move focus). `BulkAction.label` may be a function of the selection (e.g. "Send message (3)"). |
| `FilterBar` | Config-driven `filters` (search/select/toggle) plus controlled `values`/`onChange`; shows applied-filter chips and Clear; `actions` slot. |
| `MoneyText` | `amount`, `short`, `tone`. |
| `Avatar` | `name`, `size` sm/md/lg/xl, `src`; initials with a colour derived from the name. |
| `MasterDetail`, `MasterListItem` | 360px list + detail; `collapsible`, `listTitle`. |
| `toast`, `Toaster` | `toast.success / info / error(message, opts)`. `Toaster` is mounted once in `main.tsx`. |
| `Skeleton`, `PageSkeleton` | Loading placeholders. `AppShell` shows `PageSkeleton` for 400 ms the first time each page opens in a session. |
| `ErrorBoundary`, `ErrorFallback` | Every page, plus the app root, sits in a boundary that shows "Something went wrong" with "Try again". |
| `BestOnLarger` | Phone-only notice for console screens that need a bigger window (the timetable builder and the payroll run). |
| `useRoleAccent(role)` | Sets the active role accent. |
| `UserMenu` | Signed-in user dropdown: name and title, language (English / हिन्दी / ಕನ್ನಡ / తెలుగు; it applies to the parent and staff portals, and the console stays English with a note), "Switch role" (dev mode only, `isDevMode()`), and "Sign out" → `/switch`. |

**Shell layout:** top bar 60px (logo + school name + academic-year select · global search, where "/" focuses it · date, notification bell with the 5 latest, user menu). Sidebar 240px, collapsible to a 64px rail (collapsed rows get tooltips); the state is remembered. Content area uses 28px padding, max 1440px, centred; it scrolls, not the window. Active nav item = `bg-role-tint` + `text-role` + a 3px `bg-role` bar on the left. The admin and accountant menus are grouped by suite, with a square module-colour dot instead of an icon. The Ask AI item uses the `bg-ai` gradient icon. Page transitions: none.

**On phones** (Prompt 34): `BottomTabs` shows the role's first five menu items, or four plus "More" when there are more. `SidePanel` becomes a 92dvh bottom sheet, `Dialog` goes full screen, `MasterDetail` becomes list → detail with "Back to list", `DataTable` renders a card list (pass `mobileCard` for a custom card), and the tab bar scrolls sideways below `lg`. `MarkAttendance` becomes a tap-to-cycle list (P → A → L) with press-and-hold for HD and LV. Controls are 48px through a `--spacing-control` override, small buttons keep 40px hit areas, tooltips open on tap, and sticky bars respect `env(safe-area-inset-bottom)`. **PWA:** `public/manifest.webmanifest`, a maskable icon, `public/sw.js` (registered in production only, never in dev), a role-accent `theme-color`, and "Install app" in the user menu. Print views stay page-shaped.

**In the console** (Prompt 35): `Sidebar` and the drawer share one `SidebarNav`, and `BottomTabs` renders nothing for console roles. `DataTable` keeps real tables for console roles rather than card lists, scrolling sideways with a sticky first column, because a payroll or fee row only reads with its columns together; on tablets it opens with the four most important columns and the Columns menu restores the rest. 51 console grids stack below `lg`, the dashboard tiles go 2 → 3 → 6, and the admissions Kanban scroll-snaps by column.

## Mock school (lives in `src/mock`)

- **Aarambh Public School**, Bengaluru. CBSE. Academic year 2026-27.
- **Today is Thursday 10 September 2026**. Use `TODAY` from `@/mock`, never `new Date()`. The clock is fixed at `NOW_TIME` = 1:10 PM, so period 6 is in progress (Priya is teaching 10-A Maths); `getCurrentPeriod()` gives "Now" markers.
- **Lists show sample sections; aggregates show the whole school.** Lists cover 4 sample sections (10-A, 9-B, 8-A, 6-B × 40 = 160 students). Dashboard totals come from the `schoolStats` constants (1,250 students).
  - **Whole-school fixture** (`src/mock/data/console.ts`): `schoolSections` (32 sections; 2 unmarked today: 9-C, whose class teacher Sanjay is on leave, and 3-B; today 1,110 of 1,175 = 94.5%), `syllabusSnapshots`, `feeCollections` (60 days; 1–10 Sep sum to ₹18,40,000, today ₹2,45,000), `admissionsThisWeek`, `STUDENTS_BELOW_75` = 18, `SETUP_STEPS` (5 of 7 done; store `setupStepsDone` + `setSetupStepsDone(n)`, and the setup wizard sets 7). `sectionLabel` falls back to `schoolSections`, so "sec-9c" → "9-C". Primary class teachers are names only (not in `staff`).
- **Numbers:** fields named `…Pct` are 0–100 (`attendancePct: 94`, `progressPct: 75`). Other rates (`schoolStats`) are fractions (`0.945`). `pct()` takes a fraction, so write `pct(s.attendancePct / 100)`.
- **Reading data:** static fixtures (school, sections, subjects, bell schedule, routes, calendar, fee structures, staff, guardians, timetable, staff attendance, payslips) are exported directly. Mutable data (students, attendance, homework, syllabus, exams, marks, leave, enquiries, announcements, payments, fee accounts) lives in the store. Read it through the selectors: `getStudent`, `getStudentsBySection`, `getGuardiansOf`, `getChildrenOf`, `getTodayPeriods(teacherId, date)`, `getAttendance(studentId, 'YYYY-MM')`, `getSyllabus` + `getSyllabusProgress`, `getFeeAccount`, `getHomework`, `getMarks(examId, sectionId, subjectId)`, `getEnquiriesByStage`, `getPendingApprovals`. Helpers: `fullName`, `sectionLabel` ('sec-10a' → '10-A'), `getSection`, `getSubject`, `getStaff`, `getGuardian`, `getRoute`. Shell selectors: `getInbox(role)` (parents don't see staff notices), `getNotifications(role, userId)` (announcements + role items: leave approvals, today's payments, pending marks), `searchAll(query, scope)`. Parent selectors: `subjectShort` ("Maths"), `getTodayAttendance`, `isForStudent` / `getInboxFor(studentId)` (notices matched by audience text), `getLatestExamMarks`, `getStudentLeaves`, `getEventsOn(iso)` (spans multi-day events), `getReportsFor`, `getReportRemark`, `getSectionTimetable`, `getCurrentPeriod`, `getExamsForSection`, `getExamResult(examId, studentId)` (per-subject class averages, totals, rank among classmates with every paper marked). Inbox selectors: `getThreadsForGuardian`, `canMessageNow`, `getPtmBooking`, `getPtmSlots(staffId, studentId)` (free / taken / mine), `getQueriesFor`. Teacher selectors: `getPeriodRegister(sectionId, period?, date?)` (present/total/markedAt/markedBy; no period = morning register), `getRegisterRecords(sectionId, date, period?)` (studentId → record), `getRegisterSummaries(sectionIds, fromDate)` (history rows, newest first), `getCorrections`, `getApprovedLeave(studentId, date?)`, `getStaffToday`, `getWaitingMessages(staffId)`, `getUpcomingEvents(days)`, `getTeacherPlans`, `getPendingMarkExams`, `getTeacherClassSubjects`, `getClassHomework`, `getHomeworkSeen`, `getSyllabusTrend`; `TOMORROW_ISO`. Marks entry: `getExamPublishedOn`, `getMarkSubmission`, `getMarksImportPreview`, `MARKS_IMPORT_FILE`; store `markSubmissions` + `submitMarks`, which locks one class-subject as "Submitted · awaiting HOD" without changing the exam's status, so parents still see nothing. Students and Me: `getStudentRemarks`, `getMonthAttendance`, `getHomeworkCompletion`, `getPendingStudentLeaves`, `canViewFees`, `getStaffLeaveRequests`, `getLeaveBalance`, `getPayslipsFor`, `getPayslip`, `getClaims`, `getTeacherTimetable`. Principal: `getPrincipalQueue()` (leave, exams in moderation, claims, submitted marks), `ASK_AI_SUGGESTIONS` (`src/mock/data/principal.ts`); store `setClaimStatus`, `decideMarkSubmission`. Approving marks keeps them locked and shows "Approved by the principal" on the teacher's Marks screen; sending them back unlocks them. `MarkSubmission` has optional `status` and `decidedBy`. Principal drill-downs:
  - `WEEK_START_ISO` and `isStaleSyllabus`, which uses the same "not updated this week" rule as the Today alert.
  - `getAllExams`, `getExamProgress` and `getExamAnalytics`.
  - `getLowestAttendance` and `getAllLeaveRequests`.
  - `expensesThisMonth` in `src/mock/data/principal.ts`, the single source for expenses.
  - The teacher's `StudentProfile` takes optional `readOnly` and `tabParam` props.
  - Money's overdue-by-class chart shows only the overdue part: ₹2.33L across the 14 sample defaulters, not Term 3 dues.
  - Reminders cost ₹0.40 per parent and go through `sendFeeReminders`. Console selectors: `getSchoolRegisters()` (all 32 sections, unmarked first), `getSchoolSyllabus()`, `getAttentionAlerts()` (returns a `kind`; each screen maps it to its own route, and the principal's Today must reuse it so both screens agree), `getFeeCollection(days)`. Fees console selectors: `getCollections`, `totalsByMode`, `paymentChannel`, `getDayClosing(s)`, `getFeeDefaulters`, `getFeeSetup`, `getRouteFees`, `getConcessionRequests`, `getConcessionRegister`, `getCheques`, `getCollectionSeries` (whole school), `getCollectionByHead` / `getCollectionByClass`, `getOutstandingByClass`. Admissions: `getEnquiries`, `getEnquiry`, `isFollowUpOverdue`, `enquiryReceivedOn`, `getClassSections`, `getSeatMatrix`, `getSeasonTotals`, `getAdmissionFunnel`, `getEnquiriesBySource`, `getCounsellorStats`, `getLostReasons`, `getEnquiryTrend`. Students console: `getStudentTimeline` (teacher remarks + office notes in one timeline), `getLastRemarkDates`, `getStudentHealth`, `getStudentDocuments`, `getAttendanceAudit`, `getIssuedCertificates`, `nextCertificateSerial`, `getLatestExamPct`, `getFeeLedger`, `isNewStudent`. HR and payroll: `getPayrollRows`, `getPayrollRun`, `payrollTotals`, `getStatutory`, `getPendingStaffLeave`, `getStaffOnLeave`, `getStaffLeaveBalances`, `leaveDaysOf`, `getAllClaims`, `getSalaryAssignment`, `getHolidays`, `findHoliday`, `getWorkingDays`, `daysInMonth`. Staff console: `getAllStaff` (the fixture plus staff added this session; `getStaff` also finds added staff), `isNewStaff`, `getStaffProfile`, `getStaffDocumentFiles`, `getStaffObservations`, `getStaffAttendanceEntries`, `getStaffAttendanceDays`. Copilot: `askCopilot(question)` and `COPILOT_SUGGESTIONS` in `src/mock/copilot.ts`, imported directly rather than through `@/mock` to avoid a circular import. Answers are `{ text, table?, bars?, details?, link?, suggestions?, sourcesLine }`, with store `copilotQuestions` + `askCopilotQuestion` / `clearCopilotQuestions`. Transport, library and gate:
  - Selectors: `getRouteRiders`, `getVehicleForRoute`, `documentStatus`, `getLibraryBooks`, `getActiveLoans`, `getOverdueLoans`, `loanFine`, `getLoanBorrower`, `findStudentByAdmissionNo`, `getPickupPersons`, `getEarlyExits`, `getVisitors`, `classTeacherOf`, `getStaffCheckInCount`.
  - Store actions: `assignTransport`, `issueBook` / `returnBook`, `requestEarlyExit` / `setEarlyExitStatus`, `checkInVisitor` / `checkOutVisitor`, and the pickup-person actions.

  Console attendance:
  - Selectors: `getTodayAbsentees` and `getAllAttendanceCorrections` (rows are `CorrectionRow`). `getSchoolRegisters` uses real registers for every section, plus head counts.
  - Store: `sectionHeadcounts` with `recordSectionHeadcount`, and `logAttendanceAudit`.

  Reports and compliance:
  - Selectors: `getComplianceChecks`, `getMissingApaarStudents`.
  - Store: `reportSchedules` with `scheduleReport`, and `complianceGenerated`.
  - Every report figure comes from the existing selectors.

  Console academics and exams:
  - Selectors: `getPaperStatus`, `getExamMatrix`, `getExamScores`, `getPreviousPublishedExam`, `getReportCard`. `getExamPublishedOn` reads the store's `examPublications` first.
  - Store actions: `addSyllabusPlan`, `setPlanChapters`, `addExam`, `moderatePaper`, `publishExam`.
  - Types: `PaperStatus`, `PaperCell`.

  Timetable (console):
  - **Store:** the timetable now lives in the store (`timetable`, seeded from the `timetableSlots` fixture), along with `subjectTeachers`, `timetableSettings` and `substitutions`.
  - **Readers:** `getSectionTimetable`, `getTodayPeriods` (which swaps in the day's substitutes) and `getTeacherTimetable` read the store, so edits reach Parent Learning, Teacher Today and every teacher timetable. New screens must read these selectors, not `timetableSlots`.
  - **Selectors:** `getSubstitutions`, `getTeachersAway`, `getFreeTeachers` (same subject first, then lowest load), `getTimetableClash`, `getTeacherLoad`.
  - **Actions:** `updateTimetable` (a clash blocks Save unless you Swap), `setSubjectTeacher`, `saveTimetableSettings`, `assignSubstitute` / `removeSubstitute`, `notifySubstitutes`.
  - **Fixture:** `src/mock/data/timetableConsole.ts`. Sections outside the sample four start with an empty grid; their class teacher is mapped to their subject, and Auto-fill places only subjects that have a teacher.

  Communication (`src/mock/data/communication.ts`):
  - **Sending circulars:** `sendCircular` wraps `addAnnouncement`, sets delivered / read and writes `logAudit`; read stats with `getCircularStats`.
  - **Query replies:** school replies use their own action, so they show as "from the school" in the parent's My queries. `replyToQuery` stays the parent action.
  - **Recipient counts:** the four sample sections count real guardians; other sections are estimated from class size.
  - **Variables:** the app shows one text per circular, so variables read "your child"; WhatsApp and SMS show each family's details.
  - **Scheduled circulars:** the clock is fixed, so they wait for "Send now".
  - **Translate:** circulars written from a template carry `Announcement.templateId` / `templateVars`. For the parent, "Translate" swaps in `getCircularTranslation` (the Hindi or Kannada template text, filled in for that family), and "Show original" swaps back. That covers the seeded PTM notice and Term 3 fees, and `sendCircular` / `scheduleCircular` record the same fields, so circulars composed from a template get Translate too.

  Settings (`src/mock/data/settings.ts`):
  - **Permissions:** the single permission table is in the store (`permissions`, `fieldPermissions`). It absorbed the old `ROLE_PERMISSIONS`. `canViewFees` reads it through `roleCanViewFees`; "Teachers can see fee status" is off by default. "HM can see salaries" (`canSeeSalaries`; "HM" means the admin and the principal) hides HR payroll, salary structures and the staff profile's Payroll tab when it's off.
  - **Store:** `auditLog` + `logAudit`, `schoolProfile` (saving also updates `school`, which the top bar reads), and `setupDraft`. Saving setup step 7 makes it 7 of 7, which clears the dashboard banner; Go live marks the school live.
  - **Other data:** integrations are mocked (Configure / Test / Connect). DPDP consent is 1,212 of 1,250.

  Consistency pass (Prompt 30):
  - **Shared selectors:**
    - `getStudentsBelow75`, `ATTENDANCE_THRESHOLD`
    - `getSchoolFeeStats`
    - `getPeriodSlot(sectionId, date, period)`: the live timetable slot, including the day's substitute
    - `canSeeSalaries`
    - `termRemarks`: report cards use term wording
  - **Store:** `applyStudentAttendanceCorrection`.
  - **Constants:** `ESI_WAGE_LIMIT`, `PT_MONTHLY`, `SEASON_START`.
  - **Format and grade helpers:** `formatINRPaise` in `lib/format`; `gradeVariant` in `lib/grades`, the one grade-pill colour rule.
  - **PTM:** `getPtmSlots` works per PTM event, so booking 12 Sep still leaves 26 Sep bookable.
  - **Timetable settings:** its timings are builder-only; every other screen uses the fixed bell schedule.
  - **Labels:** Teacher Today tags cover periods "Sub for …". The dashboard's unmarked alert says "marked late: 9-C at 1:10 PM" once a late register is in.
  - **Audit:** `logAudit` now also records Fees, Admissions, Students, Staff, Exams, Payroll and Attendance writes.

  Print views (Prompt 32):
  - **Shared shell** (`src/pages/print/printUi.tsx`): a screen-only toolbar (Print, Back), the letterhead from the store's `schoolProfile`, a footer at the fixed clock, plus `NothingToPrint`, `DetailRow` and `SignatureLine`. Each route sets its own `@page`: A4 portrait, or landscape for the timetable and register.
  - **Receipt:** two A5 copies on one A4 (school and parent) with a cut line, particulars, amount in words, mode, reference, cashier and balance.
  - **Report card:** reuses the exam cell's `ReportCardSheet` (exported from `ReportCardDialog.tsx`, takes `className`). "Print run" renders the whole class, one card per page.
  - **Register:** the console tab and the print view share `registerGrid.ts` (`buildRegisterGrid`, `CODE`, `CELL`, `LEGEND`).
  - **Language:** a `print` namespace covers the parent- and staff-facing documents (receipt, payslip, timetable). The certificate, register and report card stay English as office documents, and amounts in words stay English.
  - **Transfer certificates** derive "date of admission" as `June <year>` from the admission number, since `Student` has no admission-date field.
- **Timestamps:** store actions stamp `TODAY_ISO` + `NOW_TIME`, never the real clock, so new items sort first and match the fixed day. (The old real-clock helper `nowTime` was removed.)
- **Writing data:** use store actions (`useDataStore.getState().addHomework(…)` or `useLiveData().addHomework(…)`). Any screen that shows mutable data calls `useLiveData()` once, so it re-renders when another screen writes. Writes reset on reload. Fees go through `payFees({ studentId, amount, mode })`: any amount up to the total due, oldest term first, one AY26 receipt per payment, and it updates the account, the payments list and `student.feeStatus`.
- **Session:** `useSession()` holds `currentRole`, `currentUser`, `selectedChildId` (parents), `activeModules`, `sidebarCollapsed`, `language` and `academicYear`, and exposes `signInAs(role)`, `selectChild`, `toggleSidebar` and the other setters.
  - `AppRole` = the five accent roles plus `'staff'` (non-teaching staff). `accentOf(role)` maps staff → the teacher accent.
  - **Modules:** switching a module off (Settings → Modules, which writes `activeModules`) hides it from every role's menu, and Parent Home's bus tile and panel follow the Operations module. `AppShell` redirects its built screens to the first visible menu item. With Fees off, the accountant lands on `/admin`.
  - **Language:** one setting, remembered per user in `languageByUser`. The user menu, Settings → Templates & languages and Ask AI's toggle all change it.
    - Read it with `useLang()` / `activeLanguage`.
    - `defaultLanguageFor` starts a parent in their guardian record's language.
    - `isConsoleRole` keeps admin and accountant in English.
  - Demo users: Parent = Suresh Sharma (gdn-suresh), Teacher = Priya Sharma (stf-priya), Principal = Meera Nair (stf-meera), Non-teaching staff = Mary Thomas (stf-mary, school nurse; reached from the "Also try" link on `/switch`), Admin = Ramesh Pai (stf-ramesh, office administrator), Accountant = Shalini Kamath (stf-shalini). Admissions counsellor: Divya Shetty (stf-divya).
- School-wide (`schoolStats`): 1,250 students · 75 teachers · student attendance today 94.5% · staff attendance 96% (72 of 75) · fee collected today ₹2,45,000 · this month ₹18,40,000 · outstanding ₹6,20,000 across 127 students · collection 89% · academic progress 72% vs expected 76%.
- **Principal:** Meera Nair.
- **Teachers:** Priya Sharma (Maths, class teacher of 10-A) · Ravi Kumar (Science) · Anitha Rao (English).
- **Parent login, the Sharma family:** father Suresh Sharma, mother Kavita Sharma. Children:
  - **Rahul Sharma**, 10-A, roll 12. Attendance 94%. Annual fee ₹60,000 (Tuition 40,000 · Transport 10,000 · Activities 5,000 · Exam 5,000), paid ₹40,000, ₹20,000 due on 15 Sep. Bus Route 3, Jayanagar, 7:42 AM.
  - **Ananya Sharma**, 6-B, roll 7, same bus, sibling discount ₹3,000 (annual ₹45,000: three terms of ₹15,000).
- **Fixture facts screens rely on:**
  - **Timetable:** 8 periods, 8:30 AM–3:30 PM, lunch 11:30–12:10 after period 4, Monday–Saturday. It is generated with no teacher clashes. Priya teaches Maths in 10-A, 9-B and 8-A (5 periods on Thursday).
  - **Attendance:** 60 school days of history, 1 Jul–9 Sep, about 6% absent, plus **today's morning register**. `markedAt` is 10-A 8:55, 9-B 8:50, 8-A 9:02 and 6-B 9:10. Rahul is present today and **Ananya is absent today**, which shows the parent's absent flow. Three 10-A students (`ABSENT_STREAK_IDS`) were absent on the last 3 days and are still absent today. They are chronic absentees (69–72%) and the only sample students below 75%. `attendancePct` includes today. Period registers (with `period` set) exist for Priya's P2 9-B (marked 9:20) and P3 8-A (10:05); her P6–P8 are still to mark. The morning register (no `period`) is separate.
    - **Daily view:** parent screens read `getDailyRecord` / `getDailyAttendance` / `getTodayAttendance`, which take the **latest register of the day** (highest period, else the morning one). So a student marked absent in a later period shows as absent to the parent.
    - Records carry `markedAt` and `markedBy` (staff id). Corrections to a submitted register are stored in `attendanceCorrections` (`recordAttendanceCorrection`: reason, number of changes, time = `NOW_TIME`).
    - 10-A roll 22 (Kiara Agarwal, `stu-10a-22`) is on approved leave today and tomorrow, so she starts as LV on 10-A registers.
    - **Console registers** (`/admin/attendance`):
      - A period register marked from the console starts from that day's morning register, so morning absences and leave carry over. The teacher's `MarkAttendance` does the same: morning absentees start as A and students on leave as LV.
      - Sections with no students on School OS (9-C, 3-B …) take a head count instead. Marking 9-C makes the dashboard show 31 of 32 marked.
      - Edits need a reason and are logged in the audit; `src/mock/data/attendanceConsole.ts` seeds 4 corrections.
  - **Homework and reports:** Rahul's latest homework is Maths "Exercise 4.2", due tomorrow (11 Sep). `progressReports` holds the monthly reports; the August report was published 9 Sep.
    - "Seen by N of 40 parents" comes from `homeworkSeenBy` in `src/mock/data/staffClass.ts` (`hw-1` is 31 of 40). `addHomework` stamps `TODAY_ISO` + `NOW_TIME`, so a new post sorts first everywhere. `Chapter.note` holds the teacher's optional progress note.
  - **Student leave:** `studentLeaves` in the store starts with two approved requests: Rahul (27 Aug, family function) and Kiara Agarwal, 10-A roll 22 (10–11 Sep, family wedding). There is also one pending request, `slv-3`: Rahul, 12 Aug, sick, applied by Kavita. Approving it on the teacher's Students → Requests tab turns that absence into approved leave on the parent calendar.
    - Parents add requests with `applyStudentLeave`. They start as `pending`, shown as "Waiting for class teacher".
    - The class teacher approves or declines with `setStudentLeaveStatus`.
    - On the parent calendar, an absence covered by an approved leave shows as approved leave (blue).
    - `getHoliday(iso)` names closed days: 15 Aug (Independence Day) plus calendar holidays.
  - **Homework done:** `homeworkDone` in the store holds `"studentId:homeworkId"` keys that parents ticked (`toggleHomeworkDone`). It lasts for the session.
  - **Report remarks:** `reportRemarks` has class-teacher remarks for Rahul and Ananya (July and August). Other students get a generic remark from `getReportRemark`.
  - **Inbox data:**
    - `messageThreads` holds one class-teacher thread per child: Rahul ↔ Priya Sharma, and Ananya ↔ Farah Siddiqui (this morning's fever note). Two more threads, from the parents of 10-A roll 5 and 9-B roll 8, are waiting on Priya's reply.
    - Messaging is allowed 9 AM–5 PM on school days (`MESSAGING_HOURS`, `canMessageNow`).
    - PTM on Sat 12 Sep runs 9:00–12:30 in 15-minute slots (`PTM`). Other parents' slots are in `ptmTakenSlots`; 10:30 AM is free with Priya Sharma.
    - Three `galleryAlbums`, whose photos are placeholders.
    - `parentQueries` holds Q-1021 (Transport, resolved) and Q-1024 (Fees, in progress).
    - The PTM circular (an-1) carries `PTM-schedule.pdf`.
    - Store actions: `sendMessage`, `bookPtmSlot` (once per child and event; returns false if the slot is taken), `raiseQuery` (numbered from Q-1025) and `replyToQuery`.
  - **Syllabus:** 10-A Maths has 20 chapters. Actual progress is 61% against 75% expected, and Quadratic Equations is 75% done (in progress). Priya also has 9-B Maths (12 chapters, last updated 4 Sep, 6 days ago) and 8-A Maths (13 chapters, updated 9 Sep). `SyllabusPlan.lastUpdated` is set by `updateChapter`.
  - **Exams:** in date order, June Class Test (published, out of 20, 22–27 Jun) → Unit Test 1 (published, out of 25) → Mid-term (marks entry; Mid-term Maths is complete for 6-B, a draft up to roll 32 for 10-A ("32 of 40 entered"), and blank for 9-B and 8-A; Social Science is blank). `src/mock/data/staffMarks.ts` has the publish dates (Class Test 3 Jul, Unit Test 1 28 Aug) and a seeded import sheet with errors on rolls 9 and 17.

    Exam cell (console):
    - A paper counts as Submitted when the teacher submitted it or all its marks are in, so the Mid-term opens at 17 of 24 papers.
    - `moderatePaper` locks the paper for the teacher, labelled "Moderated by the exam cell". A principal's approval reads "Approved by the principal".
    - The exam stays `marks_entry` until the admin runs `publishExam`. That dates the exam today, generates report cards for all 160 students, and shows the Mid-term to parents: Rahul gets 398/480, rank 4 of 29.
    - `src/mock/data/reportCards.ts` holds the terms and seeded co-scholastic grades.
    - Report-card attendance counts a half day as 0.5; Rahul has 57.5 of 61 days.
    - A new syllabus plan counts as updated today. The class test draws from its own random stream, so Unit Test 1 and Mid-term marks didn't change when it was added.
  - **Fees:** three terms per year: Term 1 (10 Jun), Term 2 (10 Jul), Term 3 (15 Sep). Rahul paid Term 1 on 10 Jun and Term 2 on 10 Jul.
    - About 25% of students have paid in full and 8% are overdue.
    - Receipts are numbered `AY26-0001` onwards (`nextReceiptNo` in `src/lib/fees.ts`).
    - A part-paid term keeps its status and records `paidAmount`; `instalmentRemaining(i)` gives what's left.
    - **Fees console** (`src/mock/data/fees.ts`):
      - Three pending concessions (Staff ward, Merit, Management ₹8,000) and one bounced cheque.
      - 12 past day closings.
      - Sibling rule: 10% of tuition, capped at ₹3,000.
    - Payment modes include `'dd'`. `Payment` has optional `channel`, `collectedBy`, `reference` and `remarks`.
    - Store actions:
      - `collectAtCounter`: continues the AY26 series and updates the parent portal.
      - `closeDay`: the counter is closed for the rest of the day.
      - `updateFeeHead` / `setFeeHeads` / `updateRouteFee`: apply to new accounts only.
      - `decideConcession`: approved amounts come off unpaid instalments, latest first.
      - `toggleConcessionRule`, `sendFeeReminders`.
    - Whole-school fee figures come from `getSchoolFeeStats()`: `schoolStats` / `feeCollections` plus this session's collections. The dashboard tiles, the 30-day line and Fees reports all move when a fee is collected. "Outstanding" means past the due date, so a Term 3 payment raises collected but not outstanding.
  - **Leave:** 7 requests, 2 pending (Ravi Kumar, Anitha Rao). Priya's CL on 18 Sep is approved. Balances come from each staff record (Priya: CL 8/12, SL 10/10, EL 11/15). `LeaveRequest.halfDay?` exists. A teacher's new request appears in the principal's approvals and bell.
  - **Payroll** (`src/mock/data/hr.ts`):
    - **Runs:** July and August are processed; September is to run (25 working days). Loss-of-pay days come from the attendance fixture (eight staff have them in September), skipping holidays. Six exceptions are flagged, including missing bank details for Prakash Naik and Neha Joshi, transport attendance not yet locked, and Kiran Kumar's ₹2,000 monthly loan repayment.
    - **Locking:** `lockPayroll` locks September at ₹20,96,823 net for the 36 fixture staff. Claims marked "pay in payroll" become paid on payday.
    - **Salary changes** take effect from 1 Oct only.
    - **Leave:** approvals (`decideLeave`) show on the teacher's Me tab and clear the principal's bell. They don't reduce balances, which are read from each staff record.
    - **Claims:** five other staff claims (CLM-0030 to CLM-0035) fill HR's queue.
    - **Holidays:** HR edits the holiday list (`saveHoliday` / `removeHoliday`), which drives working days and loss of pay. `getHoliday` reads the same list, so the attendance screens and HR agree.
    - **Other actions:** `updateClaim`, `markPayslipsGenerated`, `assignSalaryTemplate`, `scheduleSalaryChange`.
  - **Staff records** (`src/mock/data/staffRecords.ts`):
    - Profiles, documents and observations. `PERIOD_NORM` = 28 periods a week (Priya teaches 23).
    - `salaryFromTemplate(template, basic)` builds pay from HR's templates; TGT with ₹52,000 basic gives exactly Priya's pay. Basic pay stays on the staff record.
    - Add staff numbers new people from APS-T-026 and gives them a "New" pill.
    - Store collections: `extraStaff`, `newStaffIds`, `staffProfiles`, `staffDocumentFiles`, `staffObservations`, `staffAttendanceEntries`.
    - Store actions: `addStaff`, `addStaffDocumentFile`, `addStaffObservation`, `recordStaffAttendance` (today's entry also updates `staffToday`).
  - **Pay:** the `payslips` fixture covers July and August (`PAYSLIP_MONTHS`). September's payslip isn't on `/staff/me` until payday, 30 Sep. Priya's net is **₹75,600** (gross ₹79,600 − ₹4,000 deductions). Keep this figure everywhere (payroll included); the playbook's ₹33,500 is only an example.
  - **Staff Me data** (`src/mock/data/staffMe.ts`): leave entitlements, payslip months and paid dates, 7 student remarks, 3 claims (new ones from CLM-0037), (the old `ROLE_PERMISSIONS` moved into Settings' permission table). Store: `studentRemarks` + `addStudentRemark`, `claims` + `submitClaim`.
  - **Staff check-ins** for today live in the store (`staffToday`, with `checkIn` / `checkOut` at `NOW_TIME`). Priya checked in at 8:21 AM.
  - **Admissions** (`src/mock/data/admissions.ts`, optional pipeline fields on `Enquiry`, `ArchivedEnquiry`):
    - **Enquiries:** 25 open across the stages, plus 128 closed ones in the season totals. Three open cards have overdue follow-ups.
    - **Counsellors:** Divya Shetty and Ramesh Pai.
    - **Seats:** sections have 45 seats. RTE is 25% of seats in Classes 1–8. There are no LKG, UKG or Class 11 sections, so those enquiries show "No sections yet".
    - **Admitting:** `admitEnquiry` creates a student (APS-2026-1802 onwards, next roll in the section), a guardian (in `admittedGuardians`, which `getGuardian` checks) and a fee account. Mid-year admits pay the admission fee, the caution deposit and Term 3 only. The admitted student's profile is `/admin/students/:id`.
    - **Other changes:** `feeSetup` covers Classes 1–10. `addEnquiryNote` stamps `NOW_TIME`.
    - **Two different counts:** the dashboard funnel counts enquiries received this week, while the board shows open cards.
  - **Student records** (`src/mock/data/studentRecords.ts`):
    - **Fixtures:** office notes, health, documents, guardians' app installs, and certificate serials.
    - **Import sample:** 158 valid rows (the 10-B, 10-C, 9-A and 9-C sections not yet on School OS; Terms 1–2 count as paid before School OS) plus 2 error rows (38 and 113).
    - **Add student:** `buildAdmission` builds a new student, who gets a "New" pill (`newStudentIds`; admitted enquiries don't get one). It only offers classes with a fee structure. Terms already past due fall due on the admission date.
    - **Store collections:** `extraGuardians`, `guardianEdits`, `studentNotes` (office notes; teacher remarks stay in `studentRemarks`), `studentHealth`, `studentDocuments`, `attendanceAudit`, `certificatesIssued`.
    - **Store actions:** `addStudent`, `importStudents`, `updateStudent`, `updateGuardian`, `addStudentNote`, `updateStudentHealth`, `addStudentDocument`, `correctStudentAttendance`, `issueCertificate`.
    - **Guardians:** `getGuardian` resolves the fixture first, then admitted guardians, then console-added guardians, then applies edits.
    - **Below 75%:** `getStudentsBelow75()` (`ATTENDANCE_THRESHOLD` = 75) returns the three 10-A streak students (69%, 70%, 72%). The dashboard, principal People, the students list, Reports and Ask AI all show these 3 of the whole-school 18.
  - **Transport, library and gate** (fixtures in `src/mock/data/transport.ts`, `library.ts` and `gate.ts`):
    - **Routes:** six routes. Routes 5 (Bannerghatta Road, ₹12,000) and 6 (Whitefield, ₹14,000) start with no riders, because families only use Routes 1–4. Rahul and Ananya stay on Route 3 (Jayanagar, 7:42 AM).
    - **Route change:** charges the difference for the rest of the term and updates the fee account. Example: Teja Chowdary to Route 6 moves Transport from ₹10,000 to ₹11,300 and adds ₹1,300 to Term 3.
    - **Vehicle documents:** two are expired and three fall due within 25 days.
    - **Live view:** the fixed clock has the buses parked, so it replays this morning's run.
    - **Library:** 14-day loans with a ₹2-a-day fine. Rahul has a book 7 days overdue (₹14).
    - **Gate:** early exits go from request to class-teacher approval (recorded by the office) to pass to left. They don't write to attendance.
  - **Compliance** (`src/mock/data/compliance.ts`):
    - **Filings:** six, each with Complete / Check / Missing items and Fix links. Statutory filings use August 2026 while September is open.
    - **APAAR IDs:** 14 sample students have none (every 11th student from index 6, blanked after generation). 4 of them are in Class 10; Rahul and Ananya are unaffected.
    - **Chart colour:** Attendance charts use `SERIES_BLUE` from `chartColours.ts`, because the Attendance and Reports module colours fail the palette check as series.
    - **Two fee totals:** the Fee collection report totals 30 days (₹27,59,500), while the dashboard's ₹18,40,000 is September to date.
  - **Other fixtures:** 25 enquiries across all stages, 12 announcements, 10 calendar events (PTM Sat 12 Sep, Ganesh Chaturthi Mon 14 Sep, Unit Test 2 and fee due Tue 15 Sep, Dussehra holidays 19–24 Oct), and August 2026 payslips.

When a screen needs more data, add it to `src/mock` so that every screen agrees. Do not add it inline in the screen.

## Build progress

| Phase | Prompts | Status |
|---|---|---|
| 1 Foundation | 0–3 | Done |
| 2 Parent portal | 4–8 | Done |
| 3 Teacher portal | 9–13 | Done |
| 4 Principal portal | 14–16 | Done |
| 5 Console V1 | 17–23 | Done |
| 6 Console V1.5–V2 | 24–29 | Done |
| 7 Polish | 30–33 | Done |
| 8 Responsive | 34–35 | Done |

### Log
- **Prompt 0**: Vite + React + TS + Tailwind v4 scaffold, `@/` alias, shadcn `components.json`, fonts, `src/mock` (school, stats, people, Sharma family), `src/lib/format.ts`.
- **Prompt 1**: Design system. Tailwind tokens (neutrals, modules + tints, status, role accents, `bg-ai`, radius, heights), dynamic role accent (`data-role` + `useRoleAccent`), shadcn primitives mapped to the palette, extended format helpers, all 15 shared components in `src/components/app`, and `/styleguide` covering palette, typography, tokens, format checks and every component. Mock rates switched to fractions. The temporary foundation page was removed, and `*` now redirects to `/styleguide`.
- **Prompt 2**: Mock data layer and role switcher.
  - Typed fixtures in `src/mock/data`: 160 students, 299 guardians, 36 staff, 192 timetable slots, 9,600 attendance records, 1,920 marks, 335 payments and more.
  - Selectors in `src/mock/index.ts`.
  - zustand data store and a persisted session store in `src/store`.
  - `/switch` with five role cards, `UserMenu` (Switch role in dev), `RoleHome` placeholders for `/parent`, `/staff` and `/admin`, a `/debug` data check, and `public/logo.svg` (also the favicon).
  - `/` now redirects to `/switch`.
  - The Prompt 0 mock files (`people.ts`, `school.ts`) were replaced, and the styleguide stories now read the new selectors.
- **Prompt 3**: App shell (`src/components/shell`).
  - One `AppShell` configured per role from `nav.ts`, with menus for parent, teacher, principal, non-teaching staff, admin and accountant.
  - Parent child switcher, collapsible rail, top bar with year select, global search, notifications and user menu (language selector), and menu items that hide when their module is off.
  - `PlaceholderPage` for every menu path.
  - Added the non-teaching staff role (Mary Thomas) and the session preferences.
  - `RoleHome.tsx` was removed.
- **Prompt 4**: Parent Home (`/parent`) for the selected child, in a 40/60 layout.
  - Left column: child card, three compact tiles (attendance → Attendance, fees → Fees, bus → `BusPanel`), the finance-green pay button (becomes "All fees paid" when nothing is due), and the 7-day "This week" strip → `/parent/inbox?tab=calendar&date=`.
  - Right column: the Today feed (attendance, latest homework, latest notice, new report), with an "Apply leave" action when the child is absent, and a Latest marks table with CBSE grades.
  - Data added: today's register, `studentLeaves` + `applyStudentLeave`, `progressReports`, `Subject.shortName`, a `Textarea` primitive and `StatTileLight compact`.
- **Prompt 5**: Parent Attendance (`/parent/attendance`): calendar 60%, summary 40%.
  - **Calendar:** Monday-first month grid, April to the current month, with `?month=YYYY-MM` in the URL. Status dots, hover tooltip, click popover (reason, or "Add a reason" for an unexplained absence), a legend, and an empty-month EmptyState.
  - **Summary:** four month tiles, the month percentage with a status pill (≥90 good, 75–90 warn, <75 bad) and the term percentage, an "Apply leave" button, and "Recent absences" (clicking one jumps to its month).
  - **Leave requests list:** newest first.
  - `ApplyLeavePanel` now matches this prompt: reasons Sick / Family function / Travel / Other, "Submit request" → toast "Leave requested".
  - Added `SectionCard`, `formatMonthYear`, `getHoliday`, `setStudentLeaveStatus` and the seeded approved leave.
- **Prompt 6**: Parent Learning (`/parent/learning`), with tabs kept in `?tab=`.
  - **Homework:** MasterDetail grouped by posting day, filters All / Due tomorrow / Has attachment, a "Done" checkbox with strike-through (store, session-long), and a detail pane with an attachment preview dialog.
  - **Timetable:** Mon–Sat × 8 grid with a lunch row, today's column highlighted, "Now" on period 4, and Print → `/print/timetable/:sectionId` (placeholder).
  - **Marks:** exam select (Mid-term → "Results not published yet"), a DataTable with grade pills, class average, comparison bars and a totals/percentage/rank footer, and a recharts progress line with a table view.
  - **Reports:** MasterDetail of monthly reports with teacher remarks and "Download PDF" → toast.
  - Added `NOW_TIME`, the June Class Test, `reportRemarks`, `homeworkDone`, the learning selectors and the DataTable `footerRow` / `pagination` / `controls` props.
- **Prompt 7**: Parent Fees (`/parent/fees`): left 55%, right 45%.
  - **Summary:** annual / paid / due, a finance-green progress bar, and "Next due" with a warn pill within 7 days or bad when overdue, plus a Pay button.
  - **Instalments:** paid rows offer "Download receipt" → toast and "View" → `/print/receipt/:id`; due rows offer "Pay now".
  - **Fee structure** (collapsible): concession rows in finance green.
  - **Payment history:** a DataTable with download and view actions.
  - **Pay flow:** `PayFeesDialog`, three steps, part payments allowed.
  - **Data changes:** instalments renamed Term 1–3 (10 Jun / 10 Jul / 15 Sep); receipts now `AY26-0001`; the sibling discount is now ₹3,000 (Ananya ₹45,000); the Term 3 notice and calendar event were renamed.
  - Added `payFees`, `getPayments`, `src/lib/fees.ts`, and `paidAmount` / `time` fields.
- **Prompt 8**: Parent Inbox (`/parent/inbox`), with tabs kept in `?tab=`.
  - **Circulars:** MasterDetail with unread dots. Opening one marks it read (store), which lowers the tab, sidebar and bell counts. Attachments open in `AttachmentPreview`.
  - **Messages:** one thread per child with the class teacher, chat bubbles with date separators, the messaging-hours note, and a composer (Enter sends).
  - **Calendar:** month grid plus agenda using `EVENT_STYLE`. PTM "Book a slot" opens a SidePanel of 15-minute slots; a child can book once, taken slots are disabled, and the grid and agenda show the booked time.
  - **Gallery:** album cards, a photo grid, and a lightbox with ← / →.
  - **My queries:** "Raise a query" SidePanel, a ticket DataTable, and a thread SidePanel with replies.
  - Parent Home's week-strip dots now use `EVENT_STYLE`, so holidays show grey.
- **Prompt 9**: Teacher Today (`/staff` for the teacher role): left 25%, centre 50%, right 25%.
  - **Left:** a time-aware greeting; a check-in card (Check in → "Checked in · Inside school" → Check out, stored in the store); four quick-stat tiles (classes, students, syllabus with a "% behind" pill, pending marks).
  - **Centre:** a timeline of all 8 periods and lunch from `getTodayPeriods`. The current period has a "Now" pill and a teal left border, past periods are muted, and free periods are quiet rows. Each class has Mark attendance (or an "Attendance marked · x/y" pill that opens the register), Update syllabus and Post homework, each deep-linking with the class preselected.
  - **Right:** Reminders computed from the store (unmarked started periods, stale syllabus, waiting parent messages, upcoming approved leave) and "This week".
  - **Data:** the clock moved to 1:10 PM, and I added period registers, Priya's 9-B and 8-A plans, two waiting parent threads, her 8:21 check-in, and her approved leave for 18 Sep.
- **Prompt 10**: Attendance marking and history.
  - **Mark** (`/staff/attendance/mark/:sectionId?period=n`): header "10-A · Maths · Period 6" with the date, time and a live Present / Absent / Late count (plus Half day and Leave when non-zero). Toolbar with name/roll search, "Mark all present" (keeps approved leave) and a legend; a keyboard hint below it.
  - **Rows:** roll, avatar + name, and a P / A / L / HD / LV segmented control. Everyone starts Present (green tint); absent tints red, late amber, leave blue. Students with an approved leave for the day start as LV with a note icon (tooltip gives the reason).
  - **Keyboard:** the first row is focused on open; ↑ / ↓ move, P A L H V set the status, Enter goes to the next row. The status buttons are out of the tab order, so keyboard users stay on rows.
  - **Submit:** sticky footer "Submit attendance (40)" → Dialog listing absentees (and late/leave counts) → Submit → toast "Attendance marked · Parents of N absent students notified" → back to Today, whose period card shows the "Attendance marked · x/y" pill.
  - **Submitted registers** open read-only with "Submitted by … at …". Edit (today only) asks for a reason (Marked wrongly / Student arrived late / Other), then Save changes records a correction; notes "Corrected by Priya Sharma at 1:10 PM · reason · N changes" show under the header. Past registers are read-only.
  - **History** (`/staff/attendance`): "My classes" is a DataTable of the last 30 school days × Priya's sections (morning and period registers) with "38/40 · 2 absent", late count and marked time, a class filter and a "With absences" toggle; a row opens the read-only register. "My attendance" is a month calendar (Jul–Sep) of her check-ins with present / late / leave / absent dots, time tooltips, a "N of M days · X%" summary and her leave balance.
  - **Parent consistency:** Parent Home, the attendance calendar and the attendance summary use the daily view, so a period absence reaches the parent ("Marked absent", "Period 6 register · Priya Sharma").
  - **Data:** `markedBy` on records, `attendanceCorrections` + `recordAttendanceCorrection`, Kiara Agarwal's approved leave, and the register selectors listed above. `MarkAttendancePlaceholder` was removed.
- **Prompt 11** (staff track): Teacher Class (`/staff/class`). A class-subject selector ("10-A Maths", "9-B Maths", "8-A Maths") above Syllabus | Homework tabs, with everything in the URL.
  - **Syllabus (65/35):** a chapter table with target dates and Overdue labels. A row opens "Update progress" (slider in steps of 5, status derived from the value, optional note) → "Progress saved"; in-progress rows also get "Mark completed". The right side has a progress ring with a gap pill ("14% behind") and an expected-vs-actual chart (violet actual, dashed HR-orange expected, palette-checked) with a table view.
  - **Homework:** a table with "Seen by N of 40 parents"; "Post homework" opens a SidePanel (subject prefilled, due tomorrow, mock "Attach file" chip) → "Homework posted", and the post appears first for the class's parents.
  - Principal and non-teaching staff still see the placeholder.
- **Prompt 17** (console track): Admin Dashboard (`/admin`).
  - Six tinted whole-school tiles, each opening its module.
  - "Attendance by class": all 32 sections, unmarked ones first on a red tint with "Mark now", and a whole-school footer.
  - "Needs attention": five alerts from `getAttentionAlerts()`.
  - A 30-day fee-collection line in Finance green, with a weekly table.
  - "Syllabus behind schedule", recent circulars, and the admissions funnel (only when Admissions is on).
  - A Quick actions menu and a "Setup 5 of 7 complete · Continue" banner.
  - The accountant sees the same page, with links limited to their menu.
- **Prompt 24** (ops track): Fees console (`/admin/fees`), six tabs:
  - **Counter:** student autocomplete, account + ledger, and a collect form (Cash / Cheque / DD / UPI at counter / Card, with a reference for non-cash). It ends in a receipt dialog: Print → `/print/receipt/:id`, WhatsApp → toast.
  - **Structure:** inline-edit heads, the instalment plan, "Copy from previous year", route fees and one-time heads.
  - **Concessions:** rules with switches, an approval queue that updates the account, and a register.
  - **Defaulters:** filters, bulk reminders with a cost estimate, and Export.
  - **Reports:** line, bar and donut charts, each with a table, plus cheque status and a Tally export.
  - **Day-end:** totals by mode, expected cash, "Close day" with a deposit slip, and past closings.
  - Checked end to end: collecting Rahul's Term 3 marks it paid in the parent portal, receipts continue AY26-0335 → 0336 → 0337, and Day-end matches the counter.
- **Prompt 12** (staff track): Teacher marks entry (`/staff/class/marks`).
  - An exam selector (published exams are read-only), the class-subject selector, and a summary strip: max marks, date, "32 of 40 entered" with a bar, and the class average.
  - The entry table has marks out of max, an Absent checkbox, % and a CBSE grade pill. Invalid marks show a red border and an inline message, and block Submit ("Fix 2 marks first").
  - Keyboard: Enter / ↓ next row, ↑ back, Tab to Absent. Pasting a column fills rows, and "AB" marks absent. "Continue from roll 33" jumps to the first blank.
  - "Import from Excel" is a two-step preview that flags bad rows, then "Import valid rows (38)". "Submit for moderation" shows a stats confirm, then locks the class-subject → "Marks submitted", and Today's pending-marks tile updates.
  - The parent Marks tab still lists only published exams.
- **Prompt 13** (staff track): Teacher Students and Me.
  - `/staff/students` is a list-detail of the teacher's classes: search, attendance pills, and icons for waiting parent messages and leave requests.
  - The profile has guardian cards (Call, WhatsApp) and three tabs:
    - Overview: month attendance with a mini calendar, latest marks, homework done, and "Fee details are visible to the office".
    - Remarks: "Add remark", with a category and "Share with parent".
    - Requests: approve or reject a parent's leave request.
  - `/staff/me` has a profile card and four tabs:
    - Leave: balance tiles, and "Apply leave" with a half-day option.
    - Payslips: Aug and Jul, a breakdown, Download, and Print → `/print/payslip/:id`.
    - Claims: "Submit reimbursement" with a receipt chip.
    - Timetable: the teacher's weekly grid.
  - Checked: approving Rahul's 12 Aug request shows approved leave (blue) on the parent calendar. A new teacher leave appears in the principal's bell. Payslip totals add up.
- **Prompt 25** (ops track): Admissions CRM (`/admin/admissions`).
  - **Pipeline:** a Kanban from New to Admitted, with a collapsed Lost column. Drag and drop saves the stage; dropping on Admitted opens Admit, and dropping on Lost asks for a reason. Column counts, a season total, and `?stage=` highlighting.
  - **Enquiry panel:** Call and WhatsApp, the counsellor, a stage stepper, follow-up scheduling, WhatsApp templates, a documents checklist, the test slot and result, a notes timeline, and Mark lost / Reopen.
  - **Admit dialog:** section and seats left, date of birth and gender, bus route and stop, concessions, remaining-year fees, and "Create parent login". It creates the student, guardian and fee account.
  - **Other tabs:** Enquiries (table + New enquiry), Seats (whole-school matrix with an RTE column), and Analytics (funnel, sources, counsellors, lost reasons and weekly trend, each with a table).
  - Checked: drag saves the stage, admitting makes a real student (search and the fee counter find her, and the seat total becomes 1,251), overdue follow-ups show red, and column counts stay correct.
- **Prompt 14** (staff track): Principal Today (`/staff` for the principal).
  - A greeting and Quick actions: Send circular → a panel that posts through `addAnnouncement`; Approve leave → focuses the approvals; Ask AI → `/staff/ask`.
  - Four solid `schoolStats` tiles, each opening People, Money or Academics with its filter.
  - "Needs your attention" shows the five `getAttentionAlerts()` alerts, mapped to principal routes.
  - "Waiting for you" has leave, exams in moderation, claims and submitted marks, each with Approve / Reject.
  - An Ask AI box (the gradient border) where Enter goes to `/staff/ask?q=…`, with three suggestion chips.
  - Checked: every tile and alert links with its filter, approving both pending leaves clears the block, and Priya's new leave appears.
  - Academics / People / Money / Ask AI are placeholders until Prompts 15–16.
- **Prompt 18** (console track): Students console.
  - **List** (`/admin/students`): filters (class, section, fees, below-75% toggle, transport, name/phone search), sorting, and a bulk bar (Send message (n), Generate certificates, Export selected).
  - **Add student:** a wide 4-step panel with validation; the new student lands at the top with a "New" pill.
  - **Import:** 3 steps (158 valid, 2 errors) → Import 158.
  - **Profile** (`/admin/students/:id`): a header band and 9 tabs; certificates get serials and print at `/print/certificate/:id`.
  - Checked: filters and sort on 160 rows, all tabs for Rahul, and add and import persisting (160 → 161 → 319). A student admitted from Admissions (Aarohi, 1-A roll 41) appears and opens.
- **Prompt 26** (ops track): HR and payroll (`/admin/hr`), six tabs:
  - **Leave:** an approval queue with notes, a who's-away calendar, the policy, and balances for all 36 staff; names link to `/admin/staff/:id`.
  - **Payroll run:** September has loss of pay from attendance and six flagged exceptions. Preview → Approve and lock → Generate payslips → bank sheet → Tally export.
  - **Salary structures:** templates, a component editor (changes from 1 Oct), and assignment.
  - **Claims:** approve, then pay in payroll or separately.
  - **Statutory:** EPF, ESI, PT, TDS and Form 16.
  - **Holidays:** the editable 2026-27 list.
  - Checked: all 36 rows add up and the locked total is ₹20,96,823, Priya's payslip is ₹75,600 in both portals, and leave approvals carry across portals. The admissions funnel labels now read "Received this week" vs "N open in New".
- **Prompt 15** (staff track): Principal Academics, People and Money. Every Principal Today tile and alert lands pre-filtered.
  - **Academics:** a Syllabus table sorted by gap, with All / Behind schedule / Not updated this week chips. A row opens its chapters read-only, with "Nudge teacher". Exam status cards; published exams show class averages, top 3 per class, and a subject-average chart with a table.
  - **People:** Students (All / Below 75% / Absent today / Fee pending; a row opens the read-only profile with fees visible) and Staff (check-in today, attendance bands, leave balance, periods per week, and leave Approve / Reject).
  - **Money:** four tiles, an overdue-by-class chart, this month's expenses, the top defaulters, and "Send reminders to all pending".
  - "Below 75%" currently shows the 18 lowest-attendance students with a note (no sample student is below 75%). That is a Prompt 30 follow-up.
- **Prompt 19** (console track): Staff console.
  - `/admin/staff` directory: department / type / status / search filters, subject and section chips, attendance, leave left, "On leave today", Export, and Add staff (`?add=1`; three validated steps, with the salary from an HR template).
  - `/admin/staff/:id` profile, seven tabs:
    - Overview.
    - Documents: masked PAN, Aadhaar and bank details, plus upload.
    - Attendance: month grid with check-in times, source and manual entry.
    - Leave: balances and approvals.
    - Timetable: weekly grid, periods against the norm of 28.
    - Payroll: structure and payslips.
    - Appraisal.
  - Checked: Priya's sections and her 23 periods, pay ₹75,600 matching her August payslip, Add staff persisting (APS-T-026, 37 people), and a template change showing in HR.
- **Prompt 16** (staff track): Ask AI (`/staff/ask`, principal only).
  - A chat with typing dots and "New chat". Answer cards show text, a table or bar list, a link to the matching principal screen, and a sources line.
  - The mic and language toggle are UI only (toast). A right rail has recent and suggested questions.
  - `askCopilot` matches by keyword and answers from the live selectors, so every figure agrees with the other screens. Unknown questions get a fallback with chips, and `?q=` from Principal Today works.
- **Prompt 27** (ops track): Transport, library and gate.
  - **Transport** (`/admin/transport`): a table of 6 routes, with each route's stops and riders shown by stop. An Assign panel previews the fee change, and the change reaches the fees counter. Vehicles are flagged for document expiry. A live map placeholder replays this morning's run every 5 s. Alert settings and an alert log.
  - **Library** (`/admin/library`): the catalogue, an issue desk (look up by admission number, 14-day due), returns with fines, and an overdue list with bulk reminders.
  - **Gate** (`/admin/gate`): pickup persons, early-exit passes, and a visitor check-in and check-out log.
  - Checked: the fee preview and the account update, fine maths on every overdue row, and expiry flags that follow the dates.
- **Prompt 20** (console track): Attendance register (`/admin/attendance`).
  - **Today:** school %, "Sections marked x of y" (clicking it filters to unmarked), and absentees with "Notify parents again". Cards for the sample sections, plus compact red "Not marked" cards for the rest of the school.
  - **Marking:** "Mark now" opens a wide register panel that reuses the teacher's marking control and `saveAttendance`. Edits need a reason and are logged.
  - **Monthly register:** P/A/L/H/HD/LV codes with Sundays shaded, totals, a daily footer, and a sticky header and first column. Export PDF → `/print/register/:sectionId/:month`; Excel → toast.
  - **Corrections:** an audit table with filters.
  - **Staff:** check-ins with source and late pills, "Sync from device", and manual entry.
  - Checked: a console-marked 10-A Period 6 shows on Teacher Today ("Attendance marked · 38/40") and Parent Home ("Period 6 register · Ramesh Pai"); Rahul's months match the mock; `?filter=unmarked` shows 3-B and 9-C.
- **Prompt 28** (ops track): Reports and compliance.
  - **Library** (`/admin/reports`): 12 module-coloured report cards; a card says "Emailed weekly" once scheduled.
  - **Viewer** (`/admin/reports/:id`): filters that follow the URL, a table with a totals row, and a chart where it helps. Excel and PDF exports are toasts. "Schedule email" opens a SidePanel that saves to the store.
  - **Compliance tab:** six filings. Each opens a checklist dialog with Fix links; "Generate" shows a progress bar, then "File ready".
  - Checked: all 12 reports open with data that matches its source screen (attendance 1,110 / 1,175 = 94.5%, strength 1,250, payroll 36, funnel 48 admitted, library 12 overdue / ₹218). Every Fix link lands correctly.
- **Prompt 22** (staff track): Console Academics and Exams.
  - **Academics:** a plan list with Behind / Not updated this week filters. A plan page has inline chapter edits, Recalculate expected (after a confirm) and Nudge teacher. Create plan: class-subject-teacher → term → paste chapters → spread dates → preview; duplicates are blocked.
  - **Exams:** a list and Create exam. The exam page has a status matrix; moderation with editable marks and "Fill blanks from marks sheet" (its rows 9 and 17 must be fixed first); Approve all; Publish behind a confirm; a report-card preview with Print run; and Analysis (averages, grade histogram, top 10, 10+ point drops).
  - Checked: creating a plan works, and moderation → publish reaches Rahul's parent and the principal's Academics while Priya's paper stays locked. Report cards show real data, and the dashboard's behind (3) and stale (4) links match their alerts.
- **Prompt 29** (ops track): Settings, modules, roles, integrations and the setup wizard.
  - **Settings** (`/admin/settings`):
    - School profile edits the school data the top bar shows.
    - Modules: switches with "Active: N of 10".
    - Roles & permissions: 6 roles × 10 modules (View / Edit / Approve), plus field flags.
    - Users: role changes and invites.
    - Integrations: seven mocked cards.
    - Templates & languages → `/admin/communication?tab=templates`.
    - Audit log with filters, and Data (export, backups, DPDP consent, retention).
  - **Setup wizard** (`/admin/setup`): opens at step 6 of 7, then a go-live checklist, Go live and a success page.
  - Checked: Fees off hides it from every sidebar and redirects its pages. The wizard runs end to end and clears the dashboard banner. The audit log records every change. `canViewFees` follows the teacher flag.
- **Prompt 21** (console track): Timetable builder and substitutions (`/admin/timetable`).
  - **Class timetable:** a week grid where clicking a cell sets subject and teacher. A clash shows "Clash: teaching 9-B" and blocks Save unless you Swap. Also a workload rail against the norm of 28, Auto-fill gaps, Copy to section, and Print (→ `/print/timetable/:sectionId`).
  - **Teacher timetable:** free periods in green, and cover shown as "Sub for …".
  - **Substitutions:** who's away today (approved leave plus absent check-ins, with a quick "A teacher called in sick?" control), free teachers per period with Assign, and Notify teachers.
  - **Settings:** periods per day, timings with validation, lunch, working days, and the subject-teacher map.
  - Checked: clash detection, a clash-free Auto-fill, and a substitute (Priya covering 10-A P5 Science for an absent Ravi) showing in the grid and on Priya's Teacher Today.
- **Prompt 23** (staff track): Console Communication (`/admin/communication`), six tabs:
  - **Compose:** form + preview, variable chips, one attachment, audiences (all parents / all staff / class / section / route / custom), and live recipient and cost lines. Preview in EN / हि / ಕ; schedule or send after a confirm.
  - **Sent:** animated delivered / read counters, recipients, "Resend to failed".
  - **Templates:** six templates in three languages; edit or start a circular from one.
  - **Calendar:** month view, Add event (optionally notifying parents), and holiday import from HR's list.
  - **PTM:** teacher × slot grid with booked families, Create PTM, Send invites.
  - **Queries:** 24 h / 48 h response pills, thread, reply, status and assignee.
  - Checked: a Class 10 circular arrives unread in Rahul's inbox and raises the tab, sidebar and bell counts. The cost follows the audience. Suresh's 10:30 AM booking with Priya shows as booked. School replies and "Resolved" reach the parent. A new event shows on the parent calendar and week strip. The dashboard and Settings deep links work.
- **Prompt 30** (polish): States, consistency and accessibility pass.
  - **Loading and errors:** `PageSkeleton` on first open and an `ErrorBoundary` per page and at the root.
  - **Empty states:** search empties echo the query with "Clear filters", and empty tables get a real action.
  - **Validation:** 11 validation toasts became inline field messages.
  - **Toasts:** about 20 now reuse their button's verb.
  - **Formatting:** hard-coded money and dates now go through the mock data and format helpers.
  - **Accessibility:** sr-only labels wherever colour was the only signal. There is no horizontal scroll at 1280 or 1440 px on any route for any role.
  - **Follow-ups:** the whole list in `docs/parallel-tracks.md` is done:
    - one below-75% list over three real chronic absentees
    - live whole-school fee figures
    - one holiday source
    - morning absences carried into period registers
    - live-timetable readers, and HR using `getAllStaff()`
    - the principal's circular and publish going through the shared actions
    - the compliance Fix link, the late-marked alert wording, "Sub for" tags, and term wording on report cards
    - per-event PTM booking
    - chart tokens and one grade helper
    - the accountant view, the salary-visibility flag, and audit wiring
    - bell timings marked builder-only
  - **Checked in code only:** the holiday source, the principal's publish, and the report-card wording.
- **Prompt 31** (polish): Language switcher (English, Hindi, Kannada).
  - **Coverage:** 1,365 translation keys in 11 namespaces cover every parent and staff screen; the console stays English.
  - **Switching:** instant, from one per-user setting.
  - **Dates and money:** month and day names translate; ₹ and lakh grouping don't change.
  - **Circulars:** "Translate" / "Show original" on template-based circulars.
  - **Close buttons:** panels and dialogs draw their own close button, so its label can be translated (same Radix behaviour).
  - **`/i18n` checker:** reports 0 missing keys in Hindi and Kannada, and 0 untranslated source strings.
  - **Checked:** all 12 parent pages in Kannada have no overflow or clipping at 1280 px; the teacher's screens were checked in Hindi and the principal's in Kannada.
  - **Left as-is:** fee heads stay English as data. Ask AI answers and mock-generated bell titles are still English (a Prompt 33 follow-up).
- **Prompt 32** (polish): Print and PDF views. Six real print pages replace `PrintPlaceholder`, which is deleted, keeping every existing link path.
  - **Shared shell:** letterhead from Settings, a screen-only toolbar, and per-route A4 page setup.
  - **Documents:** receipt (two A5 copies), payslip, class timetable, attendance register, certificate, and report card with a whole-class print run (40 sheets, 40 page breaks).
  - **One source of truth:** the register grid and the report-card sheet are shared with their console screens, so a print always matches the screen.
  - **Checked:** every route loads with real ids, the toolbar and app shell are hidden when printing, and `/i18n` still reports 0 missing keys. Chrome's own print dialog can't be automated, so the print CSS was checked structurally.
- **Prompt 33** (polish): Demo readiness and QA.
  - **Removed:** `/debug` and its switcher link. `/switch` and "Switch role" are now dev-only (`isDevMode()`, `?dev=1`).
  - **Translation gaps closed:** bell titles translate; Ask AI says its answers are English for now; circulars composed from a template carry their template, so parents get "Translate".
  - **Fixed:** Parent Home's bus tile follows the Operations module.
  - **README:** how to run, the six demo users, `?dev=1`, pre-demo notes, the five demo scripts, and the Hindi/Kannada review flag.
  - **Demo walk-throughs:** 1 (parent), 3 (parent + principal) and 4 (office) pass in full. Demo 2 passes except keyboard-only marking, and Demo 5 except the admissions drag to Admitted.
  - **Needs a person:** admissions drag-and-drop, keyboard-only attendance, Radix reason/select paths, and Chrome's print dialog can't be driven by automation. The non-teaching staff Today is still the shared placeholder.
- **Prompt 34** (responsive): Parent and staff portals on phones.
  - **Shell:** sidebar hidden below `md` (rail on tablets), new `BottomTabs`, compact `TopBar` keeping the parent's child switcher, 16px padding below `lg`.
  - **Patterns:** bottom-sheet `SidePanel`, full-screen `Dialog`, list → detail `MasterDetail`, card-list `DataTable` (`mobileCard`), side-scrolling tabs, and tap-to-cycle attendance marking.
  - **Touch:** 48px controls below `md`, 40px hit areas for small buttons, tooltips on tap, safe-area insets on sticky bars.
  - **PWA:** manifest, maskable icon, app-shell service worker (production only), theme colour, and "Install app".
  - **Checked:** no horizontal scroll on any parent or staff route at 360 and 390px; 1280 and 1440 unchanged; `/i18n` still 0 missing of 1,432 keys.
  - **Unverified:** real touch gestures, the service worker and the install prompt (they need a production build on HTTPS). Chrome clamps window width, so widths were checked in a same-origin iframe harness.
- **Prompt 35** (responsive): Admin console on tablets. This completes the playbook (Prompts 0–35).
  - **Shell:** the rail covers 768–1023; below 768 a menu button opens the sidebar as a drawer. `SidebarNav` is shared by both, and console roles get no bottom tabs.
  - **Tables:** console tables stay tables, scrolling sideways with a sticky first column; tablets open with 4 key columns and the Columns menu restores the rest.
  - **Layout:** 51 console grids stack below `lg`; dashboard tiles 2 → 3 → 6; the admissions Kanban scroll-snaps.
  - **`BestOnLarger`:** a phone-only notice on the timetable builder and payroll run.
  - **Checked:** nothing breaks at 1024×768, 820×1180 or 768×1024, no console page scrolls horizontally, and 1280/1440 are unchanged (all 9 student columns, six tiles in a row).
  - **Unverified:** real touch gestures (Kanban swipe, drag-to-admit, press-and-hold), iPad Safari, and the five demo scripts as continuous tablet runs. Widths were measured in a same-origin iframe harness, since Chrome clamps window width.
- **User updates, Dec 2026** (`updates.pdf`): four changes after first use on staging.
  - **Counts:** `FilterBar` takes `summary`; Students, Staff and Academics show `resultCount()` ("40 of 160 students") under the filters, always.
  - **Academics:** `/admin/academics` lists class-sections; one opens to all its subjects, and the picked subject shows finished / expected / still to teach (`ClassSyllabusCard`, rules in `src/data/learning/classGroups.ts`). Subjects with no plan offer "Create plan" prefilled.
  - **Write with AI:** Compose's box fills the title and message (`shared/circular-draft.ts`, `server/src/ai`, `POST /circulars/draft`); it never sends. an OpenAI model on Bedrock, on where Terraform's `ai_model` is set (staging: gpt-oss-120b in Mumbai, Dec 2026; the user wants GPT-5.4 once AWS allows its Marketplace agreement, which needs only another `ai_model`); until then only the demo school has it, with labelled sample wording.
  - **Menus by role:** Settings → Modules has a toggle per role per module (`shared/menus.ts`, `schools.settings.menus`, `PUT /settings/menus`). Giving a menu gives View too; taking it away leaves the permission table. Office pages can go to the principal, accountant and counsellor; teachers, parents and non-teaching staff keep their own pages only. Read menus through `useVisibleNav(role)`.
