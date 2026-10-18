import { useNavigate } from 'react-router-dom'
import { Award, Printer } from 'lucide-react'
import type { StudentStatus } from '@shared/people'
import type { ApiStudentLifecycle } from '@shared/student-lifecycle'
import { formatDate, parseISODate } from '@/lib/format'
import type { LifecycleView } from '@/data/lifecycle/loaders'
import { certificateForLeaving, ENROLMENT_STATUS_LABEL, eventBy, eventTitle, lastDayOf } from '@/data/lifecycle/read'
import { EmptyState, SectionCard, StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'
import { certificatePrintUrl } from './LifecyclePanels'

// Prompt 34: the student's history on the admin profile, from GET /students/:id/lifecycle (API sessions). Office
// screens: English.

const day = (iso: string) => formatDate(parseISODate(iso), { year: true })

function Unavailable({ view }: { view: LifecycleView }) {
  if (view.loading) return <p className="px-5 py-4 text-sm text-ink3">Loading the history…</p>
  if (view.failed) {
    return (
      <div className="flex flex-wrap items-center gap-3 px-5 py-4">
        <p className="text-sm text-ink2">The history could not be loaded.</p>
        <Button size="sm" variant="outline" onClick={view.retry}>
          Try again
        </Button>
      </div>
    )
  }
  return <p className="px-5 py-4 text-sm text-ink3">No history to show for this student, or it is not shown for your role.</p>
}

/** What has happened to the student, newest first. */
function Timeline({ events }: { events: ApiStudentLifecycle['events'] }) {
  if (!events.length) return <EmptyState compact module="stu" title="No events yet" description="Admission, section changes, withdrawals and promotions are listed here as they happen." />
  return (
    <ol className="divide-y divide-line">
      {events.map((e) => (
        <li key={e.id} className="px-5 py-3">
          <p className="text-sm font-semibold text-ink">{eventTitle(e)}</p>
          <p className="text-xs text-ink3">
            {[day(e.effectiveOn), e.yearLabel, eventBy(e)].filter(Boolean).join(' · ')}
          </p>
          {e.note && <p className="mt-1 text-sm text-ink2">{e.note}</p>}
        </li>
      ))}
    </ol>
  )
}

/** Every year's class, newest first. */
function Enrolments({ enrolments }: { enrolments: ApiStudentLifecycle['enrolments'] }) {
  if (!enrolments.length) return <EmptyState compact module="stu" title="No class on record" description="The classes the student has been in are listed here, year by year." />
  const cell = 'px-5 py-2.5 text-left'
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="sr-only">Enrolment history by year</caption>
        <thead>
          <tr className="border-b border-line text-xs font-semibold text-ink3">
            <th scope="col" className={cell}>
              Year
            </th>
            <th scope="col" className={cell}>
              Class
            </th>
            <th scope="col" className={cell}>
              Roll
            </th>
            <th scope="col" className={cell}>
              Status
            </th>
            <th scope="col" className={cell}>
              Dates
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {enrolments.map((e) => (
            <tr key={e.id}>
              <td className={`${cell} font-semibold text-ink tabular-nums`}>{e.yearLabel}</td>
              <td className={`${cell} text-ink tabular-nums`}>{e.label}</td>
              <td className={`${cell} text-ink2 tabular-nums`}>{e.rollNo ?? '—'}</td>
              <td className={`${cell} text-ink2`}>{ENROLMENT_STATUS_LABEL[e.status] ?? e.status}</td>
              <td className={`${cell} whitespace-nowrap text-ink2`}>
                {day(e.startsOn)} to {e.endsOn ? day(lastDayOf(e.endsOn)!) : 'Present'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** The certificates issued to the student, each with its Print link. */
function Certificates({ certificates }: { certificates: ApiStudentLifecycle['certificates'] }) {
  const navigate = useNavigate()
  return (
    <ul className="divide-y divide-line">
      {certificates.map((c) => (
        <li key={c.id} className="flex flex-wrap items-center gap-4 px-5 py-3">
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-ink">Transfer certificate</span>
            <span className="block text-xs text-ink3 tabular-nums">
              {c.certificateNo} · {day(c.issuedOn)}
              {c.issuedByName ? ` · by ${c.issuedByName}` : ''}
            </span>
          </span>
          <Button size="sm" variant="outline" onClick={() => navigate(certificatePrintUrl(c.id))}>
            <Printer />
            Print
          </Button>
        </li>
      ))}
    </ul>
  )
}

/** The "History" section under the profile's Overview: the timeline and the enrolment history by year. */
export function LifecycleHistory({ view }: { view: LifecycleView }) {
  const data = view.data
  return (
    <section className="mt-6 grid items-start gap-6 lg:grid-cols-2" aria-label="Student history">
      <SectionCard title="History" aside={data ? `${data.events.length} ${data.events.length === 1 ? 'event' : 'events'}` : undefined}>
        {data ? <Timeline events={data.events} /> : <Unavailable view={view} />}
      </SectionCard>
      <SectionCard title="Classes by year">{data ? <Enrolments enrolments={data.enrolments} /> : <Unavailable view={view} />}</SectionCard>
    </section>
  )
}

interface CertificatesTabProps {
  view: LifecycleView
  /** The student's status as the profile shows it. */
  status: StudentStatus
  canView: boolean
  canIssue: boolean
  canManage: boolean
  onIssue: () => void
  onWithdraw: () => void
}

/**
 * The Certificates tab in an API session: the transfer certificate, from the API's gapless series. The mock's other
 * certificate kinds (bonafide, study, conduct) have no API yet and aren't offered to a signed-in school.
 */
export function LifecycleCertificatesTab({ view, status, canView, canIssue, canManage, onIssue, onWithdraw }: CertificatesTabProps) {
  const navigate = useNavigate()
  const data = view.data
  const current = certificateForLeaving(data)
  const left = status !== 'active'

  if (!canView) {
    return <EmptyState module="stu" title="Certificates are not shown for your role" description="The school office issues and reprints transfer certificates. Ask the office for a copy." />
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-wrap items-center gap-4 rounded-card border border-line bg-paper p-5">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-control bg-stu-tint text-stu">
          <Award className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-sm font-bold text-ink">
            Transfer certificate
            {current && (
              <StatusPill variant="good" size="sm">
                Issued
              </StatusPill>
            )}
          </p>
          <p className="text-sm text-ink2">
            {current
              ? `${current.certificateNo}, issued ${day(current.issuedOn)}. A reprint is the same document, with the same number.`
              : left
                ? 'Not issued yet for this leaving. It takes the next number in the school’s series and records the class, dates, attendance and fees as they stand.'
                : 'Issued when a student leaves the school. Withdraw the student first; the certificate can be issued in the same step.'}
          </p>
        </div>
        {current ? (
          <Button variant="outline" onClick={() => navigate(certificatePrintUrl(current.id))}>
            <Printer />
            Print transfer certificate
          </Button>
        ) : left ? (
          canIssue && <Button onClick={onIssue}>Issue transfer certificate</Button>
        ) : (
          canManage && (
            <Button variant="outline" onClick={onWithdraw}>
              Withdraw student
            </Button>
          )
        )}
      </section>

      <SectionCard title="Issued" aside={data?.certificates.length ? String(data.certificates.length) : undefined}>
        {!data ? (
          <Unavailable view={view} />
        ) : data.certificates.length ? (
          <Certificates certificates={data.certificates} />
        ) : (
          <EmptyState compact module="stu" title="No certificates issued yet" description="A transfer certificate issued to this student is listed here, with its number and a Print link." />
        )}
      </SectionCard>

      <p className="text-xs text-ink3">Bonafide, study and conduct certificates are not on School OS yet for a signed-in school.</p>
    </div>
  )
}
