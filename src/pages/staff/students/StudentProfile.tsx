import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Check, Lock, MessageCircle, Phone, Plus, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatMonthYear, parseISODate } from '@/lib/format'
import { cbseGrade } from '@/lib/grades'
import {
  canViewFees,
  fullName,
  getFeeAccount,
  getGuardian,
  getGuardiansOf,
  getHoliday,
  getHomeworkCompletion,
  getLatestExamMarks,
  getMonthAttendance,
  getStaff,
  getStudentLeaves,
  getStudentRemarks,
  sectionLabel,
  subjectShort,
  TODAY_ISO,
  type AttendanceRecord,
  type FeeStatus,
  type Guardian,
  type RemarkCategory,
  type Student,
  type StudentLeaveRequest,
  type StudentRemark,
} from '@/mock'
import { useDataStore, type AppRole } from '@/store'
import { Avatar, EmptyState, ModuleChip, MoneyText, SectionCard, StatusPill, Tabs, TabsContent, TabsList, TabsTrigger, toast, useTabParam } from '@/components/app'
import { Button } from '@/components/ui/button'
import { DAY_META, kindOf, leaveCovering, type DayKind } from '@/pages/parent/AttendanceCalendar'
import { gradeVariant } from '@/pages/staff/marks/grading'
import { dateRange, daysText, leaveDays, REQUEST_STATUS } from '../me/leave'
import { AddRemarkPanel } from './AddRemarkPanel'
import { attendanceVariant, REMARK_CATEGORY, telHref, waHref } from './helpers'

const TABS = ['overview', 'remarks', 'requests'] as const
type Tab = (typeof TABS)[number]
const RELATION = { father: 'Father', mother: 'Mother', guardian: 'Guardian' } as const
const MONTH = TODAY_ISO.slice(0, 7)
const FEE_STATUS: Record<FeeStatus, { label: string; variant: StatusKey }> = {
  paid: { label: 'All paid', variant: 'good' },
  due: { label: 'Due', variant: 'warn' },
  overdue: { label: 'Overdue', variant: 'bad' },
}

/** The profile on the right of Students: header with guardians, then Overview | Remarks | Requests. */
interface StudentProfileProps {
  student: Student
  teacherId: string
  role: AppRole | null
  /** The principal's view: remarks and parent requests are read-only (the class teacher manages them). */
  readOnly?: boolean
  /** Query param for the profile's tabs, so a page with its own ?tab= can host it. */
  tabParam?: string
}

export function StudentProfile({ student, teacherId, role, readOnly = false, tabParam = 'tab' }: StudentProfileProps) {
  const [rawTab, setTab] = useTabParam<Tab>('overview', tabParam)
  const tab: Tab = (TABS as readonly string[]).includes(rawTab) ? rawTab : 'overview'
  const remarks = getStudentRemarks(student.id)
  const leaves = [...getStudentLeaves(student.id)].sort(
    (a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || b.appliedOn.localeCompare(a.appliedOn),
  )
  const pending = leaves.filter((l) => l.status === 'pending').length
  const guardians = getGuardiansOf(student.id)

  return (
    <article className="flex flex-col" aria-label={`Profile of ${fullName(student)}`}>
      <header className="border-b border-line p-6">
        <div className="flex flex-wrap items-start gap-4">
          <Avatar name={fullName(student)} src={student.photoUrl} size="xl" />
          <div className="min-w-0 flex-1">
            <h2 className="text-xl font-bold text-ink">{fullName(student)}</h2>
            <p className="mt-0.5 text-sm text-ink2">
              Class {sectionLabel(student.sectionId)} · Roll {student.rollNo} · {student.house} house
            </p>
            <p className="mt-0.5 text-xs text-ink3">Admission no. {student.admissionNo}</p>
          </div>
          <StatusPill variant={attendanceVariant(student.attendancePct)}>{student.attendancePct}% attendance</StatusPill>
        </div>
        {guardians.length > 0 && (
          <div className="mt-4 grid grid-cols-[repeat(auto-fit,minmax(300px,1fr))] gap-3">
            {guardians.map((g) => (
              <GuardianCard key={g.id} guardian={g} />
            ))}
          </div>
        )}
      </header>

      <Tabs value={tab} onValueChange={setTab} className="px-6 pt-4 pb-6">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="remarks" count={remarks.length}>
            Remarks
          </TabsTrigger>
          <TabsTrigger value="requests" count={pending || undefined}>
            Requests
          </TabsTrigger>
        </TabsList>
        <TabsContent value="overview">
          <Overview student={student} role={role} />
        </TabsContent>
        <TabsContent value="remarks">
          <Remarks student={student} remarks={remarks} teacherId={teacherId} readOnly={readOnly} />
        </TabsContent>
        <TabsContent value="requests">
          <Requests student={student} leaves={leaves} readOnly={readOnly} />
        </TabsContent>
      </Tabs>
    </article>
  )
}

function GuardianCard({ guardian: g }: { guardian: Guardian }) {
  return (
    <div className="flex items-center gap-3 rounded-card border border-line p-3">
      <Avatar name={g.name} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-ink">{g.name}</p>
        <p className="truncate text-xs text-ink3">
          {RELATION[g.relation]} · {g.phone}
        </p>
      </div>
      <Button asChild size="sm" variant="outline">
        <a href={telHref(g.phone)} aria-label={`Call ${g.name}`}>
          <Phone />
          Call
        </a>
      </Button>
      {g.hasWhatsApp ? (
        <Button asChild size="sm" variant="outline">
          <a href={waHref(g.phone)} target="_blank" rel="noreferrer" aria-label={`WhatsApp ${g.name}`}>
            <MessageCircle />
            WhatsApp
          </a>
        </Button>
      ) : (
        <span className="text-xs text-ink3">No WhatsApp</span>
      )}
    </div>
  )
}

// ── Overview ──────────────────────────────────────────────────────────────────
function Overview({ student, role }: { student: Student; role: AppRole | null }) {
  const month = getMonthAttendance(student.id, MONTH)
  const monthVariant = attendanceVariant(month.pct)
  const latest = getLatestExamMarks(student.id)
  const homework = getHomeworkCompletion(student.id)
  const showFees = canViewFees(role)
  const account = showFees ? getFeeAccount(student.id) : undefined

  return (
    <div className="grid grid-cols-2 items-start gap-4">
      <SectionCard title="Attendance this month" aside={formatMonthYear(MONTH)}>
        <div className="p-5">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-3xl font-extrabold text-ink tabular-nums" data-testid="month-attendance">
              {month.pct}%
            </span>
            <StatusPill size="sm" variant={monthVariant}>
              {monthVariant === 'good' ? 'On track' : monthVariant === 'warn' ? 'Needs attention' : 'Below 75%'}
            </StatusPill>
          </div>
          <p className="mt-1 text-xs text-ink3">
            {month.days} school days · {month.present} present · {month.absent} absent · {month.late} late
            {month.leave ? ` · ${month.leave} on leave` : ''}
          </p>
          <MiniMonth studentId={student.id} records={month.records} />
        </div>
      </SectionCard>

      <SectionCard title="Latest exam marks" aside={latest?.exam.name}>
        {latest ? (
          <table className="w-full text-sm">
            <caption className="sr-only">{latest.exam.name} marks</caption>
            <tbody>
              {latest.rows.map((r) => {
                const grade = r.marks == null ? null : cbseGrade((r.marks / r.maxMarks) * 100)
                return (
                  <tr key={r.subjectId} className="border-b border-line last:border-0">
                    <td className="px-5 py-2 text-ink2">{subjectShort(r.subjectId)}</td>
                    <td className="py-2 text-right tabular-nums">
                      {r.absent ? (
                        <span className="text-ink3">Absent</span>
                      ) : r.marks == null ? (
                        <span className="text-ink3">—</span>
                      ) : (
                        <>
                          <span className="font-semibold text-ink">{r.marks}</span>
                          <span className="text-ink3">/{r.maxMarks}</span>
                        </>
                      )}
                    </td>
                    <td className="px-5 py-2 text-right">
                      {grade && (
                        <StatusPill size="sm" variant={gradeVariant(grade)}>
                          {grade}
                        </StatusPill>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        ) : (
          <EmptyState compact module="aca" title="No published results yet" description="Marks appear here once an exam is published." />
        )}
      </SectionCard>

      <SectionCard title="Homework">
        <div className="p-5">
          <p className="text-lg font-bold text-ink tabular-nums">
            {homework.done} of {homework.total} marked done
          </p>
          <div
            role="progressbar"
            aria-label="Homework marked done"
            aria-valuemin={0}
            aria-valuemax={homework.total}
            aria-valuenow={homework.done}
            className="mt-2 h-1.5 overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset"
          >
            <div className="h-full rounded-full bg-aca" style={{ width: `${homework.total ? (homework.done / homework.total) * 100 : 0}%` }} />
          </div>
          <p className="mt-2 text-xs text-ink3">Parents tick homework as done in their app. Counts every subject's homework for {sectionLabel(student.sectionId)}.</p>
        </div>
      </SectionCard>

      <SectionCard title="Fees">
        {showFees && account ? (
          <div className="flex flex-wrap items-center gap-3 p-5 text-sm text-ink2">
            <StatusPill variant={FEE_STATUS[student.feeStatus].variant}>{FEE_STATUS[student.feeStatus].label}</StatusPill>
            {account.due > 0 ? (
              <span>
                <MoneyText amount={account.due} /> due of <MoneyText amount={account.annualFee} tone="muted" />
              </span>
            ) : (
              <span>Nothing due this year</span>
            )}
          </div>
        ) : (
          <p className="flex items-center gap-2.5 p-5 text-sm text-ink2">
            <Lock className="size-4 text-ink3" aria-hidden />
            Fee details are visible to the office
          </p>
        )}
      </SectionCard>
    </div>
  )
}

/** A compact Monday-first month grid with the same dot colours as the parent's calendar. */
function MiniMonth({ studentId, records }: { studentId: string; records: AttendanceRecord[] }) {
  const byDate = new Map(records.map((r) => [r.date, r]))
  const leaves = getStudentLeaves(studentId)
  const [y, m] = MONTH.split('-').map(Number)
  const daysIn = new Date(y, m, 0).getDate()
  const offset = (new Date(y, m - 1, 1).getDay() + 6) % 7
  const cells: (string | null)[] = [...Array<null>(offset).fill(null), ...Array.from({ length: daysIn }, (_, i) => `${MONTH}-${String(i + 1).padStart(2, '0')}`)]
  const legend: DayKind[] = ['present', 'absent', 'late', 'leave']

  return (
    <div className="mt-4">
      <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-semibold text-ink3" aria-hidden>
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
          <span key={i}>{d}</span>
        ))}
      </div>
      <div className="mt-1 grid grid-cols-7 gap-1" role="list" aria-label={`Attendance in ${formatMonthYear(MONTH)}`}>
        {cells.map((iso, i) => {
          if (!iso) return <span key={`blank-${i}`} aria-hidden />
          const record = byDate.get(iso)
          const kind: DayKind | undefined = iso > TODAY_ISO ? undefined : record ? kindOf(record, leaveCovering(leaves, iso)) : getHoliday(iso) ? 'holiday' : undefined
          const label = `${formatDate(parseISODate(iso))}: ${kind ? DAY_META[kind].label : iso > TODAY_ISO ? 'upcoming' : 'no register'}`
          return (
            <span
              key={iso}
              role="listitem"
              title={label}
              data-day={iso}
              data-kind={kind}
              className={cn(
                'flex h-9 flex-col items-center justify-center gap-0.5 rounded text-[11px] tabular-nums',
                kind ? 'text-ink2' : 'text-ink3/60',
                iso === TODAY_ISO && 'ring-2 ring-role ring-inset',
              )}
            >
              <span aria-hidden>{Number(iso.slice(8))}</span>
              <span className={cn('size-1.5 rounded-full', kind ? DAY_META[kind].dot : 'bg-transparent')} aria-hidden />
              <span className="sr-only">{label}</span>
            </span>
          )
        })}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink2" aria-label="Legend">
        {legend.map((k) => (
          <li key={k} className="flex items-center gap-1">
            <span className={cn('size-1.5 rounded-full', DAY_META[k].dot)} aria-hidden />
            {DAY_META[k].label}
          </li>
        ))}
      </ul>
    </div>
  )
}

// ── Remarks ───────────────────────────────────────────────────────────────────
function CategoryChip({ category }: { category: RemarkCategory }) {
  const meta = REMARK_CATEGORY[category]
  return meta.status ? (
    <StatusPill size="sm" variant={meta.status}>
      {meta.label}
    </StatusPill>
  ) : (
    <ModuleChip module={meta.module ?? 'stu'} label={meta.label} icon={false} />
  )
}

function Remarks({ student, remarks, teacherId, readOnly }: { student: Student; remarks: StudentRemark[]; teacherId: string; readOnly: boolean }) {
  const addRemark = useDataStore((s) => s.addStudentRemark)
  const [open, setOpen] = useState(false)
  const [run, setRun] = useState(0)
  const openPanel = () => {
    setRun((n) => n + 1)
    setOpen(true)
  }

  if (readOnly && !remarks.length) {
    return <EmptyState compact module="stu" title="No remarks yet" description={`Remarks from ${student.firstName}'s teachers appear here.`} />
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink3">
          {remarks.length ? `${remarks.length} ${remarks.length === 1 ? 'remark' : 'remarks'} · newest first` : ''}
          {readOnly ? ' · read-only' : ''}
        </p>
        {!readOnly && (
          <Button onClick={openPanel}>
            <Plus />
            Add remark
          </Button>
        )}
      </div>
      {remarks.length ? (
        <ul className="flex flex-col gap-3" aria-label="Remarks">
          {remarks.map((r) => (
            <li key={r.id} className="rounded-card border border-line p-4">
              <div className="flex flex-wrap items-center gap-2">
                <CategoryChip category={r.category} />
                <span className="text-xs text-ink3">{formatDate(parseISODate(r.date))}</span>
                <span className="ml-auto text-xs text-ink3">{r.sharedWithParent ? 'Shared with parents' : 'Private to staff'}</span>
              </div>
              <p className="mt-2 text-sm text-ink">{r.text}</p>
              <p className="mt-1 text-xs text-ink3">{getStaff(r.by)?.name ?? 'Staff'}</p>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          compact
          module="stu"
          title="No remarks yet"
          description={`Note how ${student.firstName} is doing. You choose whether the parents see it.`}
          action={{ label: 'Add remark', onClick: openPanel }}
        />
      )}
      <AddRemarkPanel
        key={run}
        open={open}
        onOpenChange={setOpen}
        studentName={student.firstName}
        onSave={(r) => {
          addRemark({ ...r, studentId: student.id, by: teacherId })
          setOpen(false)
          const label = REMARK_CATEGORY[r.category].label
          toast.success('Remark added', { description: r.sharedWithParent ? `${label} · shared with ${student.firstName}'s parents` : `${label} · private to staff` })
        }}
      />
    </div>
  )
}

// ── Requests ──────────────────────────────────────────────────────────────────
function Requests({ student, leaves, readOnly }: { student: Student; leaves: StudentLeaveRequest[]; readOnly: boolean }) {
  const navigate = useNavigate()
  const setStatus = useDataStore((s) => s.setStudentLeaveStatus)

  if (!leaves.length) {
    return (
      <EmptyState
        compact
        module="att"
        title={`No leave requests from ${student.firstName}'s parents`}
        description={readOnly ? 'Requests parents send from their app appear here. The class teacher approves them.' : 'Requests parents send from their app appear here for you to approve.'}
        action={readOnly ? undefined : { label: "Open today's register", onClick: () => navigate(`/staff/attendance/mark/${student.sectionId}`) }}
      />
    )
  }

  return (
    <ul className="flex flex-col gap-3" aria-label="Leave requests">
      {leaves.map((l) => {
        const range = dateRange(l.from, l.to)
        const by = getGuardian(l.appliedBy)
        const status = REQUEST_STATUS[l.status]
        return (
          <li key={l.id} className="rounded-card border border-line p-4" data-leave-id={l.id}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold text-ink">
                  {range} <span className="font-normal text-ink3">· {daysText(leaveDays({ from: l.from, to: l.to }))}</span>
                </p>
                <p className="mt-0.5 text-sm text-ink2">
                  {l.reason}
                  {l.note ? ` · ${l.note}` : ''}
                </p>
                <p className="mt-1 text-xs text-ink3">
                  From {by ? `${by.name} (${RELATION[by.relation].toLowerCase()})` : 'a parent'} · sent {formatDate(parseISODate(l.appliedOn))}
                </p>
              </div>
              {l.status === 'pending' && readOnly ? (
                <StatusPill>Waiting for class teacher</StatusPill>
              ) : l.status === 'pending' ? (
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setStatus(l.id, 'rejected')
                      toast.info('Leave rejected', { description: `${range} · ${student.firstName}'s parents see this in their app` })
                    }}
                  >
                    <X />
                    Reject
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => {
                      setStatus(l.id, 'approved')
                      toast.success('Leave approved', { description: `${range} · shows as approved leave on the parents' calendar` })
                    }}
                  >
                    <Check />
                    Approve
                  </Button>
                </div>
              ) : (
                <StatusPill variant={status.variant}>{status.label}</StatusPill>
              )}
            </div>
          </li>
        )
      })}
    </ul>
  )
}
