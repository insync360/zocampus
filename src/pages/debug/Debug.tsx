import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Plus, RotateCcw } from 'lucide-react'
import type { ModuleKey } from '@/lib/design'
import { formatDate, formatINR, formatNumber, formatTime, parseISODate, pct } from '@/lib/format'
import {
  calendarEvents,
  ENQUIRY_STAGES,
  fullName,
  getEnquiriesByStage,
  getFeeAccount,
  getGuardiansOf,
  getPendingApprovals,
  getRoute,
  getStaff,
  getStudent,
  getSubject,
  getSyllabus,
  getSyllabusProgress,
  getTodayPeriods,
  guardians,
  payslips,
  sectionLabel,
  sections,
  staff,
  staffAttendance,
  timetableSlots,
  TODAY,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import { PageHeader, StatTileLight, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'

/** Temporary page proving the mock data and store are loaded. Remove once the portals exist. */
export default function Debug() {
  const data = useLiveData()
  const session = useSession()

  const teaching = staff.filter((s) => s.type === 'teaching').length
  const chapters = data.syllabus.reduce((n, p) => n + p.chapters.length, 0)
  const absences = data.attendance.filter((r) => r.status === 'absent' || r.status === 'leave').length
  const clashes = timetableSlots.length - new Set(timetableSlots.map((t) => `${t.teacherId}|${t.day}|${t.period}`)).size

  const counts: [string, number, ModuleKey, string?][] = [
    ['Students', data.students.length, 'stu', `${sections.length} sample sections`],
    ['Guardians', guardians.length, 'stu'],
    ['Staff', staff.length, 'hr', `${teaching} teaching incl. principal · ${staff.length - teaching} non-teaching`],
    ['Timetable slots', timetableSlots.length, 'aca', `${clashes} teacher clashes`],
    ['Attendance records', data.attendance.length, 'att', `${pct(absences / data.attendance.length)} absent`],
    ['Staff attendance', staffAttendance.length, 'att'],
    ['Syllabus chapters', chapters, 'aca'],
    ['Homework', data.homework.length, 'aca'],
    ['Exams', data.exams.length, 'aca'],
    ['Marks', data.marks.length, 'aca'],
    ['Fee accounts', data.feeAccounts.length, 'fin'],
    ['Payments', data.payments.length, 'fin'],
    ['Announcements', data.announcements.length, 'com'],
    ['Calendar events', calendarEvents.length, 'ops'],
    ['Leave requests', data.leaveRequests.length, 'hr', `${data.leaveRequests.filter((l) => l.status === 'pending').length} pending`],
    ['Enquiries', data.enquiries.length, 'adm'],
    ['Payslips (Jul–Aug 2026)', payslips.length, 'hr'],
  ]

  const rahul = getStudent('stu-rahul')!
  const ananya = getStudent('stu-ananya')!
  const account = getFeeAccount(rahul.id)!
  const nextDue = account.instalments.find((i) => i.status !== 'paid')
  const route = getRoute(rahul.routeId!)!
  const stop = route.stops.find((s) => s.name === rahul.stopName)!
  const plan = getSyllabus('sec-10a', 'sub-mat')!
  const progress = getSyllabusProgress(plan)
  const quadratic = plan.chapters.find((c) => c.title === 'Quadratic Equations')!
  const periods = getTodayPeriods('stf-priya', TODAY)
  const byStage = getEnquiriesByStage()
  const approvals = getPendingApprovals()

  const checks: [string, ReactNode][] = [
    ['Rahul', `${fullName(rahul)} · ${sectionLabel(rahul.sectionId)} · roll ${rahul.rollNo} · attendance ${rahul.attendancePct}% · ${rahul.admissionNo}`],
    ['Rahul · fees', `Annual ${formatINR(account.annualFee)} (${account.heads.map((h) => `${h.name} ${formatINR(h.amount)}`).join(', ')}) · paid ${formatINR(account.paid)} · due ${formatINR(account.due)}${nextDue ? ` on ${formatDate(parseISODate(nextDue.dueDate))}` : ''}`],
    ['Rahul · bus', `${route.name}, ${route.area} · ${stop.name} at ${formatTime(stop.time)}`],
    ['Sharma family', `${getGuardiansOf(rahul.id).map((g) => g.name).join(' and ')} · siblings: ${rahul.siblingIds.map((id) => fullName(getStudent(id)!)).join(', ')}`],
    ['Ananya', `${fullName(ananya)} · ${sectionLabel(ananya.sectionId)} · roll ${ananya.rollNo} · attendance ${ananya.attendancePct}%`],
    [
      `Priya's periods · ${formatDate(TODAY)}`,
      periods.map((p) => `P${p.period} ${sectionLabel(p.sectionId)} ${getSubject(p.subjectId)?.code} ${formatTime(p.startTime)}`).join(' · ') || 'None',
    ],
    ['10-A Maths syllabus', `${plan.chapters.length} chapters · actual ${progress.actualPct}% vs expected ${progress.expectedPct}% · Quadratic Equations ${quadratic.progressPct}% (${quadratic.status.replace('_', ' ')})`],
    ['Enquiries by stage', ENQUIRY_STAGES.map((s) => `${s} ${byStage[s].length}`).join(' · ')],
    ['Pending approvals', approvals.map((a) => a.title).join(' · ') || 'None'],
    ['Session', session.currentUser ? `${session.currentRole} · ${session.currentUser.name} · child ${session.selectedChildId ?? '—'}` : 'Not signed in'],
  ]

  return (
    <div className="min-h-screen bg-paper">
      <div className="mx-auto max-w-6xl px-6 py-10">
        <PageHeader
          back={{ to: '/switch', label: 'Role switcher' }}
          title="Data check"
          subtitle="Temporary page: counts and spot checks from src/mock and the in-memory store."
          actions={
            <>
              <Button
                variant="outline"
                onClick={() => {
                  data.reset()
                  toast.info('Store reset')
                }}
              >
                <RotateCcw />
                Reset store
              </Button>
              <Button
                onClick={() => {
                  data.addHomework({
                    sectionId: 'sec-10a',
                    subjectId: 'sub-mat',
                    teacherId: 'stf-priya',
                    title: 'Test homework from the data check',
                    description: 'Proves the store is shared.',
                    dueDate: '2026-09-11',
                  })
                  toast.success('Homework posted')
                }}
              >
                <Plus />
                Post test homework
              </Button>
            </>
          }
        />

        <div className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-3">
          {counts.map(([label, value, module, sub]) => (
            <StatTileLight key={label} label={label} value={formatNumber(value)} sub={sub} module={module} />
          ))}
        </div>

        <h2 className="mt-10 mb-3 text-lg font-bold">Spot checks</h2>
        <div className="overflow-x-auto rounded-card border border-line">
          <table className="w-full text-sm">
            <tbody>
              {checks.map(([label, value]) => (
                <tr key={label} className="border-b border-line last:border-0">
                  <th scope="row" className="w-56 bg-paper2 px-4 py-3 text-left align-top text-xs font-bold text-ink2">
                    {label}
                  </th>
                  <td className="px-4 py-3 text-ink">{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-2 text-sm text-ink3">
          <StatusPill variant={clashes === 0 ? 'good' : 'bad'}>{clashes === 0 ? 'No timetable clashes' : `${clashes} timetable clashes`}</StatusPill>
          <span>Principal on record: {getStaff('stf-meera')?.name}.</span>
          <Link to="/styleguide" className="font-semibold text-ink2 hover:underline">
            Design system
          </Link>
        </div>
      </div>
    </div>
  )
}
