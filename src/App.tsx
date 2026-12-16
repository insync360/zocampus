import { lazy, Suspense, type ReactElement } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import SignIn from '@/pages/auth/SignIn'
import ForgotPassword from '@/pages/auth/ForgotPassword'
import AcceptInvite from '@/pages/auth/AcceptInvite'
import PlatformSignIn from '@/pages/auth/PlatformSignIn'
import PlatformEnrol from '@/pages/auth/PlatformEnrol'
// Prompt 7: the platform console.
import PlatformShell from '@/pages/platform/PlatformShell'
import SchoolsList from '@/pages/platform/SchoolsList'
import SchoolDetail from '@/pages/platform/SchoolDetail'
import PlatformAudit from '@/pages/platform/PlatformAudit'
import UsageCost from '@/pages/platform/UsageCost'
// Prompt 32: billing and GST invoices.
import BillingPage from '@/pages/platform/billing/BillingPage'
import DraftPage from '@/pages/platform/billing/DraftPage'
import InvoicePage from '@/pages/platform/billing/InvoicePage'
import { PrintCreditNote, PrintInvoice } from '@/pages/platform/billing/PrintBilling'
// Prompt 33: support access, tickets and status in the console; a support view's way in and out; its banner.
import HelpPage from '@/pages/help/HelpPage'
import ParentPrivacy from '@/pages/parent/ParentPrivacy'
import PlatformSupport from '@/pages/platform/support/PlatformSupport'
import SupportEnter, { SupportEnded } from '@/pages/support/SupportEnter'
import StatusPage from '@/pages/status/StatusPage'
import { SupportViewBanner } from '@/components/shell/SupportViewBanner'
import { isDevMode } from '@/lib/dev'
import { homeForCurrentRole, useSession } from '@/store'
// The styleguide loads only on its own route: its sample stories must never run for a real school's session.
const Styleguide = lazy(() => import('@/pages/styleguide/Styleguide'))
import RoleSwitcher from '@/pages/switch/RoleSwitcher'
import LocaleQA from '@/pages/i18n/LocaleQA'
import PlaceholderPage from '@/pages/PlaceholderPage'
import { PageSkeleton } from '@/components/app'
import ParentHome from '@/pages/parent/ParentHome'
import ParentAttendance from '@/pages/parent/ParentAttendance'
import ParentLearning from '@/pages/parent/learning/ParentLearning'
import ParentFees from '@/pages/parent/ParentFees'
import ParentInbox from '@/pages/parent/inbox/ParentInbox'
import StaffHome from '@/pages/staff/StaffHome'
import MarkAttendance from '@/pages/staff/attendance/MarkAttendance'
import AttendanceHistory from '@/pages/staff/attendance/AttendanceHistory'
import PrintReceipt from '@/pages/print/PrintReceipt'
import PrintPayslip from '@/pages/print/PrintPayslip'
import PrintReportCard from '@/pages/print/PrintReportCard'
import PrintCertificate from '@/pages/print/PrintCertificate'
import PrintRegister from '@/pages/print/PrintRegister'
import PrintTimetable from '@/pages/print/PrintTimetable'
import SimGatewayPay from '@/pages/sim-gateway/SimGatewayPay'
// #region track-staff imports
import TeacherClass from '@/pages/staff/class/TeacherClass'
import TeacherMarks from '@/pages/staff/marks/TeacherMarks'
import TeacherStudents from '@/pages/staff/students/TeacherStudents'
import StaffMe from '@/pages/staff/me/StaffMe'
import PrincipalAcademics from '@/pages/staff/principal/PrincipalAcademics'
import PrincipalPeople from '@/pages/staff/principal/PrincipalPeople'
import PrincipalMoney from '@/pages/staff/principal/PrincipalMoney'
import AskAi from '@/pages/staff/principal/AskAi'
import AdminAcademics from '@/pages/admin/academics/AdminAcademics'
import SyllabusPlanPage from '@/pages/admin/academics/SyllabusPlanPage'
import AdminExams from '@/pages/admin/academics/AdminExams'
import ExamDetail from '@/pages/admin/academics/ExamDetail'
import AdminCommunication from '@/pages/admin/communication/AdminCommunication'
// #endregion track-staff imports
// #region track-console imports
import AdminDashboard from '@/pages/admin/dashboard/AdminDashboard'
import StudentsList from '@/pages/admin/students/StudentsList'
import StudentProfile from '@/pages/admin/students/StudentProfile'
import StaffList from '@/pages/admin/staff/StaffList'
import StaffProfile from '@/pages/admin/staff/StaffProfile'
import AdminAttendance from '@/pages/admin/attendance/AdminAttendance'
import AdminTimetable from '@/pages/admin/timetable/AdminTimetable'
// #endregion track-console imports
// #region track-ops imports
import AdminFees from '@/pages/admin/fees/AdminFees'
import AdminAdmissions from '@/pages/admin/admissions/AdminAdmissions'
import AdminHostel from '@/pages/admin/hostel/AdminHostel'
import AdminHR from '@/pages/admin/hr/AdminHR'
import AdminTransport from '@/pages/admin/transport/AdminTransport'
import AdminLibrary from '@/pages/admin/library/AdminLibrary'
import AdminGate from '@/pages/admin/gate/AdminGate'
import AdminReports from '@/pages/admin/reports/AdminReports'
import ReportViewer from '@/pages/admin/reports/ReportViewer'
import AdminSettings from '@/pages/admin/settings/AdminSettings'
import SetupWizard from '@/pages/admin/settings/setup/SetupWizard'
import AdminRollover from '@/pages/admin/rollover/AdminRollover'
// #endregion track-ops imports
import AppShell from '@/components/shell/AppShell'
import { portalPaths, type Portal } from '@/components/shell/nav'

/** Built screens, by menu path. Every other menu path renders the placeholder. */
const SCREENS: Record<string, ReactElement> = {
  '/parent': <ParentHome />,
  '/parent/attendance': <ParentAttendance />,
  '/parent/learning': <ParentLearning />,
  '/parent/fees': <ParentFees />,
  '/parent/inbox': <ParentInbox />,
  '/staff': <StaffHome />,
  '/staff/attendance': <AttendanceHistory />,
  // #region track-staff screens
  '/staff/class': <TeacherClass />,
  '/staff/class/marks': <TeacherMarks />,
  '/staff/students': <TeacherStudents />,
  '/staff/me': <StaffMe />,
  '/staff/academics': <PrincipalAcademics />,
  '/staff/people': <PrincipalPeople />,
  '/staff/money': <PrincipalMoney />,
  '/staff/ask': <AskAi />,
  '/admin/academics': <AdminAcademics />,
  '/admin/exams': <AdminExams />,
  '/admin/communication': <AdminCommunication />,
  // #endregion track-staff screens
  // #region track-console screens
  '/admin': <AdminDashboard />,
  '/admin/students': <StudentsList />,
  '/admin/staff': <StaffList />,
  '/admin/attendance': <AdminAttendance />,
  '/admin/timetable': <AdminTimetable />,
  // #endregion track-console screens
  // #region track-ops screens
  '/admin/fees': <AdminFees />,
  '/admin/admissions': <AdminAdmissions />,
  '/admin/hostel': <AdminHostel />,
  '/admin/hr': <AdminHR />,
  '/admin/transport': <AdminTransport />,
  '/admin/library': <AdminLibrary />,
  '/admin/gate': <AdminGate />,
  '/admin/reports': <AdminReports />,
  '/admin/settings': <AdminSettings />,
  '/admin/setup': <SetupWizard />,
  // #endregion track-ops screens
}

/** Routes that aren't menu items (deep links such as a period's register). */
const EXTRA_ROUTES: Partial<Record<Portal, { path: string; element: ReactElement }[]>> = {
  // Prompt 35: a parent's consent choices, requests and export ("My data and privacy"), reached from the user menu.
  parent: [{ path: 'privacy', element: <ParentPrivacy /> }],
  staff: [
    { path: 'attendance/mark/:sectionId', element: <MarkAttendance /> },
    // Prompt 33: Help & support (tickets with the ZoCampus team), reached from the user menu.
    { path: 'help', element: <HelpPage /> },
    // #region track-staff extra routes
    { path: 'students/:id', element: <TeacherStudents /> },
    // #endregion track-staff extra routes
    // Prompt 34: the principal reads the year rollover (read-only) from People; her menu has no /admin routes.
    { path: 'rollover', element: <AdminRollover /> },
  ],
  admin: [
    // #region track-console extra routes
    { path: 'students/:id', element: <StudentProfile /> },
    { path: 'staff/:id', element: <StaffProfile /> },
    // #endregion track-console extra routes
    // #region track-staff admin extra routes
    { path: 'academics/:planId', element: <SyllabusPlanPage /> },
    { path: 'exams/:examId', element: <ExamDetail /> },
    // #endregion track-staff admin extra routes
    // #region track-ops extra routes
    { path: 'reports/:id', element: <ReportViewer /> },
    // #endregion track-ops extra routes
    // Prompt 34: the year rollover wizard, reached from Settings → Data.
    { path: 'rollover', element: <AdminRollover /> },
    // Prompt 33: Help & support.
    { path: 'help', element: <HelpPage /> },
  ],
}

/** Child routes for a portal: a built screen if there is one, otherwise the placeholder. */
function portalRoutes(portal: Portal) {
  const base = `/${portal}`
  return [
    ...portalPaths(portal).map((p) => {
      const element = SCREENS[p] ?? <PlaceholderPage />
      return p === base ? <Route key={p} index element={element} /> : <Route key={p} path={p.slice(base.length + 1)} element={element} />
    }),
    ...(EXTRA_ROUTES[portal] ?? []).map((r) => <Route key={r.path} path={r.path} element={r.element} />),
    <Route key="*" path="*" element={<PlaceholderPage />} />,
  ]
}

/**
 * Where "/" (and unknown paths) go: the signed-in role's home; otherwise the dev role switcher in development, real
 * sign-in everywhere else. ?school= travels along (local development picks the school with it).
 */
function Entry() {
  const { search } = useLocation()
  const role = useSession((s) => s.currentRole)
  const source = useSession((s) => s.source)
  if (role && (source === 'server' || isDevMode())) return <Navigate to={homeForCurrentRole()} replace />
  return <Navigate to={isDevMode() ? `/switch${search}` : `/sign-in${search}`} replace />
}

export default function App() {
  return (
    <>
      {/* Prompt 33: on every page of a support view, whatever the route (portals, print pages, anything else). */}
      <SupportViewBanner />
      <AppRoutes />
    </>
  )
}

function AppRoutes() {
  return (
    <Routes>
      <Route path="/" element={<Entry />} />
      <Route path="/switch" element={<RoleSwitcher />} />
      {/* Sign-in (Prompt 5). */}
      <Route path="/sign-in" element={<SignIn />} />
      <Route path="/sign-in/forgot" element={<ForgotPassword />} />
      <Route path="/sign-in/invite" element={<AcceptInvite />} />
      <Route path="/platform/sign-in" element={<PlatformSignIn />} />
      {/* A one-time enrolment link (scripts/ops/create-platform-owner.sh): password, then an authenticator. */}
      <Route path="/platform/enrol" element={<PlatformEnrol />} />
      {/* Prompt 32: the print views of a tax invoice and a credit note (no console shell; a platform session only). */}
      <Route path="/platform/print/invoice/:id" element={<PrintInvoice />} />
      <Route path="/platform/print/credit-note/:id" element={<PrintCreditNote />} />
      {/* The platform console (Prompt 7): a platform session only; anyone else gets its 404. */}
      <Route path="/platform" element={<PlatformShell />}>
        <Route index element={<Navigate to="/platform/schools" replace />} />
        <Route path="schools" element={<SchoolsList />} />
        <Route path="schools/:id" element={<SchoolDetail />} />
        <Route path="usage" element={<UsageCost />} />
        <Route path="billing" element={<BillingPage />} />
        <Route path="billing/invoices/:id" element={<InvoicePage />} />
        <Route path="billing/drafts/:schoolId/:month" element={<DraftPage />} />
        <Route path="support" element={<PlatformSupport />} />
        <Route path="audit" element={<PlatformAudit />} />
        <Route path="*" element={<Navigate to="/platform/schools" replace />} />
      </Route>
      {/* A support view (Prompt 33): the console's one-time link lands here, at the school's address; and where it ends. */}
      <Route path="/support/enter" element={<SupportEnter />} />
      <Route path="/support/ended" element={<SupportEnded />} />
      {/* Prompt 33: the public status page. No sign-in; it reads GET /api/status and nothing else. */}
      <Route path="/status" element={<StatusPage />} />
      <Route path="/parent" element={<AppShell portal="parent" />}>
        {portalRoutes('parent')}
      </Route>
      <Route path="/staff" element={<AppShell portal="staff" />}>
        {portalRoutes('staff')}
      </Route>
      <Route path="/admin" element={<AppShell portal="admin" />}>
        {portalRoutes('admin')}
      </Route>
      {/* Print and PDF views (Prompt 32): no app shell, A4 by default, real @media print styles. */}
      <Route path="/print/timetable/:sectionId" element={<PrintTimetable />} />
      <Route path="/print/receipt/:id" element={<PrintReceipt />} />
      <Route path="/print/payslip/:id" element={<PrintPayslip />} />
      <Route path="/print/certificate/:id" element={<PrintCertificate />} />
      <Route path="/print/report-card/:studentId/:examId" element={<PrintReportCard />} />
      <Route path="/print/register/:sectionId/:month" element={<PrintRegister />} />
      {/* The simulated payment gateway's pay page (Prompt 19): "the gateway's site", so no app shell and no sign-in. */}
      <Route path="/sim-gateway/pay" element={<SimGatewayPay />} />
      <Route
        path="/styleguide"
        element={
          <Suspense fallback={<PageSkeleton />}>
            <Styleguide />
          </Suspense>
        }
      />
      <Route path="/i18n" element={<LocaleQA />} />
      <Route path="*" element={<Entry />} />
    </Routes>
  )
}
