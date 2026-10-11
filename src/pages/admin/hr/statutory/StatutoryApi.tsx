import { useState } from 'react'
import { Download } from 'lucide-react'
import { monthLabel } from '@shared/payroll'
import { STATUTORY_FILE_LABEL, type ApiForm16Row, type ApiStatutoryMonth, type Form16Status, type StatutoryExportBody, type StatutoryExportKind } from '@shared/statutory'
import type { StatusKey } from '@/lib/design'
import { formatDate, parseISODate } from '@/lib/format'
import { useCan } from '@/lib/permissions'
import { useLiveData } from '@/store'
import { actionErrorMessage } from '@/data/people/actions'
import { cachedPayrollRuns, formatPay } from '@/data/payroll/read'
import { useForm16, useStatutoryActions, useStatutoryMonth } from '@/data/statutory/hooks'
import { DataTable, EmptyState, FilterBar, Skeleton, StatusPill, toast, type Column, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { StatutoryIdentifiers } from './StatutoryIdentifiers'
import { StatutoryRules } from './StatutoryRules'
import { StatutoryTds } from './StatutoryTds'

const rupees = (paise: number) => formatPay(paise / 100)
const due = (iso: string | null) => (iso ? `Due by ${formatDate(parseISODate(iso))}` : '')
const people = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

const STATE_NOTE: Record<ApiStatutoryMonth['state'], (month: string) => string> = {
  final: (m) => `Totals for ${m}, from the locked payroll run. They equal the run's PF, ESI, PT and TDS columns.`,
  provisional: (m) => `${m} is calculated but not locked: these figures can still change, and no file can be made yet.`,
  not_run: (m) => `Payroll has not been run for ${m}. Run and lock it under Payroll run; its figures then appear here.`,
  not_recorded: (m) => `${m} was locked before statutory records were kept: its payslips are unchanged, and no file can be made from it.`,
}

const FORM16: Record<Form16Status, { variant: StatusKey; label: string }> = {
  ready: { variant: 'good', label: 'Data ready' },
  pan_missing: { variant: 'bad', label: 'PAN missing' },
  not_required: { variant: 'neutral', label: 'Not required' },
}

/**
 * HR → Statutory on the API (Prompt 30): a payroll month's EPF, ESI, professional tax and TDS as its run recorded
 * them, the files of a locked month, who is missing what a file needs, Form 16's list, and (for the payroll office)
 * staff identifiers, TDS by hand and the dated rules. Nothing here is the demo's mock data.
 */
export function StatutoryApi() {
  useLiveData()
  const canExport = useCan('payroll.export')
  const canManage = useCan('payroll.manage')
  const { download } = useStatutoryActions()
  const runs = cachedPayrollRuns().filter((r) => r.apiId)
  const months = runs.map((r) => r.month).sort().reverse()
  const latestLocked = [...runs].reverse().find((r) => r.status === 'processed')?.month
  const [chosen, setChosen] = useState<string | undefined>()
  const month = chosen && months.includes(chosen) ? chosen : (latestLocked ?? months[0])
  const query = useStatutoryMonth(month)
  const [busy, setBusy] = useState<string | null>(null)
  const m = query.data

  /** `note`: what the file leaves out (said on the card too), repeated in the toast. */
  async function get(body: StatutoryExportBody, label: string, key: string, forMonth: string | null, extra: { employeeId?: string; note?: string } = {}) {
    if (busy) return
    setBusy(key)
    try {
      const name = await download(body, forMonth, extra.employeeId)
      toast.success(`${label} downloaded`, { description: extra.note ? `${name} · ${extra.note}` : name })
    } catch (error) {
      toast.error(`${label} not downloaded`, { description: actionErrorMessage(error) })
    } finally {
      setBusy(null)
    }
  }

  if (!months.length) {
    return (
      <div className="flex flex-col gap-8">
        <EmptyState module="hr" title="No payroll month yet" description="Run and lock a payroll month under Payroll run. Its EPF, ESI, professional tax and TDS, and their files, then appear here." />
        {canManage && <StatutoryTds />}
        {canManage && <StatutoryIdentifiers />}
        <StatutoryRules />
      </div>
    )
  }

  // What a file leaves out, as identifiers stand now: said beside its button and in its toast, never silently.
  const leftOut: Partial<Record<StatutoryExportKind, string>> = {}
  if (m && m.epf.inFile.members < m.epf.members) {
    const missing = m.epf.members - m.epf.inFile.members
    leftOut.epf_ecr = `The ECR file has ${m.epf.inFile.members} of ${people(m.epf.members, 'member')} (${rupees(m.epf.inFile.employeePaise)} employee share): ${missing} ${missing === 1 ? 'has' : 'have'} no UAN on file`
  }
  if (m && m.esi.inFile.members < m.esi.members) {
    const missing = m.esi.members - m.esi.inFile.members
    leftOut.esi = `The file's rows have ${m.esi.inFile.members} of ${people(m.esi.members, 'member')} (${rupees(m.esi.inFile.employeePaise)} employee share): ${missing} with no ESI IP number ${missing === 1 ? 'is' : 'are'} listed after the total`
  }
  const noPan = m ? m.exceptions.filter((x) => x.code === 'pan_missing').length : 0
  if (noPan) leftOut.tds = `${people(noPan, 'person', 'people')} with no PAN ${noPan === 1 ? 'is' : 'are'} in the file, marked "PAN not on file"`
  const runFile = (kind: StatutoryExportKind) => (m?.run ? () => void get({ kind, runId: m.run!.id }, STATUTORY_FILE_LABEL[kind], kind, m.month, { note: leftOut[kind] }) : undefined)
  const cards = m
    ? [
        {
          kind: 'epf_ecr' as const,
          name: 'EPF',
          amount: m.epf.employeePaise + m.epf.employerPaise,
          detail: `Employee ${rupees(m.epf.employeePaise)} + employer ${rupees(m.epf.employerPaise)}${m.epf.employerEpsPaise ? ` (pension ${rupees(m.epf.employerEpsPaise)}, provident fund ${rupees(m.epf.employerEpfPaise)})` : ''} · ${people(m.epf.members, 'member')}`,
          due: due(m.epf.dueOn),
          action: 'Download ECR file',
        },
        {
          kind: 'esi' as const,
          name: 'ESI',
          amount: m.esi.employeePaise + m.esi.employerPaise,
          detail: m.esi.members
            ? `Employee ${rupees(m.esi.employeePaise)} + employer ${rupees(m.esi.employerPaise)} · ${people(m.esi.members, 'member')}`
            : m.rules.esi?.enabled
              ? `Nobody's monthly pay is ${rupees(m.rules.esi.wageCeilingPaise)} or less, so no ESI is due`
              : 'ESI is switched off for this school. If the school is covered, switch it on under Rules below',
          due: due(m.esi.dueOn),
          action: 'Download ESI contribution file',
        },
        {
          kind: 'pt' as const,
          name: 'Professional Tax',
          amount: m.pt.amountPaise,
          detail: `${people(m.pt.members, 'person', 'people')} · ${m.pt.state ?? 'state not set'}`,
          due: due(m.pt.dueOn),
          action: 'Download PT statement',
        },
        {
          kind: 'tds' as const,
          name: 'TDS',
          amount: m.tds.amountPaise,
          detail: `${people(m.tds.members, 'person', 'people')} · section 192 (salaries), entered by hand`,
          due: '',
          action: 'Download TDS statement',
        },
      ]
    : []

  return (
    <div className="flex flex-col gap-8">
      <section aria-label="Month figures" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Select value={month} onValueChange={setChosen}>
            <SelectTrigger aria-label="Payroll month" className="w-52 bg-paper">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {months.map((mo) => (
                <SelectItem key={mo} value={mo}>
                  {monthLabel(mo)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {m && (
            <StatusPill variant={m.state === 'final' ? 'good' : m.state === 'provisional' ? 'warn' : 'neutral'}>
              {m.state === 'final' ? 'Locked' : m.state === 'provisional' ? 'Not locked yet' : m.state === 'not_run' ? 'Not run' : 'No statutory record'}
            </StatusPill>
          )}
        </div>
        {query.isPending ? (
          <Skeleton className="h-40 w-full" />
        ) : !m ? (
          <EmptyState compact module="hr" title="Couldn't load the month" description="Check the connection and try again." action={{ label: 'Try again', onClick: () => void query.refetch() }} />
        ) : (
          <>
            <p className="text-sm text-ink3">{STATE_NOTE[m.state](monthLabel(m.month))}</p>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {cards.map((c) => {
                const blocked = m.blocked[c.kind]
                return (
                  <section key={c.kind} aria-labelledby={`stat-${c.kind}`} className="flex flex-col rounded-card border border-line bg-paper p-4">
                    <div className="flex items-baseline justify-between gap-2">
                      <h3 id={`stat-${c.kind}`} className="text-sm font-bold text-ink">
                        {c.name}
                      </h3>
                      <span className="text-xs text-ink3">{c.due}</span>
                    </div>
                    <p className="mt-2 text-2xl font-extrabold text-hr tabular-nums">{rupees(c.amount)}</p>
                    <p className="mt-1 flex-1 text-xs text-ink3">{c.detail}</p>
                    {canExport &&
                      (blocked ? (
                        <p className="mt-3 text-xs text-ink2">{blocked}</p>
                      ) : (
                        <>
                          {leftOut[c.kind] && <p className="mt-3 text-xs font-medium text-ink">{leftOut[c.kind]}.</p>}
                          <Button variant="outline" size="sm" className="mt-3 self-start" disabled={busy !== null} onClick={runFile(c.kind)}>
                            <Download />
                            {c.action}
                          </Button>
                        </>
                      ))}
                  </section>
                )
              })}
            </div>
            {canExport && m.state === 'final' && (
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" disabled={busy !== null} onClick={runFile('register')}>
                  <Download />
                  Payroll register with statutory columns
                </Button>
                <Button variant="outline" size="sm" disabled={busy !== null} onClick={runFile('tally')}>
                  <Download />
                  Export to Tally (XML)
                </Button>
                {m.arrears.map((a) => (
                  <Button
                    key={a.forMonth}
                    variant="outline"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => void get({ kind: 'epf_ecr', runId: m.run!.id, forMonth: a.forMonth }, `ECR arrears file for ${monthLabel(a.forMonth)}`, `arrears-${a.forMonth}`, m.month)}
                  >
                    <Download />
                    ECR arrears file for {monthLabel(a.forMonth)}
                  </Button>
                ))}
              </div>
            )}
            {m.state === 'final' && (
              <p className="text-xs text-ink3">
                Files only: School OS does not sign in to or upload to EPFO, ESIC, the tax department or any portal. Each download is recorded in the audit log. Have your accountant check a file before it
                is filed.
              </p>
            )}
            {m.exceptions.length > 0 && (
              <section aria-labelledby="stat-exceptions" className="rounded-card border border-line bg-paper">
                <h3 id="stat-exceptions" className="border-b border-line px-4 py-2.5 text-sm font-bold text-ink">
                  Needs attention before filing ({m.exceptions.length})
                </h3>
                <ul className="divide-y divide-line">
                  {m.exceptions.map((x, i) => (
                    <li key={`${x.file}-${x.code}-${x.staff?.id ?? i}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                      <StatusPill variant={x.code === 'arrears' ? 'warn' : 'bad'} size="sm">
                        {STATUTORY_FILE_LABEL[x.file]}
                      </StatusPill>
                      {x.staff && (
                        <span className="font-semibold text-ink">
                          {x.staff.name} <span className="font-normal text-ink3">({x.staff.employeeId})</span>
                        </span>
                      )}
                      <span className="text-ink2">{x.detail}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </section>

      <Form16Section
        canExport={canExport}
        busy={busy !== null}
        onDownload={(body, label, employeeId) => void get(body, label, `form16-${body.staffId ?? 'all'}-${body.kind}-${body.quarter ?? ''}`, null, { employeeId })}
      />
      {canManage && <StatutoryTds />}
      {canManage && <StatutoryIdentifiers />}
      <StatutoryRules />
    </div>
  )
}

function Form16Section({ canExport, busy, onDownload }: { canExport: boolean; busy: boolean; onDownload: (body: StatutoryExportBody, label: string, employeeId?: string) => void }) {
  const [filters, setFilters] = useState<FilterValues>({})
  const fy = typeof filters.fy === 'string' && filters.fy ? filters.fy : undefined
  const query = useForm16(fy)
  const data = query.data
  const rows = (data?.rows ?? []).filter((r) => !filters.status || r.status === filters.status)
  const quarters = data ? ([1, 2, 3, 4] as const).filter((q) => data.monthsCovered.some((mo) => quarterIs(mo, q))) : []

  const columns: Column<ApiForm16Row>[] = [
    {
      id: 'staff',
      header: 'Staff',
      accessor: (f) => f.staff.name,
      sortable: true,
      hideable: false,
      cell: (f) => (
        <span>
          <span className="block font-semibold text-ink">{f.staff.name}</span>
          <span className="block text-xs text-ink3">{f.staff.employeeId}</span>
        </span>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      accessor: (f) => FORM16[f.status].label,
      sortable: true,
      cell: (f) => (
        <StatusPill variant={FORM16[f.status].variant} size="sm">
          {FORM16[f.status].label}
        </StatusPill>
      ),
    },
    { id: 'months', header: 'Months', accessor: (f) => f.months, align: 'right', sortable: true },
    { id: 'gross', header: 'Salary paid', accessor: (f) => f.grossPaise, align: 'right', sortable: true, cell: (f) => <span className="tabular-nums">{rupees(f.grossPaise)}</span> },
    { id: 'tds', header: 'Tax deducted', accessor: (f) => f.tdsPaise, align: 'right', sortable: true, cell: (f) => <span className="tabular-nums">{rupees(f.tdsPaise)}</span> },
    {
      id: 'actions',
      header: '',
      align: 'right',
      hideable: false,
      cell: (f) =>
        canExport && data && f.tdsPaise > 0 ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => onDownload({ kind: 'form16', fy: data.fy, staffId: f.staff.id }, `Form 16 data for ${f.staff.name}`, f.staff.employeeId)}>
            <Download />
            Download
          </Button>
        ) : null,
    },
  ]

  return (
    <section aria-labelledby="form16-title" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="form16-title" className="text-base font-bold text-ink">
          Form 16 {data ? `· ${data.fy}` : ''}
        </h2>
        {canExport && data && data.rows.some((r) => r.tdsPaise > 0) && (
          <div className="flex flex-wrap gap-2">
            {quarters.map((q) => (
              <Button key={q} variant="outline" size="sm" disabled={busy} onClick={() => onDownload({ kind: 'form24q', fy: data.fy, quarter: q }, `Form 24Q data for Q${q}`)}>
                <Download />
                Form 24Q data Q{q}
              </Button>
            ))}
            <Button variant="outline" size="sm" disabled={busy} onClick={() => onDownload({ kind: 'form16', fy: data.fy }, 'Form 16 data')}>
              <Download />
              Form 16 data (all)
            </Button>
          </div>
        )}
      </div>
      {data && (
        <p className="text-sm text-ink3">
          {data.monthsCovered.length
            ? `From the locked payroll months of ${data.fy}: ${data.monthsCovered.map(monthLabel).join(', ')}. School OS gives the data; the form itself is issued from the tax department's portal.`
            : `No payroll month of ${data.fy} is locked yet.`}
        </p>
      )}
      <DataTable
        label="Form 16"
        data={rows}
        columns={columns}
        getRowId={(f) => f.staff.id}
        defaultDensity="dense"
        toolbar={
          <FilterBar
            filters={[
              { type: 'select', id: 'fy', label: 'Year', options: (data?.years ?? []).map((y) => ({ value: y, label: y })) },
              { type: 'select', id: 'status', label: 'Status', options: Object.entries(FORM16).map(([value, s]) => ({ value, label: s.label })) },
            ]}
            values={filters}
            onChange={setFilters}
          />
        }
        emptyState={
          <EmptyState
            compact
            module="hr"
            title={query.isPending ? 'Loading…' : data?.rows.length ? 'No forms match' : 'Nothing yet'}
            description={data?.rows.length ? 'Clear the filters to see everyone.' : 'Lock a payroll month: everyone paid in it is listed here.'}
            action={data?.rows.length ? { label: 'Clear filters', onClick: () => setFilters({}) } : undefined}
          />
        }
      />
    </section>
  )
}

/** Whether a payroll month falls in a quarter of its financial year (April to June is 1). */
function quarterIs(month: string, quarter: 1 | 2 | 3 | 4): boolean {
  const m = Number(month.slice(5, 7))
  return (m >= 4 ? Math.floor((m - 4) / 3) + 1 : 4) === quarter
}
