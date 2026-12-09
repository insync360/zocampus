import { Fragment, useEffect, useState } from 'react'
import { useSyllabusPlansLoader } from '@/data/learning/loaders'
import { allowRefused, type Loader } from '@/data/loader'
import { Link, useNavigate } from 'react-router-dom'
import { Eye, Pencil, Plus, Printer } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { StatusKey } from '@/lib/design'
import { amountInWords, formatDate, formatINR, formatMonthYear, parseISODate } from '@/lib/format'
import {
  bellSchedule,
  canSeeSalaries,
  getPayslipsFor,
  getSalaryAssignment,
  getSalaryTemplates,
  getStaffSalary,
  hrToday,
  previewSalaryFor,
  getSchoolSyllabus,
  getStaffObservations,
  getTeacherTimetable,
  lunchBreak,
  PERIOD_NORM,
  salaryFromTemplate,
  TODAY,
  TODAY_ISO,
  type LineItem,
  type PayslipView,
  type SalaryTemplateId,
  type Staff,
  type StaffObservation,
  type SyllabusGapRow,
} from '@/mock'
import { useDataStore, useLiveData, useSession } from '@/store'
import { DataTable, EmptyState, ErrorFallback, MoneyText, PageSkeleton, SectionCard, SidePanel, Skeleton, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { NEXT_EFFECTIVE } from '@/pages/admin/hr/meta'
import { useDataSource } from '@/data/source'
import { useCan } from '@/lib/permissions'
import { actionErrorMessage } from '@/data/people/actions'
import { usePayrollActions } from '@/data/payroll/actions'
import { useStaffPayrollStatus } from '@/data/payroll/loaders'
import { cachedEffectiveMonths, formatPay, hasStructure, salarySetupLoaded, salarySetupRefused } from '@/data/payroll/read'
import { SalariesHidden } from '@/pages/admin/hr/SalariesHidden'
import { Field, useStaffName } from '../students/studentsUi'
import { sectionName, subjectName, useStaffNameLoads } from './staffUi'

const day = (iso: string) => formatDate(parseISODate(iso))
const sum = (items: LineItem[]) => items.reduce((s, i) => s + i.amount, 0)
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// ── Timetable & workload ──────────────────────────────────────────────────────
/**
 * The school's timetable from the API before the tab shows (a real school's periods and their names). A role without
 * academics.view asks for nothing, and a refusal (403) counts as no timetable: both get the tab's empty state. Any
 * other failure (5xx, network) shows the usual error with Retry.
 */
export function TimetableTab({ member }: { member: Staff }) {
  const { timetable } = useStaffNameLoads()
  const view = timetableTabView(timetable)
  if (view === 'loading') return <PageSkeleton />
  if (view === 'error') return <ErrorFallback onRetry={timetable.retry} />
  return <TimetableGrid member={member} />
}

/** What the Timetable tab shows for its load: a 403 counts as "no timetable" (the grid's empty state), as allowRefused. */
export function timetableTabView(loader: Loader): 'loading' | 'error' | 'grid' {
  const l = allowRefused(loader)
  return l.status === 'pending' ? 'loading' : l.status === 'error' ? 'error' : 'grid'
}

function TimetableGrid({ member }: { member: Staff }) {
  useLiveData()
  const navigate = useNavigate()
  if (member.type !== 'teaching') {
    return <EmptyState module="aca" title="No teaching timetable" description="Non-teaching staff don't take periods. Their duty roster is kept in HR." />
  }
  const slots = getTeacherTimetable(member.id)
  if (!slots.length) {
    return (
      <EmptyState
        module="aca"
        title="No periods assigned yet"
        description={`${member.name.split(' ')[0]}'s periods appear here once they're added to the timetable.`}
        action={{ label: 'Open timetable', onClick: () => navigate('/admin/timetable') }}
      />
    )
  }
  const n = slots.length
  const scale = Math.max(PERIOD_NORM, n) + 4
  const perDay = DAYS.map((_, i) => slots.filter((s) => s.day === i + 1).length)
  const todayCol = TODAY.getDay() // 1 = Monday … 6 = Saturday
  const at = (dayNo: number, period: number) => slots.find((s) => s.day === dayNo && s.period === period)

  return (
    <div className="flex flex-col gap-6">
      <section aria-label="Workload" className="rounded-card border border-line bg-paper p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-3xl font-extrabold tracking-tight text-ink tabular-nums">{n} periods/week</p>
            <p className="text-sm text-ink3">
              {n < PERIOD_NORM ? `${PERIOD_NORM - n} below` : n > PERIOD_NORM ? `${n - PERIOD_NORM} above` : 'At'} the school norm of {PERIOD_NORM}
            </p>
          </div>
          <p className="text-sm text-ink2 tabular-nums">{DAYS.map((d, i) => `${d} ${perDay[i]}`).join(' · ')}</p>
        </div>
        <div role="img" aria-label={`${n} periods against a norm of ${PERIOD_NORM}`} className="relative mt-4 h-2.5 rounded-full bg-paper2 ring-1 ring-line ring-inset">
          <div className="h-full rounded-full bg-aca" style={{ width: `${(n / scale) * 100}%` }} />
          <span className="absolute top-1/2 h-4 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink ring-2 ring-paper" style={{ left: `${(PERIOD_NORM / scale) * 100}%` }} />
        </div>
        <div className="relative mt-1.5 h-4 text-xs text-ink3">
          <span className="absolute left-0">0</span>
          <span className="absolute -translate-x-1/2" style={{ left: `${(PERIOD_NORM / scale) * 100}%` }}>
            Norm {PERIOD_NORM}
          </span>
          <span className="absolute right-0">{scale}</span>
        </div>
      </section>

      <div className="overflow-x-auto rounded-card border border-line bg-paper">
        <table className="w-full min-w-[720px] border-separate border-spacing-0 text-sm" aria-label={`${member.name}'s timetable`}>
          <thead>
            <tr className="bg-paper2 text-xs text-ink2">
              <th scope="col" className="h-10 w-24 px-3 text-left font-bold shadow-[inset_0_-1px_0_var(--color-line)]">
                Period
              </th>
              {DAYS.map((d, i) => (
                <th key={d} scope="col" className={cn('px-3 text-left font-bold shadow-[inset_0_-1px_0_var(--color-line)]', i + 1 === todayCol && 'bg-role-tint text-role')}>
                  {d}
                  {i + 1 === todayCol && ' · today'}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {bellSchedule.map((b) => (
              <Fragment key={b.period}>
                <tr>
                  <th scope="row" className="border-b border-line px-3 py-2 text-left align-top">
                    <span className="block font-bold text-ink">P{b.period}</span>
                    <span className="block text-xs font-normal text-ink3 tabular-nums">{b.startTime}</span>
                  </th>
                  {DAYS.map((d, i) => {
                    const s = at(i + 1, b.period)
                    return (
                      <td key={d} className={cn('border-b border-line px-2 py-1.5 align-top', i + 1 === todayCol && 'bg-role-tint/40')}>
                        {s ? (
                          <span className="block rounded-control bg-aca-tint px-2 py-1.5">
                            <span className="block text-xs font-bold text-aca">{sectionName(s.sectionId) ?? '—'}</span>
                            <span className="block text-xs text-ink2">
                              {[subjectName(s.subjectId) ?? '—', s.room].filter(Boolean).join(' · ')}
                            </span>
                          </span>
                        ) : (
                          <span className="block px-2 py-1.5 text-xs text-ink3">Free</span>
                        )}
                      </td>
                    )
                  })}
                </tr>
                {b.period === lunchBreak.afterPeriod && (
                  <tr>
                    <td colSpan={7} className="border-b border-line bg-paper2 px-3 py-1.5 text-xs font-semibold tracking-wide text-ink3 uppercase">
                      Lunch · {lunchBreak.startTime}–{lunchBreak.endTime}
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ── Payroll ───────────────────────────────────────────────────────────────────
function Lines({ items, total, totalLabel }: { items: LineItem[]; total: number; totalLabel: string }) {
  return (
    <>
      {items.map((i) => (
        <div key={i.name} className="flex justify-between px-5 py-2 text-sm">
          <dt className="text-ink2">{i.name}</dt>
          <dd className="text-ink tabular-nums">{formatPay(i.amount)}</dd>
        </div>
      ))}
      <div className="flex justify-between bg-paper2 px-5 py-2.5 text-sm font-bold text-ink">
        <dt>{totalLabel}</dt>
        <dd className="tabular-nums">{formatPay(total)}</dd>
      </div>
    </>
  )
}

const netOf = (s: Staff['salary']) => s.basic + sum(s.allowances) - sum(s.deductions)

/** Salary structure from the staff record (the one source the payslips and payroll use); the template comes from HR. */
export function PayrollTab({ member }: { member: Staff }) {
  useLiveData()
  const navigate = useNavigate()
  const [editing, setEditing] = useState(false)
  const [viewing, setViewing] = useState<PayslipView | null>(null)
  const role = useSession((s) => s.currentRole)
  const apiSession = useDataSource() === 'api'
  const seesPay = canSeeSalaries(role)
  const mayManage = useCan('payroll.manage')
  // Prompt 29: the person's structure (with HR's templates) and locked payslips from the API; nothing is asked for
  // when the role may not see pay.
  const status = useStaffPayrollStatus(member.id, seesPay)
  if (!seesPay) return <SalariesHidden />
  // A real session: pay that isn't known is never drawn as ₹0. Refused, still loading, failed, or no structure yet.
  if (apiSession && salarySetupRefused()) {
    return <EmptyState module="hr" title="Not shown for your role" description="Salary figures are limited to roles that may see salaries." />
  }
  if (apiSession && !salarySetupLoaded()) {
    return status.failed ? (
      <EmptyState module="hr" title="Pay couldn't be loaded" description="The salary structure and payslips didn't load." action={{ label: 'Try again', onClick: status.retry }} />
    ) : (
      <div className="flex flex-col gap-3" role="status" aria-label="Loading pay">
        <Skeleton className="h-40 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    )
  }
  const structured = !apiSession || hasStructure(member.id)
  const templates = getSalaryTemplates()
  // A real session: the pay the API's structure gives this month (never the mock's, never the staff record's guess).
  const salary = apiSession ? getStaffSalary(member.id) : member.salary
  const earnings = [{ name: 'Basic', amount: salary.basic }, ...salary.allowances]
  const gross = sum(earnings)
  const deductions = sum(salary.deductions)
  const net = gross - deductions
  const slips = getPayslipsFor(member.id).filter((p) => p.month >= member.joiningDate.slice(0, 7))
  const latest = slips[0]
  const { current, upcoming } = getSalaryAssignment(member.id)
  const currentTemplate = templates.find((t) => t.id === current?.templateId)
  const upcomingTemplate = templates.find((t) => t.id === upcoming?.templateId)
  const templateChanges = (currentTemplate?.changes ?? []).filter((c) => c.effectiveFrom > (apiSession ? hrToday() : TODAY_ISO))

  const columns: Column<PayslipView>[] = [
    { id: 'month', header: 'Month', accessor: (p) => p.month, sortable: true, cell: (p) => <span className="font-semibold">{formatMonthYear(p.month)}</span> },
    { id: 'gross', header: 'Gross', align: 'right', accessor: (p) => p.gross, cell: (p) => <MoneyText amount={p.gross} tone="muted" /> },
    { id: 'deductions', header: 'Deductions', align: 'right', accessor: (p) => p.totalDeductions, cell: (p) => <MoneyText amount={p.totalDeductions} tone="muted" /> },
    { id: 'net', header: 'Net pay', align: 'right', accessor: (p) => p.net, cell: (p) => <MoneyText amount={p.net} /> },
    { id: 'paid', header: 'Paid on', cell: (p) => <span className="whitespace-nowrap text-ink2">{day(p.paidOn)}</span> },
    {
      id: 'actions',
      header: '',
      align: 'right',
      cell: (p) => (
        <span className="inline-flex gap-2">
          <Button size="sm" variant="outline" onClick={() => setViewing(p)}>
            <Eye />
            View
          </Button>
          <Button size="sm" variant="outline" onClick={() => navigate(`/print/payslip/${p.id}`)}>
            <Printer />
            Print
          </Button>
        </span>
      ),
    },
  ]

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="flex flex-col gap-4">
        <SectionCard
          title="Salary structure"
          aside={currentTemplate ? `${currentTemplate.name} · since ${day(current!.effectiveFrom)}` : 'Monthly'}
          action={
            (!apiSession || mayManage) && (
              <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                <Pencil />
                Edit structure
              </Button>
            )
          }
        >
          {structured ? (
          <dl aria-label="Salary structure">
            <p className="px-5 pt-3 pb-1 text-xs font-bold tracking-wide text-ink3 uppercase">Earnings</p>
            <Lines items={earnings} total={gross} totalLabel="Gross" />
            <p className="px-5 pt-3 pb-1 text-xs font-bold tracking-wide text-ink3 uppercase">Deductions</p>
            <Lines items={salary.deductions} total={deductions} totalLabel="Total deductions" />
            <div className="flex items-baseline justify-between bg-fin-tint px-5 py-3.5">
              <dt className="text-sm font-bold text-ink">Net pay</dt>
              <dd className="text-2xl font-extrabold text-fin tabular-nums">{formatPay(net)}</dd>
            </div>
          </dl>
          ) : (
            <EmptyState compact module="hr" title="No salary structure yet" description="This person is not on a payroll run until a structure is assigned." />
          )}
          <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3 text-xs text-ink3">
            {!structured ? (
              <span>Assign a structure to put this person on payroll.</span>
            ) : latest ? (
              latest.net === net ? (
                <StatusPill variant="good" size="sm">
                  Matches the {formatMonthYear(latest.month)} payslip
                </StatusPill>
              ) : (
                <StatusPill variant="warn" size="sm">
                  Differs from the {formatMonthYear(latest.month)} payslip
                </StatusPill>
              )
            ) : (
              <span>No payslip yet</span>
            )}
          </div>
        </SectionCard>

        {upcoming && upcomingTemplate && (
          <section aria-label="Upcoming salary change" className="rounded-card border border-line bg-paper p-4 text-sm">
            {(() => {
              const next = apiSession ? getStaffSalary(member.id, 'upcoming') : salaryFromTemplate(upcomingTemplate, member.salary.basic)
              const nextNet = netOf(next)
              return (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusPill variant="neutral" size="sm">
                      From {day(upcoming.effectiveFrom)}
                    </StatusPill>
                    <span className="font-semibold text-ink">
                      {upcomingTemplate.name} structure · net {formatINR(nextNet)}
                    </span>
                  </div>
                  <p className="mt-1 text-ink2">
                    {nextNet === net ? 'Same net pay' : `${nextNet > net ? '+' : '−'}${formatINR(Math.abs(nextNet - net))} a month in net pay`} on {next.basic === salary.basic ? 'the same' : 'a'} basic of {formatINR(next.basic)}.
                  </p>
                  <p className="mt-1 text-xs text-ink3">Payroll picks it up from the {formatMonthYear(upcoming.effectiveFrom.slice(0, 7))} run.</p>
                </>
              )
            })()}
          </section>
        )}
        {templateChanges.map((c) => (
          <p key={c.id} className="rounded-control bg-paper2 px-3 py-2.5 text-sm text-ink2">
            {currentTemplate?.name} components change from {day(c.effectiveFrom)}: {c.summary}.
          </p>
        ))}

        <p className="text-xs text-ink3">
          Salary runs, template components, statutory deductions and bank files are in{' '}
          <Link to="/admin/hr" className="rounded-sm font-semibold text-role hover:underline">
            Payroll
          </Link>
          .
        </p>
      </div>

      <DataTable
        label={`Payslips for ${member.name}`}
        data={slips}
        columns={columns}
        getRowId={(p) => p.id}
        pagination={false}
        controls={false}
        emptyState={<EmptyState compact module="hr" title="No payslips yet" description="The first payslip comes with the next salary run after the joining date." />}
      />

      <EditStructurePanel member={member} open={editing} onOpenChange={setEditing} />
      <SidePanel open={viewing !== null} onOpenChange={(o) => !o && setViewing(null)} title={viewing ? `Payslip · ${formatMonthYear(viewing.month)}` : 'Payslip'} description={viewing ? `${member.name} · paid on ${day(viewing.paidOn)}` : undefined}>
        {viewing && (
          <dl className="overflow-hidden rounded-card border border-line">
            <p className="px-5 pt-3 pb-1 text-xs font-bold tracking-wide text-ink3 uppercase">Earnings</p>
            <Lines items={viewing.earnings} total={viewing.gross} totalLabel="Gross" />
            <p className="px-5 pt-3 pb-1 text-xs font-bold tracking-wide text-ink3 uppercase">Deductions</p>
            <Lines items={viewing.deductions} total={viewing.totalDeductions} totalLabel="Total deductions" />
            <div className="bg-fin-tint px-5 py-3.5">
              <dt className="text-sm font-bold text-ink">Net pay</dt>
              <dd className="text-2xl font-extrabold text-fin tabular-nums">{formatPay(viewing.net)}</dd>
              <dd className="text-xs text-ink3">{amountInWords(viewing.net)}</dd>
            </div>
          </dl>
        )}
      </SidePanel>
    </div>
  )
}

/** The next three payroll months, starting with HR's earliest effective date. */
const EFFECTIVE_MONTHS = [0, 1, 2].map((n) => {
  const start = parseISODate(NEXT_EFFECTIVE)
  const d = new Date(start.getFullYear(), start.getMonth() + n, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
})

/** Moves a staff member to one of HR's salary templates from a future payroll month (assignSalaryTemplate). */
function EditStructurePanel({ member, open, onOpenChange }: { member: Staff; open: boolean; onOpenChange: (open: boolean) => void }) {
  const apiSession = useDataSource() === 'api'
  const templates = getSalaryTemplates()
  const { assignSalaryTemplate: assign } = usePayrollActions()
  const { current, upcoming } = getSalaryAssignment(member.id)
  // A real session: the three months from the earliest the server takes (after the latest locked run).
  // Never the mock's months in a real session: until the server's setup has loaded there is nothing to choose.
  const months = apiSession ? cachedEffectiveMonths() : EFFECTIVE_MONTHS
  const noMonth = apiSession ? '' : EFFECTIVE_MONTHS[0]
  const salary = apiSession ? getStaffSalary(member.id) : member.salary
  const [templateId, setTemplateId] = useState<SalaryTemplateId | ''>('')
  const [effectiveFrom, setEffectiveFrom] = useState(months[0] ?? noMonth)
  const [submitted, setSubmitted] = useState(false)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!open) return
    setTemplateId(upcoming?.templateId ?? current?.templateId ?? '')
    setEffectiveFrom(upcoming && months.includes(upcoming.effectiveFrom) ? upcoming.effectiveFrom : (months[0] ?? noMonth))
    setSubmitted(false)
    // Reset when the panel opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const template = templates.find((t) => t.id === templateId)
  const preview = template ? previewSalaryFor(template.id, salary.basic, member.id) : undefined
  const currentNet = netOf(salary)
  const error = !templateId ? 'Choose a structure.' : templateId === current?.templateId && !upcoming ? `${member.name.split(' ')[0]} is already on ${template?.name}.` : ''

  async function submit() {
    setSubmitted(true)
    if (error || !templateId || saving || !effectiveFrom) return
    setSaving(true)
    try {
      await assign(member.id, templateId, effectiveFrom)
    } catch (e) {
      // The server's reason (your own pay, a locked month): the panel stays open.
      toast.error('Salary structure not saved', { description: actionErrorMessage(e) })
      return
    } finally {
      setSaving(false)
    }
    onOpenChange(false)
    toast.success('Salary structure saved', { description: `${member.name} · ${template?.name} from ${formatDate(parseISODate(effectiveFrom), { year: true })}` })
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Edit salary structure"
      description={`${member.name} · ${member.employeeId}`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={saving || !effectiveFrom} onClick={() => void submit()}>
            Save structure
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Structure" htmlFor="sal-template" error={submitted ? error : ''} hint="HR's templates. Their components are edited in Payroll → Structures.">
          <Select value={templateId} onValueChange={(v) => setTemplateId(v as SalaryTemplateId)}>
            <SelectTrigger id="sal-template" className="w-full">
              <SelectValue placeholder="Choose a structure" />
            </SelectTrigger>
            <SelectContent>
              {templates.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.name} · {t.description}
                  {t.id === current?.templateId ? ' (current)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Effective from" htmlFor="sal-from" hint="From a future payroll month, so the open run and past payslips don't change.">
          <Select value={effectiveFrom} onValueChange={setEffectiveFrom}>
            <SelectTrigger id="sal-from" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {months.map((m) => (
                <SelectItem key={m} value={m}>
                  {formatDate(parseISODate(m), { year: true })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {preview && (
          <section aria-label="New structure" className="rounded-card border border-line">
            <ul className="divide-y divide-line text-sm">
              {[{ name: 'Basic', amount: preview.basic }, ...preview.allowances].map((a) => (
                <li key={a.name} className="flex justify-between px-4 py-2">
                  <span className="text-ink2">{a.name}</span>
                  <span className="text-ink tabular-nums">{formatINR(a.amount)}</span>
                </li>
              ))}
              {preview.deductions.map((d) => (
                <li key={d.name} className="flex justify-between px-4 py-2">
                  <span className="text-ink2">{d.name}</span>
                  <span className="text-ink tabular-nums">−{formatINR(d.amount)}</span>
                </li>
              ))}
              <li className="flex justify-between bg-fin-tint px-4 py-3 font-extrabold text-fin">
                <span>Net pay</span>
                <span className="tabular-nums">{formatINR(netOf(preview))}</span>
              </li>
            </ul>
          </section>
        )}
        {preview && (
          <p className="text-sm text-ink2">
            {netOf(preview) === currentNet ? 'Same net pay as today.' : `${netOf(preview) > currentNet ? '+' : '−'}${formatINR(Math.abs(netOf(preview) - currentNet))} a month against today's ${formatINR(currentNet)}.`} Basic pay stays{' '}
            {formatINR(member.salary.basic)} (from the staff record).
          </p>
        )}
      </div>
    </SidePanel>
  )
}

// ── Appraisal ─────────────────────────────────────────────────────────────────
const RATING: Record<StaffObservation['rating'], StatusKey> = { Excellent: 'good', Good: 'neutral', 'Needs support': 'warn' }
const gapVariant = (gap: number): StatusKey => (gap > 10 ? 'bad' : gap >= 5 ? 'warn' : gap > 0 ? 'neutral' : 'good')

export function AppraisalTab({ member }: { member: Staff }) {
  useLiveData()
  useSyllabusPlansLoader()
  // The plans' subject names (the school's timetable), without holding up the tab.
  useStaffNameLoads()
  const navigate = useNavigate()
  const [adding, setAdding] = useState(false)
  const observations = getStaffObservations(member.id)
  const plans = getSchoolSyllabus().filter((r) => r.teacherId === member.id)
  const onTrack = plans.filter((p) => p.gap <= 5).length

  const obsColumns: Column<StaffObservation>[] = [
    { id: 'date', header: 'Date', accessor: (o) => o.date, sortable: true, width: '120px', cell: (o) => <span className="whitespace-nowrap">{day(o.date)}</span> },
    { id: 'by', header: 'By', accessor: (o) => o.by, width: '130px' },
    { id: 'context', header: 'Class', accessor: (o) => o.context, width: '150px' },
    {
      id: 'rating',
      header: 'Rating',
      width: '130px',
      cell: (o) => (
        <StatusPill variant={RATING[o.rating]} size="sm">
          {o.rating}
        </StatusPill>
      ),
    },
    { id: 'notes', header: 'Notes', cell: (o) => <span className="block py-1 text-ink2">{o.notes}</span> },
  ]
  const planColumns: Column<SyllabusGapRow>[] = [
    { id: 'class', header: 'Class · subject', cell: (r) => <span className="font-semibold">{`${sectionName(r.sectionId) ?? '—'} · ${subjectName(r.subjectId) ?? '—'}`}</span> },
    { id: 'expected', header: 'Expected', align: 'right', cell: (r) => <span className="text-ink2 tabular-nums">{r.expectedPct}%</span> },
    { id: 'actual', header: 'Actual', align: 'right', cell: (r) => <span className="font-semibold tabular-nums">{r.actualPct}%</span> },
    {
      id: 'gap',
      header: 'Pacing',
      cell: (r) => (
        <StatusPill variant={gapVariant(r.gap)} size="sm">
          {r.gap > 0 ? `${r.gap}% behind` : 'On track'}
        </StatusPill>
      ),
    },
    { id: 'updated', header: 'Last updated', cell: (r) => <span className="text-ink2">{r.lastUpdated ? day(r.lastUpdated) : '—'}</span> },
  ]

  return (
    <div className="flex flex-col gap-6">
      <SectionCard
        title="Observations"
        aside={observations.length ? String(observations.length) : undefined}
        action={
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus />
            Add observation
          </Button>
        }
      >
        <DataTable
          label="Observations"
          data={observations}
          columns={obsColumns}
          getRowId={(o) => o.id}
          pagination={false}
          controls={false}
          className="[&>div]:rounded-none [&>div]:border-0"
          emptyState={
            <EmptyState
              compact
              module="rep"
              title="No observations yet"
              description="Add an observation after a classroom visit. It counts towards the annual appraisal."
              action={{ label: 'Add observation', onClick: () => setAdding(true) }}
            />
          }
        />
      </SectionCard>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <SectionCard title="Syllabus pacing" aside={plans.length ? `${onTrack} of ${plans.length} plans on track` : undefined}>
          {plans.length ? (
            <DataTable label="Syllabus pacing" data={plans} columns={planColumns} getRowId={(r) => r.id} pagination={false} controls={false} className="[&>div]:rounded-none [&>div]:border-0" />
          ) : (
            <EmptyState
              compact
              module="aca"
              title="No syllabus plans tracked"
              description="Plans appear here once the teacher's classes are set up in Academics."
              action={{ label: 'Open Academics', onClick: () => navigate('/admin/academics') }}
            />
          )}
        </SectionCard>
        <SectionCard title="Parent feedback">
          <EmptyState
            compact
            module="com"
            title="Collected in the Term 3 survey"
            description="Parents rate each teacher in the Term 3 survey. The results appear here."
            action={{ label: 'Schedule the survey', onClick: () => toast.success('Survey scheduled', { description: `Opens on ${formatDate(parseISODate(NEXT_EFFECTIVE), { year: true })} for ${member.name.split(' ')[0]}'s classes` }) }}
          />
        </SectionCard>
      </div>

      <AddObservationPanel member={member} open={adding} onOpenChange={setAdding} />
    </div>
  )
}

function AddObservationPanel({ member, open, onOpenChange }: { member: Staff; open: boolean; onOpenChange: (open: boolean) => void }) {
  const add = useDataStore((s) => s.addStaffObservation)
  const by = useStaffName()
  const subject = member.subjectIds.map(subjectName).find(Boolean)
  const contexts = [...member.sectionIds.map(sectionName).filter((sec): sec is string => Boolean(sec)).map((sec) => `${sec}${subject ? ` ${subject}` : ''}`), 'General']
  const [date, setDate] = useState(TODAY_ISO)
  // The person's pick, else the first class: worked out on each render, so the default follows the section names
  // when they arrive after the panel first rendered.
  const [picked, setContext] = useState<string | null>(null)
  const context = picked !== null && contexts.includes(picked) ? picked : contexts[0]!
  const [rating, setRating] = useState<StaffObservation['rating']>('Good')
  const [notes, setNotes] = useState('')
  const [submitted, setSubmitted] = useState(false)
  useEffect(() => {
    if (!open) return
    setDate(TODAY_ISO)
    setContext(null)
    setRating('Good')
    setNotes('')
    setSubmitted(false)
    // Reset when the panel opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const error = notes.trim() ? '' : 'Write what you saw and what to work on.'
  function submit() {
    setSubmitted(true)
    if (error) return
    add({ staffId: member.id, date, by, context, rating, notes: notes.trim() })
    onOpenChange(false)
    toast.success('Observation added', { description: `${member.name} · ${context} · ${rating}` })
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Add observation"
      description={member.name}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit}>Add observation</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date" htmlFor="obs-date">
            <Input id="obs-date" type="date" max={TODAY_ISO} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
          </Field>
          <Field label="Class" htmlFor="obs-context">
            <Select value={context} onValueChange={setContext}>
              <SelectTrigger id="obs-context" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {contexts.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
        <Field label="Rating" htmlFor="obs-rating">
          <Select value={rating} onValueChange={(v) => setRating(v as StaffObservation['rating'])}>
            <SelectTrigger id="obs-rating" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(RATING) as StaffObservation['rating'][]).map((r) => (
                <SelectItem key={r} value={r}>
                  {r}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Notes" htmlFor="obs-notes" error={submitted ? error : ''}>
          <Textarea id="obs-notes" rows={5} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </div>
    </SidePanel>
  )
}
