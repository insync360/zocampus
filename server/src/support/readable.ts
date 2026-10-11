// What a support view may read (Prompt 33, BILL-5): this list, and nothing else. A route that isn't here answers a
// support view with 403 support_not_allowed, whatever its permission says; a new route is therefore closed to support
// until someone adds it here on purpose (support-readable.test.ts pins the list and checks every entry is a real GET
// route gated by a view action or by sign-in).
//
// Left out on purpose:
//   - anything that writes (no POST, PUT, PATCH or DELETE is ever allowed);
//   - files and exports: document, attachment and bill download links, report and Tally exports, import sheets;
//   - the most private records: a student's documents, health record and office notes, staff documents, private
//     messages between parents and teachers, parents' queries, the leave request lists, unpaid leave (pay). Where a
//     route on the list carries free text or a payment detail beside what it is for (a leave reason on a register, a
//     cheque reference on a receipt), the mask every answer passes through hides it (src/support/mask.ts);
//   - secrets and anything near them: the payment gateway's settings, online-payment config and reconciliation (a
//     view can't see the gateway account, so that page would say there is none), push config, users and invites;
//   - pay (Prompt 29): salary structures, payroll runs, payslips, bank accounts (and their audited "reveal"), loans
//     and the bank transfer sheet. Nothing under /payroll is ever readable, and the database shows a support view no
//     row of those tables (migration 0031);
//   - "my own" pages (a support view is nobody at the school): notifications, my leave, my claims, my timetable.
export const SUPPORT_READABLE: ReadonlySet<string> = new Set(
  [
    // Who is looking and at which school; the school's state and banners.
    '/me',
    '/school',
    '/notices',
    '/calendar',
    // Settings, read-only: the profile, the setup steps, the permission table, the handover checklist, the audit log.
    '/settings/profile',
    '/setup',
    '/settings/permissions',
    '/handover',
    '/audit',
    // People.
    '/sections',
    '/sections/:id/students',
    '/students',
    '/students/:id',
    '/staff',
    '/staff/:id',
    // Attendance and the timetable.
    '/attendance/registers/open',
    '/attendance/registers',
    '/attendance/registers/:id',
    '/attendance/overview',
    '/attendance/sections/:id/month',
    '/attendance/students/:id/days',
    '/attendance/corrections',
    '/attendance/staff-days',
    '/timetable',
    '/timetable/sections/:id',
    '/timetable/teachers/:id',
    '/timetable/substitutions',
    '/timetable/free-teachers',
    // Communication: what the school sent, never private conversations.
    '/circulars',
    '/circulars/:id',
    '/templates',
    // Academics.
    '/homework',
    '/syllabus/plans',
    '/syllabus/plans/:id',
    '/exams',
    '/exam-papers/:id/marks',
    '/students/:id/results',
    '/exams/:id/report-cards',
    '/exams/:id/analysis',
    // Fees: setup, accounts, receipts, the day's close and the reports on screen.
    '/fees/setup',
    '/fees/accounts/:studentId',
    '/fees/receipts/:id',
    '/fees/day-end',
    '/fees/day-closings',
    '/fees/concessions',
    '/fees/late-fee-rule',
    '/fees/refunds',
    '/fees/summary',
    '/fees/defaulters',
    '/fees/reports/collections',
    '/fees/reports/outstanding',
    '/fees/reports/concessions',
    '/fees/reports/cancelled-receipts',
    '/fees/reports/cheques',
    '/fees/reports/refunds',
    // Dashboards and reports on screen.
    '/dashboard/school',
    '/dashboard/students',
    '/dashboard/staff',
    '/reports/below-threshold',
    '/reports/data-gaps',
    '/compliance',
    // HR: who is away, balances, the holiday list, claims (never pay).
    '/hr/leave/balances',
    '/hr/leave/away',
    '/hr/holidays',
    '/hr/claims',
  ].map((path) => `GET /api/v1${path}`),
)

/**
 * The public routes a support view's browser calls: which school this address is (the app asks before anything else).
 * It returns the school's name and subdomain, which the view was granted anyway, so it is not written to the audit log.
 */
export const SUPPORT_PUBLIC: ReadonlySet<string> = new Set(['GET /api/v1/auth/school'])

/** Whether a support view may read this route (`routePath` is the registered pattern, e.g. /api/v1/students/:id). */
export function supportReadable(method: string, routePath: string): boolean {
  return SUPPORT_READABLE.has(`${method} ${routePath}`)
}
