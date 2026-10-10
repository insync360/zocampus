import { useNavigate, useParams } from 'react-router-dom'
import { Mail } from 'lucide-react'
import { useDataStore, useLiveData } from '@/store'
import { EmptyState, PageHeader } from '@/components/app'
import { reportAvailability, reportById } from './catalog'
import { useIsRealSchool } from '@/lib/schoolStatus'
import { AttendanceRegisterReport, BelowThresholdReport, DataGapsReport } from './reportsAttendance'
import { ConcessionReport, DefaultersReport, FeeCollectionReport, OutstandingReport } from './reportsFinance'
import { ExamReport, PayrollReport, SyllabusReport } from './reportsPeople'
import { FunnelReport, LibraryOverdueReport, TransportRosterReport } from './reportsOps'

const BODIES: Record<string, () => React.ReactElement> = {
  'attendance-register': AttendanceRegisterReport,
  'below-threshold': BelowThresholdReport,
  'data-gaps': DataGapsReport,
  'fee-collection': FeeCollectionReport,
  'outstanding-by-class': OutstandingReport,
  'concession-register': ConcessionReport,
  defaulters: DefaultersReport,
  'payroll-register': PayrollReport,
  'syllabus-pacing': SyllabusReport,
  'exam-analysis': ExamReport,
  'admissions-funnel': FunnelReport,
  'transport-roster': TransportRosterReport,
  'library-overdue': LibraryOverdueReport,
}

/** /admin/reports/:id: filters, the results table with totals, a chart where it helps, and Export / Schedule email. */
export default function ReportViewer() {
  useLiveData()
  const navigate = useNavigate()
  const { id } = useParams()
  const meta = reportById(id)
  const schedule = useDataStore((s) => s.reportSchedules.find((r) => r.reportId === id))
  const Body = id ? BODIES[id] : undefined
  // A real school sees only the reports that are on real data; the rest say honestly why they aren't there yet.
  const realSchool = useIsRealSchool()
  const availability = id ? reportAvailability(id) : undefined

  if (!meta || !Body) {
    return (
      <EmptyState
        title="Report not found"
        description="That report doesn't exist. Pick one from the report library."
        action={{ label: 'Open the report library', onClick: () => navigate('/admin/reports') }}
      />
    )
  }

  return (
    <>
      <PageHeader
        back={{ to: meta.hidden ? '/admin/reports?tab=compliance' : '/admin/reports', label: meta.hidden ? 'Compliance' : 'Reports' }}
        module={meta.module}
        title={meta.title}
        subtitle={meta.description}
        actions={
          schedule &&
          !realSchool && (
            <span className="flex items-center gap-1.5 text-sm text-ink2">
              <Mail className="size-4" aria-hidden />
              Emailed {schedule.frequency} on {schedule.day} to {schedule.recipients.length} {schedule.recipients.length === 1 ? 'person' : 'people'}
            </span>
          )
        }
      />
      {realSchool && availability && availability.state !== 'live' ? (
        <EmptyState
          module={meta.module}
          title={availability.state === 'v1.1' ? 'Coming in v1.1' : 'Not available yet'}
          description={
            availability.state === 'v1.1'
              ? `${meta.title} belongs to a module that arrives after launch. It will show here once that module is switched on for your school.`
              : availability.reason
          }
          action={{ label: 'Open the report library', onClick: () => navigate('/admin/reports') }}
        />
      ) : (
        <Body key={id} />
      )}
    </>
  )
}
