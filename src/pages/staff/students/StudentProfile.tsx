import { useState } from 'react'
import { useSectionHomeworkLoader } from '@/data/learning/loaders'
import { useStudentResultsLoader } from '@/data/exams/results-loaders'
import { useNavigate } from 'react-router-dom'
import { Check, Lock, MessageCircle, Phone, Plus, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { StatusKey } from '@/lib/design'
import { formatDate, formatMonthYear, parseISODate, weekdayName } from '@/lib/format'
import { cbseGrade } from '@/lib/grades'
import { useT } from '@/i18n'
import { useServerFieldRule } from '@/lib/permissions'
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
  type AttendanceRecord,
  type FeeStatus,
  type Guardian,
  type RemarkCategory,
  type Student,
  type StudentLeaveRequest,
  type StudentRemark,
} from '@/mock'
import { useDataStore, type AppRole } from '@/store'
import { attendanceToday } from '@/data/attendance/today'
import { newIdempotencyKey } from '@/lib/api'
import { actionErrorMessage } from '@/data/people/actions'
import { useAttendanceOfficeActions } from '@/data/attendance/office-actions'
import { Avatar, EmptyState, ModuleChip, MoneyText, SectionCard, StatusPill, Tabs, TabsContent, TabsList, TabsTrigger, toast, useTabParam } from '@/components/app'
import { Button } from '@/components/ui/button'
import { DAY_META, kindOf, leaveCovering, type DayKind } from '@/pages/parent/AttendanceCalendar'
import { gradeVariant } from '@/pages/staff/marks/grading'
import { dateRange, daysText, leaveDays, REQUEST_STATUS } from '../me/leave'
import { AddRemarkPanel } from './AddRemarkPanel'
import { attendanceVariant, REMARK_CATEGORY, telHref, waHref } from './helpers'

const TABS = ['overview', 'remarks', 'requests'] as const
type Tab = (typeof TABS)[number]
const RELATION = { father: 'relation.father', mother: 'relation.mother', guardian: 'relation.guardian' } as const
const RELATION_LOWER = { father: 'relationLower.father', mother: 'relationLower.mother', guardian: 'relationLower.guardian' } as const
const FEE_VARIANT: Record<FeeStatus, StatusKey> = { paid: 'good', due: 'warn', overdue: 'bad' }
/** Monday-first weekday numbers (0 = Sunday) for the mini calendar header. */
const WEEK = [1, 2, 3, 4, 5, 6, 0]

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
  const t = useT('students')
  const [rawTab, setTab] = useTabParam<Tab>('overview', tabParam)
  const tab: Tab = (TABS as readonly string[]).includes(rawTab) ? rawTab : 'overview'
  const remarks = getStudentRemarks(student.id)
  const leaves = [...getStudentLeaves(student.id)].sort(
    (a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || b.appliedOn.localeCompare(a.appliedOn),
  )
  const pending = leaves.filter((l) => l.status === 'pending').length
  const guardians = getGuardiansOf(student.id)

  return (
    <article className="flex flex-col" aria-label={t('profile.aria', { name: fullName(student) })}>
      <header className="border-b border-line p-6">
        <div className="flex flex-wrap items-start gap-4">
          <Avatar name={fullName(student)} src={student.photoUrl} size="xl" />
          <div className="min-w-0 flex-1">
            <h2 className="text-xl font-bold text-ink">{fullName(student)}</h2>
            <p className="mt-0.5 text-sm text-ink2">{t('profile.meta', { section: sectionLabel(student.sectionId), roll: student.rollNo, house: student.house })}</p>
            <p className="mt-0.5 text-xs text-ink3">{t('profile.admissionNo', { no: student.admissionNo })}</p>
          </div>
          {student.attendanceDays !== 0 && <StatusPill variant={attendanceVariant(student.attendancePct)}>{t('profile.attendance', { pct: student.attendancePct })}</StatusPill>}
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
          <TabsTrigger value="overview">{t('tabs.overview')}</TabsTrigger>
          <TabsTrigger value="remarks" count={remarks.length}>
            {t('tabs.remarks')}
          </TabsTrigger>
          <TabsTrigger value="requests" count={pending || undefined}>
            {t('tabs.requests')}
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
  const t = useT('students')
  const meta = `${t(RELATION[g.relation])} · ${g.phone}`
  // Wraps the buttons under the name when the card is narrow (longer labels in Hindi and Kannada).
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-card border border-line p-3">
      <Avatar name={g.name} size="sm" />
      <div className="min-w-32 flex-1">
        <p className="truncate text-sm font-semibold text-ink" title={g.name}>
          {g.name}
        </p>
        <p className="truncate text-xs text-ink3" title={meta}>
          {meta}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <Button asChild size="sm" variant="outline">
          <a href={telHref(g.phone)} aria-label={t('guardian.callAria', { name: g.name })}>
            <Phone />
            {t('guardian.call')}
          </a>
        </Button>
        {g.hasWhatsApp ? (
          <Button asChild size="sm" variant="outline">
            <a href={waHref(g.phone)} target="_blank" rel="noreferrer" aria-label={t('guardian.whatsappAria', { name: g.name })}>
              <MessageCircle />
              WhatsApp
            </a>
          </Button>
        ) : (
          <span className="text-xs text-ink3">{t('guardian.noWhatsapp')}</span>
        )}
      </div>
    </div>
  )
}

// ── Overview ──────────────────────────────────────────────────────────────────
function Overview({ student, role }: { student: Student; role: AppRole | null }) {
  const t = useT('students')
  const c = useT('common')
  const MONTH = attendanceToday().slice(0, 7)
  const month = getMonthAttendance(student.id, MONTH)
  const monthVariant = attendanceVariant(month.pct)
  // Prompt 26: the student's latest published marks from the API (her own class's students; not a gate).
  useStudentResultsLoader(student.id)
  const latest = getLatestExamMarks(student.id)
  // Prompt 24: the section's homework and the parents' Done ticks from the API (not a gate).
  useSectionHomeworkLoader(student.sectionId)
  const homework = getHomeworkCompletion(student.id)
  // Signed in: the school's field rule from /api/v1/me ("Teachers can see fee status"); dev switcher: the mock's.
  const serverFeeRule = useServerFieldRule('fee_dues')
  const showFees = serverFeeRule ?? canViewFees(role)
  const account = showFees ? getFeeAccount(student.id) : undefined
  const feeLabel = student.feeStatus === 'paid' ? t('fee.allPaid') : student.feeStatus === 'due' ? c('fee.due') : c('fee.overdue')
  const counts = t('overview.monthCounts', { days: month.days, present: month.present, absent: month.absent, late: month.late })

  return (
    <div className="grid items-start gap-4 md:grid-cols-2">
      <SectionCard title={t('overview.attendance')} aside={formatMonthYear(MONTH)}>
        <div className="p-5">
          <div className="flex flex-wrap items-center gap-3">
            {/* A month with no register has no percentage: "—", never 0% with a "below 75%" pill. */}
            <span className="text-3xl font-extrabold text-ink tabular-nums" data-testid="month-attendance">
              {month.days ? `${month.pct}%` : '—'}
            </span>
            {month.days > 0 && (
              <StatusPill size="sm" variant={monthVariant}>
                {monthVariant === 'good' ? t('overview.onTrack') : monthVariant === 'warn' ? t('overview.needsAttention') : t('overview.below75')}
              </StatusPill>
            )}
          </div>
          <p className="mt-1 text-xs text-ink3">{month.leave ? `${counts} · ${t('overview.onLeave', { count: month.leave })}` : counts}</p>
          <MiniMonth studentId={student.id} records={month.records} />
        </div>
      </SectionCard>

      <SectionCard title={t('overview.latestMarks')} aside={latest?.exam.name}>
        {latest ? (
          <table className="w-full text-sm">
            <caption className="sr-only">{t('overview.marksCaption', { exam: latest.exam.name })}</caption>
            <tbody>
              {latest.rows.map((r) => {
                const grade = r.marks == null ? null : cbseGrade((r.marks / r.maxMarks) * 100)
                return (
                  <tr key={r.subjectId} className="border-b border-line last:border-0">
                    <td className="px-5 py-2 text-ink2">{subjectShort(r.subjectId)}</td>
                    <td className="py-2 text-right tabular-nums">
                      {r.absent ? (
                        <span className="text-ink3">{c('att.absent')}</span>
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
          <EmptyState compact module="aca" title={t('overview.noResults.title')} description={t('overview.noResults.desc')} />
        )}
      </SectionCard>

      <SectionCard title={c('homework')}>
        <div className="p-5">
          <p className="text-lg font-bold text-ink tabular-nums">{t('overview.homeworkDone', { done: homework.done, total: homework.total })}</p>
          <div
            role="progressbar"
            aria-label={t('overview.homeworkAria')}
            aria-valuemin={0}
            aria-valuemax={homework.total}
            aria-valuenow={homework.done}
            className="mt-2 h-1.5 overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset"
          >
            <div className="h-full rounded-full bg-aca" style={{ width: `${homework.total ? (homework.done / homework.total) * 100 : 0}%` }} />
          </div>
          <p className="mt-2 text-xs text-ink3">{t('overview.homeworkNote', { section: sectionLabel(student.sectionId) })}</p>
        </div>
      </SectionCard>

      <SectionCard title={c('fees')}>
        {showFees && account ? (
          <div className="flex flex-wrap items-center gap-3 p-5 text-sm text-ink2">
            {student.feeKnown !== false && <StatusPill variant={FEE_VARIANT[student.feeStatus]}>{feeLabel}</StatusPill>}
            {account.due > 0 ? (
              <span>{t.rich('overview.dueOf', { due: <MoneyText amount={account.due} />, annual: <MoneyText amount={account.annualFee} tone="muted" /> })}</span>
            ) : (
              <span>{t('overview.nothingDue')}</span>
            )}
          </div>
        ) : (
          <p className="flex items-center gap-2.5 p-5 text-sm text-ink2">
            <Lock className="size-4 shrink-0 text-ink3" aria-hidden />
            {t('overview.feesHidden')}
          </p>
        )}
      </SectionCard>
    </div>
  )
}

/** A compact Monday-first month grid with the same dot colours as the parent's calendar. */
function MiniMonth({ studentId, records }: { studentId: string; records: AttendanceRecord[] }) {
  const t = useT('students')
  const c = useT('common')
  const byDate = new Map(records.map((r) => [r.date, r]))
  const leaves = getStudentLeaves(studentId)
  const TODAY_ISO = attendanceToday()
  const MONTH = TODAY_ISO.slice(0, 7)
  const [y, m] = MONTH.split('-').map(Number)
  const daysIn = new Date(y, m, 0).getDate()
  const offset = (new Date(y, m - 1, 1).getDay() + 6) % 7
  const cells: (string | null)[] = [...Array<null>(offset).fill(null), ...Array.from({ length: daysIn }, (_, i) => `${MONTH}-${String(i + 1).padStart(2, '0')}`)]
  const legend: DayKind[] = ['present', 'absent', 'late', 'leave']
  const KIND_LABEL: Record<DayKind, string> = {
    present: c('att.present'),
    absent: c('att.absent'),
    late: c('att.late'),
    leave: t('day.approvedLeave'),
    halfday: c('att.halfDay'),
    holiday: c('att.holiday'),
  }
  // English keeps the one-letter header (M T W …); Hindi, Kannada and Telugu show the short day name.
  const dayHead = (d: number) => (t.lang === 'en' ? weekdayName(d).charAt(0) : weekdayName(d))

  return (
    <div className="mt-4">
      <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-semibold text-ink3" aria-hidden>
        {WEEK.map((d) => (
          <span key={d} className="truncate" title={weekdayName(d, 'long')}>
            {dayHead(d)}
          </span>
        ))}
      </div>
      <div className="mt-1 grid grid-cols-7 gap-1" role="list" aria-label={t('overview.attendanceIn', { month: formatMonthYear(MONTH) })}>
        {cells.map((iso, i) => {
          if (!iso) return <span key={`blank-${i}`} aria-hidden />
          const record = byDate.get(iso)
          const kind: DayKind | undefined = iso > TODAY_ISO ? undefined : record ? kindOf(record, leaveCovering(leaves, iso)) : getHoliday(iso) ? 'holiday' : undefined
          const label = t('day.label', {
            date: formatDate(parseISODate(iso)),
            status: kind ? KIND_LABEL[kind] : iso > TODAY_ISO ? t('day.upcoming') : t('day.noRegister'),
          })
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
      <ul className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-ink2" aria-label={t('legend')}>
        {legend.map((k) => (
          <li key={k} className="flex items-center gap-1">
            <span className={cn('size-1.5 rounded-full', DAY_META[k].dot)} aria-hidden />
            {KIND_LABEL[k]}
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
  const t = useT('students')
  const addRemark = useDataStore((s) => s.addStudentRemark)
  const [open, setOpen] = useState(false)
  const [run, setRun] = useState(0)
  const openPanel = () => {
    setRun((n) => n + 1)
    setOpen(true)
  }

  if (readOnly && !remarks.length) {
    return <EmptyState compact module="stu" title={t('remarks.empty.title')} description={t('remarks.empty.readOnlyDesc', { name: student.firstName })} />
  }

  const summary = [remarks.length ? t('remarks.count', { count: remarks.length }) : '', readOnly ? t('remarks.readOnly') : ''].filter(Boolean).join(' · ')

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink3">{summary}</p>
        {!readOnly && (
          <Button onClick={openPanel}>
            <Plus />
            {t('remarks.add')}
          </Button>
        )}
      </div>
      {remarks.length ? (
        <ul className="flex flex-col gap-3" aria-label={t('remarks.aria')}>
          {remarks.map((r) => (
            <li key={r.id} className="rounded-card border border-line p-4">
              <div className="flex flex-wrap items-center gap-2">
                <CategoryChip category={r.category} />
                <span className="text-xs text-ink3">{formatDate(parseISODate(r.date))}</span>
                <span className="ml-auto text-xs text-ink3">{r.sharedWithParent ? t('remarks.shared') : t('remarks.private')}</span>
              </div>
              <p className="mt-2 text-sm text-ink">{r.text}</p>
              <p className="mt-1 text-xs text-ink3">{getStaff(r.by)?.name ?? t('remarks.staff')}</p>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          compact
          module="stu"
          title={t('remarks.empty.title')}
          description={t('remarks.empty.desc', { name: student.firstName })}
          action={{ label: t('remarks.add'), onClick: openPanel }}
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
          const category = REMARK_CATEGORY[r.category].label
          toast.success(t('remarks.toast'), {
            description: r.sharedWithParent ? t('remarks.toastShared', { category, name: student.firstName }) : t('remarks.toastPrivate', { category }),
          })
        }}
      />
    </div>
  )
}

// ── Requests ──────────────────────────────────────────────────────────────────
function Requests({ student, leaves, readOnly }: { student: Student; leaves: StudentLeaveRequest[]; readOnly: boolean }) {
  const t = useT('students')
  const c = useT('common')
  const navigate = useNavigate()
  const { setStudentLeaveStatus } = useAttendanceOfficeActions()
  const [deciding, setDeciding] = useState<string | null>(null)
  // One key per request decided here: a resend of the same decision is made once.
  const [keys] = useState(() => new Map<string, string>())
  const keyOf = (id: string) => keys.get(id) ?? (keys.set(id, newIdempotencyKey()), keys.get(id)!)

  async function decide(id: string, status: 'approved' | 'rejected', range: string) {
    if (deciding) return
    setDeciding(id)
    try {
      await setStudentLeaveStatus(id, status, keyOf(id))
      if (status === 'rejected') toast.info(t('requests.rejected'), { description: t('requests.rejectedDesc', { range, name: student.firstName }) })
      else toast.success(t('requests.approved'), { description: t('requests.approvedDesc', { range }) })
    } catch (error) {
      toast.error(t('requests.decideFailed'), { description: actionErrorMessage(error) })
      keys.delete(id)
    } finally {
      setDeciding(null)
    }
  }

  if (!leaves.length) {
    return (
      <EmptyState
        compact
        module="att"
        title={t('requests.empty.title', { name: student.firstName })}
        description={readOnly ? t('requests.empty.readOnlyDesc') : t('requests.empty.desc')}
        action={readOnly ? undefined : { label: t('requests.openRegister'), onClick: () => navigate(`/staff/attendance/mark/${student.sectionId}`) }}
      />
    )
  }

  return (
    <ul className="flex flex-col gap-3" aria-label={t('requests.aria')}>
      {leaves.map((l) => {
        const range = dateRange(l.from, l.to)
        const by = l.appliedBy ? getGuardian(l.appliedBy) : undefined
        const status = REQUEST_STATUS[l.status]
        const who = by ? t('requests.who', { name: by.name, relation: t(RELATION_LOWER[by.relation]) }) : (l.appliedByName ?? t('requests.aParent'))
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
                <p className="mt-1 text-xs text-ink3">{t('requests.meta', { who, date: formatDate(parseISODate(l.appliedOn)) })}</p>
              </div>
              {l.status === 'pending' && readOnly ? (
                <StatusPill>{t('requests.waiting')}</StatusPill>
              ) : l.status === 'pending' ? (
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" disabled={deciding !== null} onClick={() => void decide(l.id, 'rejected', range)}>
                    <X />
                    {c('reject')}
                  </Button>
                  <Button size="sm" disabled={deciding !== null} onClick={() => void decide(l.id, 'approved', range)}>
                    <Check />
                    {c('approve')}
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
