// The Hono app. createApp takes every dependency (clock, database, stores, logger, error reporter) so tests can
// build it with a fixed clock and in-memory stores, or against the test database.
//
//   /api/health, /api/health/ready, /api/version   health and version (routes/health.ts)
//   /api/status                                     the public status page's data: incidents and maintenance for every
//                                                   school, nothing else; rate-limited (routes/status.ts; Prompt 33)
//   /api/v1/*                                       school API: sign-in (/auth/*, /me), settings/permissions, audit,
//                                                   notifications and push (Prompt 15), and the modules (circulars
//                                                   and the calendar: Prompt 22)
//   /api/platform/*                                 platform console API: the team's sign-in and the console (Prompt 7)
//   /api/webhooks/messaging/:provider               messaging providers' delivery callbacks, signature-checked (Prompt 21)
//   /api/webhooks/payments/:provider/:token         payment gateways' webhooks, signature-checked (Prompt 19)
//   /api/sim-gateway/*                              the simulated gateway's pay page API; never in production (Prompt 19)
//   /api/dev/*                                      development and tests only: the code outbox
//
// Unknown routes get a typed 404. Route modules opt in to idempotent(), rateLimit() and validate() per route.
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { AppError } from './lib/errors'
import { corsForOrigins, handleError, notFound, requestContext, requestLog, securityHeaders } from './http/middleware'
import { reviewedMiddleware } from './http/route-gates'
import type { AppDeps, AppEnv } from './http/types'
import { apiHostGate, authenticate, csrfProtection, supportViewGuard } from './auth/middleware'
import { authenticatePlatform } from './auth/platform'
import { admissionsRoutes } from './routes/admissions'
import { admissionsVisitRoutes } from './routes/admissions-visits'
import { hostelAllotmentRoutes } from './routes/hostel-allotments'
import { hostelFeeRoutes } from './routes/hostel-fees'
import { hostelLayoutRoutes } from './routes/hostel-layout'
import { hostelChildRoutes } from './routes/hostel-child'
import { hostelRollcallRoutes } from './routes/hostel-rollcall'
import { attendanceRoutes } from './routes/attendance'
import { attendanceLeaveRoutes } from './routes/attendance-leave'
import { attendanceOfficeRoutes } from './routes/attendance-office'
import { auditRoutes } from './routes/audit'
import { calendarRoutes } from './routes/calendar'
import { circularRoutes } from './routes/circulars'
import { ptmRoutes } from './routes/ptm'
import { queryRoutes } from './routes/queries'
import { threadRoutes } from './routes/threads'
import { schoolAuthRoutes, meRoutes } from './routes/auth'
import { appAuthRoutes } from './routes/auth-app'
import { appPublicRoutes } from './routes/app-public'
import { devRoutes } from './routes/dev'
import { feeRoutes } from './routes/fees'
import { feeReportRoutes } from './routes/fees-reports'
import { examRoutes } from './routes/exams'
import { examModerationRoutes } from './routes/exam-moderation'
import { reportCardRoutes } from './routes/report-cards'
import { feeConcessionRoutes } from './routes/fees-concessions'
import { homeworkRoutes } from './routes/homework'
import { syllabusRoutes } from './routes/syllabus'
import { feeCounterRoutes } from './routes/fees-counter'
import { feeOnlineRoutes } from './routes/fees-online'
import { paymentWebhookRoutes } from './routes/payment-webhooks'
import { settingsGatewayRoutes } from './routes/settings-gateway'
import { hrClaimRoutes } from './routes/hr-claims'
import { hrHolidayRoutes } from './routes/hr-holidays'
import { hrLeaveRoutes } from './routes/hr-leave'
import { payrollRoutes } from './routes/payroll'
import { privacyRoutes } from './routes/privacy'
import { privacySchoolRoutes } from './routes/privacy-school'
import { payrollStatutoryRoutes } from './routes/payroll-statutory'
import { payrollSetupRoutes } from './routes/payroll-setup'
import { simGatewayRoutes } from './routes/sim-gateway'
import { healthRoutes } from './routes/health'
import { statusRoutes } from './routes/status'
import { noticeRoutes } from './routes/notices'
import { platformNoticeRoutes } from './routes/platform-notices'
import { importRoutes } from './routes/imports'
import { messagingCallbackRoutes } from './routes/messaging-callbacks'
import { notificationRoutes } from './routes/notifications'
import { pushDeviceRoutes } from './routes/push-devices'
import { peopleRoutes } from './routes/people'
import { staffRoutes } from './routes/staff'
import { studentFileRoutes } from './routes/student-file'
import { studentRoutes } from './routes/students'
import { LOCAL_FILES_PATH, LocalFileStore } from './storage/local'
import { MAX_DOCUMENT_BYTES } from '@shared/people'
import { platformAuthRoutes } from './routes/platform-auth'
import { platformRoutes } from './routes/platform'
import { platformOnboardingRoutes } from './routes/platform-onboarding'
import { platformUatRoutes } from './routes/platform-uat'
import { platformUsageRoutes } from './routes/platform-usage'
import { platformBillingRoutes } from './routes/platform-billing'
import { platformOffboardingRoutes } from './routes/platform-offboarding'
import { handoverRoutes } from './routes/handover'
import { staffAttendanceRoutes } from './routes/staff-attendance'
import { timetableRoutes } from './routes/timetable'
import { schoolRoutes } from './routes/school'
import { readOnlyWhenSuspended } from './http/read-only'
import { viewYear } from './http/view-year'
import { costlyRequests } from './http/costly'
import { rolloverRoutes } from './routes/rollover'
import { studentLifecycleRoutes } from './routes/student-lifecycle'
import { settingsRoutes } from './routes/settings'
import { createSchoolFactsCache, invalidateOnWrite } from './dashboards/cache'
import { dashboardRoutes } from './routes/dashboards'
import { setupRoutes } from './routes/setup'
import { supportAccessRoutes, supportViewRoutes } from './routes/support-access'
import { platformSupportRoutes } from './routes/platform-support'
import { supportTicketRoutes } from './routes/support-tickets'
import { platformTicketRoutes } from './routes/platform-tickets'

export type App = Hono<AppEnv>

/** The largest request body accepted (imports upload files to S3 directly, not through the API). */
export const MAX_BODY_BYTES = 1024 * 1024

export interface CreateAppOptions {
  /** Adds routes before the 404 fallback; integration tests use it to mount test-only routes. */
  mount?: (groups: { app: App; v1: App; platform: App }) => void
}

export function createApp(deps: AppDeps, options: CreateAppOptions = {}): App {
  const app = new Hono<AppEnv>()

  // App-wide middleware is tagged as reviewed: route-permissions.test.ts reports any other .use() handler, since it
  // could answer a request without a permission gate. (CORS answers preflights itself; they carry no data.)
  app.use('*', reviewedMiddleware('requestContext', requestContext(deps)))
  app.use('*', reviewedMiddleware('requestLog', requestLog()))
  app.use('*', reviewedMiddleware('securityHeaders', securityHeaders()))
  app.use('/api/*', reviewedMiddleware('cors', corsForOrigins(deps.config.appOrigins)))
  const tooLarge = () => {
    throw new AppError('payload_too_large', 'The request body is too large.')
  }
  const apiBodyLimit = bodyLimit({ maxSize: MAX_BODY_BYTES, onError: tooLarge })
  // The local file store's upload link (development and tests only) takes a document, like S3 would.
  const devUploadLimit = bodyLimit({ maxSize: MAX_DOCUMENT_BYTES, onError: tooLarge })
  const isDevUpload = (path: string, method: string) =>
    deps.files instanceof LocalFileStore && method === 'PUT' && path.startsWith(`${LOCAL_FILES_PATH}/`)
  app.use(
    '/api/*',
    reviewedMiddleware('bodyLimit', (c, next) =>
      isDevUpload(c.req.path, c.req.method) ? devUploadLimit(c, next) : apiBodyLimit(c, next),
    ),
  )

  // Native app, Phase 0: the API host (APP_API_HOST) serves the school API with bearer tokens and nothing else; the
  // app's own routes are served only there (src/auth/middleware.ts apiHostGate).
  app.use('*', reviewedMiddleware('apiHostGate', apiHostGate()))

  app.route('/api', healthRoutes())
  // Prompt 33: the public status page's data (incidents and planned maintenance for every school). Rate-limited.
  app.route('/api', statusRoutes())
  // Prompt 21: providers' delivery callbacks. No session, no cookies (so no CSRF check): the signature is the permission.
  app.route('/api/webhooks/messaging', messagingCallbackRoutes())
  // Prompt 19: payment gateways' webhooks. No session, no cookies (so no CSRF check): the signature, checked with the
  // secret of the one gateway account the URL names, is the permission.
  app.route('/api/webhooks/payments', paymentWebhookRoutes())
  // The simulated gateway (development, tests, staging when switched on; never production): its pay page's API, and
  // its webhooks, which come back in through the route above like any gateway's.
  if (deps.payments.isWired('simulated')) {
    app.route('/api/sim-gateway', simGatewayRoutes())
    deps.payments.deliverSimWebhook = async (hook) => {
      const response = await app.request(hook.path, { method: 'POST', headers: hook.headers, body: hook.body })
      return { status: response.status }
    }
  }

  // Sign-in (Prompt 5). CSRF checks run on every cookie-carrying write; authenticate() finds the session (it never
  // throws) before any route, so idempotent() and the routes see userId and schoolId.
  app.use('/api/v1/*', reviewedMiddleware('csrf', csrfProtection()))
  app.use('/api/platform/*', reviewedMiddleware('csrf', csrfProtection()))
  const v1 = new Hono<AppEnv>()
  const platform = new Hono<AppEnv>()
  v1.use('*', reviewedMiddleware('authenticate', authenticate()))
  // Prompt 33: a support view never writes (403 support_read_only), before any route or its middleware runs.
  v1.use('*', reviewedMiddleware('supportViewGuard', supportViewGuard()))
  // Prompt 7: a suspended school is read-only (423 school_suspended on writes; src/http/read-only.ts).
  v1.use('*', reviewedMiddleware('readOnlyWhenSuspended', readOnlyWhenSuspended()))
  // Prompt 34: X-Academic-Year reads another of the school's years (an archived one read-only; src/http/view-year.ts).
  v1.use('*', reviewedMiddleware('viewYear', viewYear()))
  // Prompt 36: per-person limits on the expensive routes (exports, estimates, reports, imports, searches, upload
  // links): src/http/costly.ts. It only ever refuses (429), never answers in a route's place.
  v1.use('*', reviewedMiddleware('costlyRequests', costlyRequests()))
  platform.use('*', reviewedMiddleware('authenticatePlatform', authenticatePlatform()))
  // Prompt 27: the dashboards' figures are kept per school for 60 seconds; a successful write by the school to a
  // module they are made of drops them (src/dashboards/cache.ts).
  const schoolFacts = createSchoolFactsCache()
  v1.use('*', reviewedMiddleware('dashboardInvalidate', invalidateOnWrite(schoolFacts)))
  v1.route('/auth', schoolAuthRoutes())
  // Native app, Phase 0: the app's sign-in, refresh and sign-out, on the API host only (src/routes/auth-app.ts).
  v1.route('/auth/app', appAuthRoutes())
  // Native app, Phase 0: "find your school" and the lowest build allowed, on the API host only (src/routes/app-public.ts).
  v1.route('/', appPublicRoutes())
  v1.route('/', meRoutes())
  // Prompt 6: every route declares its permission (src/http/permission.ts; route-permissions.test.ts checks).
  v1.route('/', settingsRoutes())
  v1.route('/', auditRoutes())
  v1.route('/', peopleRoutes())
  // Prompt 9: students, guardians, enrolments, the student file, staff (shared/people.ts).
  v1.route('/', studentRoutes())
  v1.route('/', studentFileRoutes())
  v1.route('/', staffRoutes())
  // Prompt 34: the student lifecycle (withdrawal, reinstatement, transfer certificates) and the year rollover.
  v1.route('/', studentLifecycleRoutes())
  v1.route('/', rolloverRoutes())
  // Prompt 10: data imports (students + guardians, staff).
  v1.route('/', importRoutes())
  v1.route('/', schoolRoutes())
  // Prompt 8: the setup wizard and the school profile.
  v1.route('/', setupRoutes())
  // Prompt 11: the handover sign-off.
  v1.route('/', handoverRoutes())
  // Prompt 15: the notification centre and web push subscriptions.
  v1.route('/', notificationRoutes())
  // Native app Phase 0: the app's FCM push devices.
  v1.route('/', pushDeviceRoutes())
  // Prompt 13: student attendance registers (shared/attendance.ts).
  v1.route('/', attendanceRoutes())
  // Prompt 14: the console's and parents' attendance, student leave, staff check-ins (shared/attendance-office.ts).
  v1.route('/', attendanceOfficeRoutes())
  v1.route('/', attendanceLeaveRoutes())
  v1.route('/', staffAttendanceRoutes())
  v1.route('/', timetableRoutes())
  // Prompt 22: circulars, message templates and the school calendar (shared/circulars.ts).
  v1.route('/', circularRoutes())
  v1.route('/', calendarRoutes())
  v1.route('/', threadRoutes())
  v1.route('/', queryRoutes())
  v1.route('/', ptmRoutes())
  // Prompt 16: fee setup, fee accounts and the ledger (shared/fee-setup.ts).
  v1.route('/', feeRoutes())
  // Prompt 24: homework and syllabus plans (shared/learning.ts).
  v1.route('/', homeworkRoutes())
  v1.route('/', syllabusRoutes())
  // Prompt 25: exams, papers and marks entry (shared/exams.ts).
  v1.route('/', examRoutes())
  // Moderation, publishing and report cards (Prompt 26).
  v1.route('/', examModerationRoutes())
  v1.route('/', reportCardRoutes())
  v1.route('/', feeCounterRoutes())
  // Prompt 18: concessions, late fees and refunds (shared/fee-concessions.ts).
  v1.route('/', feeConcessionRoutes())
  // Prompt 20: defaulters, reminders, fee reports and exports (shared/fee-reports.ts).
  v1.route('/', feeReportRoutes())
  // Prompt 19: online payment through the school's gateway (shared/fee-online.ts), and its settings.
  v1.route('/', feeOnlineRoutes())
  v1.route('/', settingsGatewayRoutes())
  // Prompt 27: dashboards, reports, compliance checks and report exports (shared/dashboards.ts).
  v1.route('/', dashboardRoutes(schoolFacts))
  // Prompt 28: staff leave, the holiday list and reimbursement claims (shared/hr.ts).
  v1.route('/', hrLeaveRoutes())
  v1.route('/', hrHolidayRoutes())
  v1.route('/', hrClaimRoutes())
  // Prompt 29: salary structures, payroll runs, payslips and the bank transfer sheet (shared/payroll.ts).
  v1.route('/', payrollSetupRoutes())
  v1.route('/', payrollRoutes())
  // Prompt 35: consent, rights requests, exports and the retention schedule (shared/privacy.ts).
  v1.route('/', privacyRoutes())
  v1.route('/', privacySchoolRoutes())
  v1.route('/', payrollStatutoryRoutes())
  // Prompt 33: support access (the school's side: its admin grants, declines and revokes; a team member's view
  // starts and ends).
  v1.route('/auth/support', supportViewRoutes())
  v1.route('/', supportAccessRoutes())
  // Prompt 33: tickets to the platform team (Help): staff raise and follow them.
  v1.route('/', supportTicketRoutes())
  // Prompt 33: incident and maintenance banners for the signed-in person's school.
  v1.route('/', noticeRoutes())
  // Native app Phase 4: admissions leads (shared/admissions-field.ts); lane A2 adds the visit routes.
  v1.route('/', admissionsRoutes())
  v1.route('/', admissionsVisitRoutes())
  // Hostel (Dec 2026, shared/hostel.ts): the layout and the warden grant; allotments; the night roll call
  // (shared/hostel-rollcall.ts).
  v1.route('/', hostelLayoutRoutes())
  v1.route('/', hostelAllotmentRoutes())
  v1.route('/', hostelFeeRoutes())
  v1.route('/', hostelRollcallRoutes())
  // Task 12: the parent's hostel line (own children only).
  v1.route('/', hostelChildRoutes())
  platform.route('/', platformAuthRoutes())
  platform.route('/', platformRoutes())
  // Prompt 8: onboarding and per-school settings.
  platform.route('/', platformOnboardingRoutes())
  // Prompt 11: UAT (test message, message log), the go-live checklist, training sandboxes, the demo reset.
  platform.route('/', platformUatRoutes())
  // Prompt 31: usage, cost and margin per school.
  platform.route('/', platformUsageRoutes())
  // Prompt 32: billing and GST invoices.
  platform.route('/', platformBillingRoutes())
  // Prompt 35: an offboarded school's export, deletion date, dry run and deletion.
  platform.route('/', platformOffboardingRoutes())
  // Prompt 33: support access requests, break-glass and opening a support view.
  platform.route('/', platformSupportRoutes())
  // Prompt 33: the platform team's ticket queue.
  platform.route('/', platformTicketRoutes())
  // Prompt 33: incidents and planned maintenance (the owner posts; the status page and the banners read).
  platform.route('/', platformNoticeRoutes())
  // Development and tests only (the outbox exists only outside production).
  if (deps.auth.outbox) app.route('/api/dev', devRoutes(deps.auth.outbox, deps.files))
  options.mount?.({ app, v1, platform })
  app.route('/api/v1', v1)
  app.route('/api/platform', platform)

  app.notFound(notFound)
  app.onError(handleError)
  return app
}
