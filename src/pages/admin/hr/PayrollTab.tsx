import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { FileDown, FileSpreadsheet, FileText, Lock } from 'lucide-react'
import { formatDate, formatINR, formatMonthYear, parseISODate } from '@/lib/format'
import { daysInMonth, getPayrollRows, getPayrollRun, getPayrollRuns, getStaff, getWorkingDays, payrollOpenMonth, payrollTotals, staffHasBank, type PayrollRow } from '@/mock'
import { useLiveData, useSession } from '@/store'
import { BestOnLarger, ConfirmDialog, DataTable, Dialog, EmptyState, MoneyText, SidePanel, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useDataSource } from '@/data/source'
import { useCan } from '@/lib/permissions'
import { newIdempotencyKey } from '@/lib/api'
import { actionErrorMessage } from '@/data/people/actions'
import { usePayrollActions } from '@/data/payroll/actions'
import { usePayrollMonthStatus } from '@/data/payroll/loaders'
import { useStatutoryActions } from '@/data/statutory/hooks'
import { asCachedRow, cachedNotOnPayroll, cachedPayrollRun, formatPay, payrollRefused, payrollRowsLoaded } from '@/data/payroll/read'
import type { CachedNotOnPayroll } from '@/store/payrollCache'
import { ApiPayslipPanel } from './PayrollRowPanel'
import { useYearWriteBlock } from '@/data/years/mode'

const money = (n: number) => (n ? <MoneyText amount={n} className="font-medium" /> : <span className="text-ink3">—</span>)

/**
 * Payroll run: month selector (July and August processed, September to run), the salary register with exceptions,
 * Preview → "Approve and lock", "Generate payslips", the bank transfer sheet and the Tally export. Processed months are read-only.
 */
export function PayrollTab() {
  const yearLock = useYearWriteBlock()
  useLiveData()
  const navigate = useNavigate()
  const user = useSession((s) => s.currentUser)
  const apiSession = useDataSource() === 'api'
  const { previewPayroll, lockPayroll, markPayslipsGenerated, discardPayroll, downloadBankSheet } = usePayrollActions()
  const { download: downloadStatutory } = useStatutoryActions()
  // A real session: the admin and the accountant run, lock and export payroll; the principal reads it (the API
  // refuses the rest).
  const mayManage = useCan('payroll.manage')
  const mayLock = useCan('payroll.lock')
  const mayExport = useCan('payroll.export')
  const canManage = !apiSession || mayManage
  const canLock = !apiSession || mayLock
  const canExport = !apiSession || mayExport
  const runs = getPayrollRuns()
  const [month, setMonth] = useState(payrollOpenMonth)
  // Prompt 29: the month's register from the API (its stored run, or the month worked out as it stands).
  const monthStatus = usePayrollMonthStatus(month)
  const apiRun = apiSession ? cachedPayrollRun(month) : undefined
  const calculated = apiRun?.apiStatus === 'calculated'
  const [busy, setBusy] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [shownDigest, setShownDigest] = useState<string | null>(null)
  const [generating, setGenerating] = useState(false)
  const [progress, setProgress] = useState(0)
  const [slipOf, setSlipOf] = useState<{ row?: PayrollRow; open: boolean }>({ open: false })
  // One Idempotency-Key per thing the person means to do: kept while the same attempt is retried (a lost answer then
  // replays, never runs twice), renewed once it succeeded; the lock's is renewed each time the dialog opens.
  const keys = useRef<Record<string, string>>({})
  const keyFor = (intent: string) => (keys.current[intent] ??= newIdempotencyKey())
  const done = (...intents: string[]) => intents.forEach((i) => delete keys.current[i])

  const run = getPayrollRun(month)
  const processed = run?.status === 'processed'
  const rows = getPayrollRows(month)
  const totals = payrollTotals(rows)
  // A real session: the register is known once the month has loaded (until then nothing is drawn as a figure), and
  // the dialog's totals are the stored run's own, the very figures the lock sends back.
  const known = !apiSession || payrollRowsLoaded(month)
  const refused = apiSession && payrollRefused()
  const notPaid = apiSession ? cachedNotOnPayroll(month) : []
  const shownTotals =
    apiSession && apiRun?.apiId
      ? { gross: formatPay(apiRun.gross), deductions: formatPay(apiRun.deductions), net: formatPay(apiRun.net), headcount: apiRun.headcount }
      : { gross: formatINR(totals.gross), deductions: formatINR(totals.deductions), net: formatINR(totals.net), headcount: totals.headcount }
  const withExceptions = rows.filter((r) => r.exceptions.length)
  const label = formatMonthYear(month)
  const withBank = rows.filter((r) => staffHasBank(r.staffId, r))
  const nameOf = (r: PayrollRow) => asCachedRow(r)?.staffName ?? getStaff(r.staffId)?.name
  const bankSummary = `${withBank.length} transfers · ${formatINR(withBank.reduce((s, r) => s + r.net, 0))}${rows.length > withBank.length ? ` · ${rows.length - withBank.length} without bank details, pay by cheque` : ''}`

  /** Runs an API write, then says so; a refusal shows the server's reason (and the figures are read again). */
  async function attempt(write: () => Promise<void>, failed: string): Promise<boolean> {
    if (busy) return false
    setBusy(true)
    try {
      await write()
      return true
    } catch (error) {
      toast.error(failed, { description: actionErrorMessage(error) })
      return false
    } finally {
      setBusy(false)
    }
  }

  // "Generate payslips": a short progress bar, then the payslips are ready.
  useEffect(() => {
    if (!generating) return
    const timer = setInterval(() => setProgress((p) => Math.min(100, p + 20)), 250)
    return () => clearInterval(timer)
  }, [generating])
  useEffect(() => {
    if (!generating || progress < 100) return
    void markPayslipsGenerated(month)
    setGenerating(false)
    toast.success('Payslips generated', { description: `${rows.length} payslips · ${label} · staff can see them on their Me page` })
  }, [generating, progress, markPayslipsGenerated, month, rows.length, label])

  /** After a refused write the figures were read again: what the month's run is now. */
  const statusNow = () => cachedPayrollRun(month)?.apiStatus

  async function approveAndLock() {
    // Exactly the run the dialog is showing: its fingerprint, net and headcount go back to the server.
    const shown = apiSession ? apiRun : undefined
    if (busy) return
    // Calculated again (by someone else) since the dialog opened: the figures on screen are the new ones now, so the
    // person looks again before anything is locked.
    if (apiSession && shown?.digest !== shownDigest) {
      setShownDigest(shown?.digest ?? null)
      toast.info(`${label} payroll was calculated again`, { description: 'Check the figures, then lock.' })
      return
    }
    setBusy(true)
    try {
      await lockPayroll(month, rows, user?.id ?? '', apiSession ? keyFor(`lock:${month}`) : undefined, shown)
    } catch (error) {
      // Locked all the same (someone else did, or this click's answer was lost): say so, never "not locked".
      if (apiSession && (statusNow() === 'locked' || statusNow() === 'published')) {
        done(`lock:${month}`)
        setPreviewOpen(false)
        toast.info(`${label} payroll is already locked`, { description: 'Nothing was locked twice.' })
        return
      }
      // A refusal (the figures changed since they were calculated or shown) keeps the dialog, on the new figures.
      toast.error(`${label} payroll not locked`, { description: actionErrorMessage(error) })
      return
    } finally {
      setBusy(false)
    }
    done(`lock:${month}`)
    setPreviewOpen(false)
    toast.success(`${label} payroll locked`, { description: `${shownTotals.headcount} staff · net ${shownTotals.net}` })
  }

  /** "Preview": a real session starts the month's run and works it out; the dialog then shows the stored totals. */
  async function openPreview() {
    if (apiSession) {
      if (!(await attempt(() => previewPayroll(month, keyFor(`create:${month}`), keyFor(`calculate:${month}`)), `${label} payroll not calculated`))) return
      // A new opening of the dialog is a new decision to lock.
      done(`create:${month}`, `calculate:${month}`, `lock:${month}`)
      // The calculation this opening of the dialog shows (its rows and exceptions were stored with it).
      setShownDigest(cachedPayrollRun(month)?.digest ?? null)
    }
    setPreviewOpen(true)
  }

  async function generatePayslips() {
    if (!apiSession) {
      setProgress(0)
      setGenerating(true)
      return
    }
    if (busy) return
    setBusy(true)
    try {
      await markPayslipsGenerated(month, keyFor(`publish:${month}`))
    } catch (error) {
      if (statusNow() === 'published') {
        done(`publish:${month}`)
        toast.info(`${label} payslips are already published`, { description: 'Nothing was published twice.' })
      } else toast.error('Payslips not generated', { description: actionErrorMessage(error) })
      return
    } finally {
      setBusy(false)
    }
    done(`publish:${month}`)
    toast.success('Payslips generated', { description: `${rows.length} payslips · ${label} · staff can see them on their Me page` })
  }

  async function bankSheet() {
    if (!apiSession) {
      toast.success('Bank transfer sheet downloaded', { description: bankSummary })
      return
    }
    let file = ''
    if (await attempt(async () => void (file = await downloadBankSheet(month)), 'Bank transfer sheet not downloaded')) {
      toast.success('Bank transfer sheet downloaded', { description: `${file} · ${bankSummary}` })
    }
  }

  /** The month's payroll journal for Tally, from the locked run (the server audits the download). */
  async function tallyExport(runId: string) {
    let file = ''
    if (await attempt(async () => void (file = await downloadStatutory({ kind: 'tally', runId }, month)), 'Tally export not downloaded')) {
      toast.success('Exported to Tally', { description: `${file} · salary journal · ${label}` })
    }
  }

  async function discard() {
    if (await attempt(() => discardPayroll(month, keyFor(`discard:${month}`)), `${label} run not discarded`)) {
      done(`discard:${month}`, `lock:${month}`)
      setDiscarding(false)
      toast.success(`${label} run discarded`, { description: 'Nothing was paid. Preview the month again when you are ready.' })
    }
  }

  const columns: Column<PayrollRow>[] = [
    {
      id: 'staff',
      header: 'Staff',
      accessor: (r) => nameOf(r),
      sortable: true,
      hideable: false,
      cell: (r) => {
        // A real session's row names the person as the run recorded them.
        const s = asCachedRow(r) ?? getStaff(r.staffId)
        return (
          <span className="block min-w-44">
            <span className="block font-semibold text-ink">{nameOf(r)}</span>
            <span className="block text-xs text-ink3">
              {s?.employeeId} · {s?.designation}
            </span>
          </span>
        )
      },
    },
    { id: 'days', header: 'Days paid', align: 'right', accessor: (r) => r.daysPaid, sortable: true, cell: (r) => <span className="tabular-nums">{r.daysPaid}</span> },
    {
      id: 'lop',
      header: 'LOP',
      align: 'right',
      accessor: (r) => r.lopDays,
      sortable: true,
      cell: (r) => (r.lopDays ? <span className="font-semibold text-ink tabular-nums">{r.lopDays}</span> : <span className="text-ink3">0</span>),
    },
    { id: 'basic', header: 'Basic', align: 'right', accessor: (r) => r.basic, sortable: true, cell: (r) => money(r.basic) },
    { id: 'allowances', header: 'Allowances', align: 'right', accessor: (r) => r.allowances, cell: (r) => money(r.allowances) },
    { id: 'reimb', header: 'Reimbursements', align: 'right', accessor: (r) => r.reimbursements, cell: (r) => money(r.reimbursements) },
    { id: 'gross', header: 'Gross', align: 'right', accessor: (r) => r.gross, sortable: true, cell: (r) => <MoneyText amount={r.gross} /> },
    { id: 'pf', header: 'PF', align: 'right', accessor: (r) => r.pf, cell: (r) => money(r.pf) },
    { id: 'esi', header: 'ESI', align: 'right', accessor: (r) => r.esi, cell: (r) => money(r.esi) },
    { id: 'pt', header: 'PT', align: 'right', accessor: (r) => r.pt, cell: (r) => money(r.pt) },
    { id: 'tds', header: 'TDS', align: 'right', accessor: (r) => r.tds, cell: (r) => money(r.tds) },
    { id: 'other', header: 'Other', align: 'right', accessor: (r) => r.other, cell: (r) => money(r.other) },
    { id: 'net', header: 'Net pay', align: 'right', accessor: (r) => r.net, sortable: true, hideable: false, cell: (r) => <MoneyText amount={r.net} className="font-bold" /> },
    {
      id: 'flags',
      header: 'Exceptions',
      accessor: (r) => r.exceptions.length,
      sortable: true,
      cell: (r) =>
        r.exceptions.length ? (
          <span className="flex flex-col items-start gap-1">
            {r.exceptions.map((x) => (
              <StatusPill key={x} variant="warn" size="sm">
                {x}
              </StatusPill>
            ))}
          </span>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
  ]

  // The role was refused pay (the salaries rule went off, or the role never had it): nothing is drawn as a figure.
  if (refused) {
    return <EmptyState module="hr" title="Not shown for your role" description="Payroll figures are limited to roles that may see salaries. Ask the office administrator if you need them." />
  }

  return (
    <div className="flex flex-col gap-4">
      <BestOnLarger className="mb-0" what="A payroll run shows eleven money columns per person." />
      <div className="flex flex-wrap items-center gap-3">
        <Select value={month} onValueChange={setMonth}>
          <SelectTrigger aria-label="Payroll month" className="w-64 bg-paper font-semibold">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {runs.map((r) => (
              <SelectItem key={r.month} value={r.month}>
                {formatMonthYear(r.month)} · {r.status === 'processed' ? 'processed' : cachedPayrollRun(r.month)?.apiStatus === 'calculated' && apiSession ? 'calculated' : 'to run'}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {processed ? (
          <StatusPill variant="good">Processed</StatusPill>
        ) : calculated ? (
          <StatusPill variant="warn">Calculated · not locked</StatusPill>
        ) : !known ? (
          // Not known yet (still loading, or it couldn't be loaded): never "Not run yet" for a month nobody has read.
          <StatusPill variant="neutral">{monthStatus.failed ? 'Not loaded' : 'Loading…'}</StatusPill>
        ) : (
          <StatusPill variant="warn">Not run yet</StatusPill>
        )}
        <span className="text-sm text-ink3">
          {apiRun?.workingDays || getWorkingDays(month)} working days · {daysInMonth(month)} paid days
          {processed && run?.lockedOn && ` · locked ${formatDate(parseISODate(run.lockedOn))} by ${apiRun?.lockedByName ?? getStaff(run.lockedBy ?? '')?.name ?? 'the office'}`}
          {processed && run?.paidOn && ` · paid on ${formatDate(parseISODate(run.paidOn))}`}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {processed ? (
            <>
              {!run?.payslipsOn && canLock && (
                <Button disabled={busy || yearLock.blocked} onClick={() => void generatePayslips()}>
                  <FileText />
                  Generate payslips
                </Button>
              )}
              {canExport && (
                <Button variant="outline" disabled={busy || yearLock.blocked} onClick={() => void bankSheet()}>
                  <FileSpreadsheet />
                  Bank transfer sheet (Excel)
                </Button>
              )}
              {/* Prompt 30: a real session downloads the month's journal (Tally XML) from the locked run; the mock toasts. */}
              {apiSession ? (
                canExport &&
                apiRun?.apiId && (
                  <Button variant="outline" disabled={busy || yearLock.blocked} onClick={() => void tallyExport(apiRun.apiId!)}>
                    <FileDown />
                    Export to Tally
                  </Button>
                )
              ) : (
                <Button variant="outline" onClick={() => toast.success('Exported to Tally', { description: `Salary journal · ${label}` })}>
                  <FileDown />
                  Export to Tally
                </Button>
              )}
            </>
          ) : (
            canManage && (
              <>
                {calculated && (
                  <Button variant="outline" disabled={busy || yearLock.blocked} onClick={() => setDiscarding(true)}>
                    Discard run
                  </Button>
                )}
                <Button disabled={busy || yearLock.blocked || (apiSession && (monthStatus.loading || rows.length === 0))} onClick={() => void openPreview()}>
                  Preview
                </Button>
              </>
            )
          )}
        </div>
      </div>

      {generating && (
        <div className="rounded-card border border-line bg-paper px-4 py-3" role="status" aria-live="polite">
          <p className="text-sm font-semibold text-ink">Generating payslips… {progress}%</p>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-hr-tint ring-1 ring-hr/15 ring-inset">
            <div className="h-full rounded-full bg-hr transition-[width]" style={{ width: `${progress}%` }} />
          </div>
        </div>
      )}
      {processed && run?.payslipsOn && (
        <p className="text-sm text-ink2">
          Payslips generated {formatDate(parseISODate(run.payslipsOn))}. {processed ? 'This month is locked and read-only.' : ''}
        </p>
      )}
      {apiSession && monthStatus.failed && (
        <p className="text-sm text-ink2" role="alert">
          The register for {label} couldn't be loaded.{' '}
          <button type="button" className="cursor-pointer rounded-sm font-semibold text-role hover:underline" onClick={monthStatus.retry}>
            Try again
          </button>
        </p>
      )}
      {notPaid.length > 0 && <NotOnPayroll list={notPaid} />}
      {!processed && withExceptions.length > 0 && (
        <p className="text-sm text-ink2">
          <span className="font-semibold text-ink">{withExceptions.length} exceptions</span> to review before locking. LOP comes from staff attendance and leave
          that isn't approved; holidays don't count.
        </p>
      )}

      <DataTable
        label={`Payroll for ${label}`}
        data={rows}
        columns={columns}
        getRowId={(r) => r.staffId}
        onRowClick={(r) => setSlipOf({ row: r, open: true })}
        defaultDensity="dense"
        pagination={false}
        maxHeight="min(64vh, 640px)"
        emptyState={
          known ? undefined : <EmptyState compact module="hr" title={monthStatus.failed ? `${label} couldn't be loaded` : `Loading ${label}…`} description="The register shows once the month has been read." />
        }
        footerRow={!known ? undefined : {
          staff: `${totals.headcount} staff`,
          basic: <MoneyText amount={totals.basic} />,
          allowances: <MoneyText amount={totals.allowances} />,
          reimb: <MoneyText amount={totals.reimbursements} />,
          gross: <MoneyText amount={totals.gross} />,
          pf: <MoneyText amount={totals.pf} />,
          esi: <MoneyText amount={totals.esi} />,
          pt: <MoneyText amount={totals.pt} />,
          tds: <MoneyText amount={totals.tds} />,
          other: <MoneyText amount={totals.other} />,
          net: <MoneyText amount={totals.net} className="font-extrabold" />,
        }}
      />
      <p className="text-xs text-ink3">Net pay = basic + allowances + reimbursements − PF − ESI − PT − TDS − other deductions. Click a row to see the payslip.</p>

      <Dialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        title={`${label} payroll`}
        description="Check the totals, then approve and lock the run. Locked months are read-only."
        footer={
          <>
            <Button variant="outline" onClick={() => setPreviewOpen(false)}>
              Cancel
            </Button>
            {canLock && (
              <Button disabled={busy || yearLock.blocked} onClick={() => void approveAndLock()}>
                <Lock />
                Approve and lock
              </Button>
            )}
          </>
        }
      >
        <dl className="grid grid-cols-2 gap-3">
          {(
            [
              ['Gross pay', shownTotals.gross],
              ['Deductions', shownTotals.deductions],
              ['Net pay', shownTotals.net],
              ['Headcount', `${shownTotals.headcount} staff`],
            ] as const
          ).map(([k, v]) => (
            <div key={k} className="rounded-card bg-paper2 px-4 py-3">
              <dt className="text-xs font-semibold text-ink3">{k}</dt>
              <dd className="text-xl font-extrabold text-ink tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
        {notPaid.length > 0 && (
          <div className="mt-4">
            <NotOnPayroll list={notPaid} />
          </div>
        )}
        {withExceptions.length > 0 && (
          <div className="mt-4">
            <p className="text-sm font-semibold text-ink">{withExceptions.length} exceptions</p>
            <ul className="mt-1 flex flex-col gap-1 text-sm text-ink2">
              {withExceptions.map((r) => (
                <li key={r.staffId}>
                  {nameOf(r)}: {r.exceptions.join(', ')}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Dialog>

      <SidePanel
        open={slipOf.open}
        onOpenChange={(o) => setSlipOf((s) => ({ ...s, open: o }))}
        title={slipOf.row ? `${nameOf(slipOf.row)} · ${label}` : 'Payslip'}
        description={slipOf.row ? `${slipOf.row.daysPaid} of ${daysInMonth(month)} days paid${slipOf.row.lopDays ? ` · ${slipOf.row.lopDays} LOP` : ''}` : undefined}
        footer={
          slipOf.row && (
            <>
              <Button variant="outline" onClick={() => navigate(`/admin/staff/${slipOf.row?.staffId}`)}>
                Staff profile
              </Button>
              {apiSession ? (
                // A real payslip exists once the run is locked: its print page, with the browser's print dialog open.
                processed &&
                asCachedRow(slipOf.row)?.payslipId && (
                  <Button onClick={() => navigate(`/print/payslip/${asCachedRow(slipOf.row!)!.payslipId}?print=1`)}>
                    <FileDown />
                    Download payslip
                  </Button>
                )
              ) : (
                <Button onClick={() => toast.success('Payslip downloaded', { description: `${getStaff(slipOf.row?.staffId ?? '')?.name} · ${label}` })}>
                  <FileDown />
                  Download payslip
                </Button>
              )}
            </>
          )
        }
      >
        {slipOf.row && (asCachedRow(slipOf.row) ? <ApiPayslipPanel row={asCachedRow(slipOf.row)!} canManage={canManage} /> : <PayslipLines row={slipOf.row} />)}
      </SidePanel>

      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        title={`Discard the ${label} run?`}
        description="Its calculated figures are thrown away. Nothing was paid: claims and adjustments wait for the next calculation."
        confirmLabel="Discard run"
        tone="destructive"
        onConfirm={() => void discard()}
      />
    </div>
  )
}

/** Who the month's run does not pay, and what to do about it (Prompt 29): nobody is left out silently. */
function NotOnPayroll({ list }: { list: CachedNotOnPayroll[] }) {
  const without = list.filter((n) => n.reason === 'no_structure')
  const recover = list.filter((n) => n.reason === 'recovery_due')
  return (
    <div className="flex flex-col gap-1 text-sm text-ink2" role="status" data-testid="payroll-not-paid">
      {without.length > 0 && (
        <p>
          <span className="font-semibold text-ink">
            {without.length} staff {without.length === 1 ? 'is' : 'are'} not on this payroll:
          </span>{' '}
          {without.map((n) => n.name).join(', ')} (no salary structure). Assign a structure, then preview again.
        </p>
      )}
      {recover.map((n) => (
        <p key={`${n.name}:${n.amount ?? ''}`}>
          <span className="font-semibold text-ink">Not on this payroll:</span> {n.amount !== undefined ? `${formatPay(n.amount)} to recover from ${n.name}` : `a recovery from ${n.name}`} outside payroll (no longer on the
          staff).
        </p>
      ))}
    </div>
  )
}

function PayslipLines({ row }: { row: PayrollRow }) {
  const deductions = row.pf + row.esi + row.pt + row.tds + row.other
  const line = (label: string, amount: number) => (
    <div key={label} className="flex items-center justify-between px-4 py-2.5 text-sm">
      <dt className="text-ink2">{label}</dt>
      <dd className="font-medium text-ink tabular-nums">{formatINR(amount)}</dd>
    </div>
  )
  return (
    <div className="flex flex-col gap-5">
      <section>
        <h3 className="text-xs font-bold tracking-wide text-ink3 uppercase">Earnings</h3>
        <dl className="mt-2 divide-y divide-line rounded-card border border-line">
          {line('Basic', row.basic)}
          {line('Allowances (HRA, DA, transport)', row.allowances)}
          {row.reimbursements > 0 && line('Reimbursements', row.reimbursements)}
          <div className="flex items-center justify-between bg-paper2 px-4 py-2.5 text-sm font-bold text-ink">
            <dt>Gross</dt>
            <dd className="tabular-nums">{formatINR(row.gross)}</dd>
          </div>
        </dl>
      </section>
      <section>
        <h3 className="text-xs font-bold tracking-wide text-ink3 uppercase">Deductions</h3>
        <dl className="mt-2 divide-y divide-line rounded-card border border-line">
          {line('Provident fund', row.pf)}
          {row.esi > 0 && line('ESI', row.esi)}
          {line('Professional tax', row.pt)}
          {row.tds > 0 && line('TDS', row.tds)}
          {row.other > 0 && line('Other deductions', row.other)}
          <div className="flex items-center justify-between bg-paper2 px-4 py-2.5 text-sm font-bold text-ink">
            <dt>Total deductions</dt>
            <dd className="tabular-nums">{formatINR(deductions)}</dd>
          </div>
        </dl>
      </section>
      <div className="rounded-card bg-hr-tint p-4 ring-1 ring-hr/20 ring-inset">
        <p className="text-xs font-semibold text-ink2">Net pay</p>
        <p className="text-3xl font-extrabold text-ink tabular-nums" data-testid="hr-payslip-net">
          {formatINR(row.net)}
        </p>
        <p className="mt-1 text-xs text-ink3">
          Gross {formatINR(row.gross)} − deductions {formatINR(deductions)} = {formatINR(row.gross - deductions)}
        </p>
      </div>
    </div>
  )
}
