import { useState } from 'react'
import { Landmark, Lock, Printer } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatINR, formatTime, parseISODate } from '@/lib/format'
import { PAYMENT_MODE_LABEL } from '@/lib/fees'
import {
  fullName,
  getCheques,
  getCollections,
  getDayClosing,
  getDayClosings,
  getStaff,
  getStudent,
  SCHOOL_BANK,
  TODAY_ISO,
  totalsByMode,
  type Payment,
} from '@/mock'
import { useDataStore, useSession } from '@/store'
import { ConfirmDialog, DataTable, EmptyState, MoneyText, SectionCard, StatTileLight, toast, useTabParam, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { cashierOf, ReceiptDialog } from './ReceiptDialog'

type ClosingRow = ReturnType<typeof getDayClosings>[number]

const isInstrument = (p: Payment) => p.mode === 'cheque' || p.mode === 'dd'

/** Day-end: today's collections by mode, expected cash, "Close day" (locks today's entries, prepares the deposit slip) and past closings. */
export function DayEndTab() {
  const user = useSession((s) => s.currentUser)
  const closeDay = useDataStore((s) => s.closeDay)
  const [, setTab] = useTabParam('counter')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [receipt, setReceipt] = useState<{ open: boolean; payment?: Payment }>({ open: false })

  const today = getCollections()
  const closing = getDayClosing()
  const locked = new Set(closing?.paymentIds ?? [])
  // Once closed, the totals are the closing's; anything paid online afterwards goes to tomorrow's closing.
  const covered = closing ? today.filter((p) => locked.has(p.id)) : today
  const after = closing ? today.filter((p) => !locked.has(p.id)) : []
  const modes = totalsByMode(covered)
  const total = covered.reduce((s, p) => s + p.amount, 0)
  const cash = modes.find((m) => m.mode === 'cash') ?? { count: 0, amount: 0 }
  const instruments = covered.filter(isInstrument)
  const instrumentTotal = instruments.reduce((s, p) => s + p.amount, 0)
  const digital = total - cash.amount - instrumentTotal
  const cheques = getCheques()
  const history = getDayClosings().filter((c) => c.date !== TODAY_ISO)

  const receiptColumns: Column<Payment>[] = [
    {
      id: 'receipt',
      header: 'Receipt no.',
      accessor: (p) => p.receiptNo,
      sortable: true,
      hideable: false,
      cell: (p) => (
        <span className="inline-flex items-center gap-1.5 font-semibold text-ink tabular-nums">
          {locked.has(p.id) && <Lock className="size-3.5 text-ink3" aria-label="Locked" />}
          {p.receiptNo}
        </span>
      ),
    },
    { id: 'time', header: 'Time', accessor: (p) => p.time ?? '', sortable: true, cell: (p) => (p.time ? formatTime(p.time) : <span className="text-ink3">—</span>) },
    {
      id: 'student',
      header: 'Student',
      accessor: (p) => {
        const s = getStudent(p.studentId)
        return s ? fullName(s) : p.studentId
      },
      sortable: true,
    },
    { id: 'head', header: 'Towards', accessor: (p) => p.head },
    { id: 'mode', header: 'Mode', accessor: (p) => PAYMENT_MODE_LABEL[p.mode], sortable: true },
    { id: 'amount', header: 'Amount', align: 'right', accessor: (p) => p.amount, sortable: true, cell: (p) => <MoneyText amount={p.amount} /> },
    { id: 'by', header: 'Taken by', accessor: (p) => cashierOf(p) },
  ]

  const historyColumns: Column<ClosingRow>[] = [
    { id: 'date', header: 'Date', accessor: (c) => c.date, sortable: true, cell: (c) => formatDate(parseISODate(c.date)) },
    { id: 'count', header: 'Receipts', align: 'right', accessor: (c) => c.count, sortable: true, cell: (c) => <span className="tabular-nums">{c.count}</span> },
    { id: 'total', header: 'Collected', align: 'right', accessor: (c) => c.total, sortable: true, cell: (c) => <MoneyText amount={c.total} /> },
    { id: 'cash', header: 'Cash', align: 'right', accessor: (c) => c.cash, cell: (c) => <MoneyText amount={c.cash} tone={c.cash ? 'default' : 'muted'} className="font-medium" /> },
    {
      id: 'instruments',
      header: 'Cheques and DDs',
      align: 'right',
      accessor: (c) => c.instruments,
      cell: (c) => <MoneyText amount={c.instruments} tone={c.instruments ? 'default' : 'muted'} className="font-medium" />,
    },
    { id: 'deposited', header: 'Deposited', align: 'right', accessor: (c) => c.cash + c.instruments, cell: (c) => <MoneyText amount={c.cash + c.instruments} tone="fin" /> },
    { id: 'by', header: 'Closed by', accessor: (c) => getStaff(c.closedBy)?.name ?? c.closedBy },
    { id: 'at', header: 'Closed at', accessor: (c) => c.closedAt, cell: (c) => formatTime(c.closedAt) },
    { id: 'slip', header: 'Slip no.', accessor: (c) => c.slipNo, cell: (c) => <span className="tabular-nums">{c.slipNo}</span> },
  ]

  function confirmClose() {
    const result = closeDay(user?.id ?? '')
    if (result) toast.success('Day closed', { description: `Deposit slip ${result.slipNo} is ready` })
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTileLight module="fin" label="Collected today" value={formatINR(total)} sub={`${covered.length} ${covered.length === 1 ? 'receipt' : 'receipts'}`} />
        <StatTileLight module="fin" label="Expected cash in hand" value={formatINR(cash.amount)} sub={`${cash.count} cash ${cash.count === 1 ? 'receipt' : 'receipts'}`} />
        <StatTileLight module="fin" label="Cheques and DDs" value={formatINR(instrumentTotal)} sub={`${instruments.length} to deposit`} />
        <StatTileLight module="fin" label="Digital" value={formatINR(digital)} sub="UPI, card and net banking settle to the bank" />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <SectionCard title="Collections by mode" aside={formatDate(parseISODate(TODAY_ISO))}>
            <table className="w-full text-sm">
              <caption className="sr-only">Today's collections by payment mode</caption>
              <thead>
                <tr className="text-xs text-ink3">
                  <th scope="col" className="px-5 py-2 text-left font-semibold">
                    Mode
                  </th>
                  <th scope="col" className="py-2 text-right font-semibold">
                    Receipts
                  </th>
                  <th scope="col" className="px-5 py-2 text-right font-semibold">
                    Amount
                  </th>
                </tr>
              </thead>
              <tbody>
                {modes.map((m) => (
                  <tr key={m.mode} className={cn('border-t border-line', !m.count && 'text-ink3')}>
                    <th scope="row" className={cn('px-5 py-2 text-left font-medium', m.count ? 'text-ink' : 'text-ink3')}>
                      {PAYMENT_MODE_LABEL[m.mode]}
                    </th>
                    <td className="py-2 text-right tabular-nums">{m.count}</td>
                    <td className="px-5 py-2 text-right">
                      <MoneyText amount={m.amount} tone={m.count ? 'default' : 'muted'} className={m.count ? '' : 'font-normal'} />
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-line bg-paper2">
                  <th scope="row" className="px-5 py-2.5 text-left font-bold text-ink">
                    Total
                  </th>
                  <td className="py-2.5 text-right font-bold text-ink tabular-nums">{covered.length}</td>
                  <td className="px-5 py-2.5 text-right">
                    <MoneyText amount={total} className="font-extrabold" />
                  </td>
                </tr>
              </tfoot>
            </table>
          </SectionCard>

          <section aria-labelledby="today-receipts" className="flex flex-col gap-2">
            <h2 id="today-receipts" className="text-base font-bold text-ink">
              Today's receipts
            </h2>
            <DataTable
              label="Today's receipts"
              data={today}
              columns={receiptColumns}
              getRowId={(p) => p.id}
              onRowClick={(p) => setReceipt({ open: true, payment: p })}
              defaultDensity="dense"
              controls={false}
              emptyState={
                <EmptyState
                  compact
                  module="fin"
                  title="No collections yet today"
                  description="Collect fees on the Counter tab; receipts appear here."
                  action={closing ? undefined : { label: 'Go to the counter', onClick: () => setTab('counter') }}
                />
              }
            />
          </section>
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          {!closing ? (
            <SectionCard title="Close the day">
              <div className="flex flex-col gap-4 p-5 text-sm text-ink2">
                <ol className="flex list-decimal flex-col gap-1.5 pl-5">
                  <li>
                    Count the cash drawer. It should hold <span className="font-bold text-ink">{formatINR(cash.amount)}</span>.
                  </li>
                  <li>
                    Bundle {instruments.length} {instruments.length === 1 ? 'cheque or DD' : 'cheques and DDs'} ({formatINR(instrumentTotal)}) for the bank.
                  </li>
                  <li>Close the day. Today's counter entries lock and the deposit slip is prepared.</li>
                </ol>
                <Button size="lg" className="w-full" onClick={() => setConfirmOpen(true)}>
                  <Lock />
                  Close day
                </Button>
              </div>
            </SectionCard>
          ) : (
            <SectionCard
              title="Deposit slip"
              aside={closing.slipNo}
              action={
                <Button variant="outline" size="sm" onClick={() => toast.success('Deposit slip printed', { description: closing.slipNo })}>
                  <Printer />
                  Print slip
                </Button>
              }
            >
              <div className="flex flex-col gap-4 p-5 text-sm">
                <div className="flex items-start gap-3 rounded-control bg-paper2 p-3">
                  <Landmark className="mt-0.5 size-5 shrink-0 text-fin" aria-hidden />
                  <div>
                    <p className="font-semibold text-ink">
                      {SCHOOL_BANK.name}, {SCHOOL_BANK.branch}
                    </p>
                    <p className="text-xs text-ink3">
                      A/c {SCHOOL_BANK.accountNo} · {formatDate(parseISODate(closing.date), { year: true })}
                    </p>
                  </div>
                </div>
                <table className="w-full">
                  <caption className="sr-only">Deposit slip {closing.slipNo}</caption>
                  <tbody>
                    <tr>
                      <th scope="row" className="py-1.5 text-left font-medium text-ink">
                        Cash
                      </th>
                      <td className="py-1.5 text-right tabular-nums">{formatINR(cash.amount)}</td>
                    </tr>
                    {instruments.map((p) => {
                      const c = cheques.find((x) => x.paymentId === p.id)
                      return (
                        <tr key={p.id} className="border-t border-line">
                          <th scope="row" className="py-1.5 text-left font-normal text-ink2">
                            {PAYMENT_MODE_LABEL[p.mode]} {c?.number ?? p.reference ?? ''}
                            {c?.bank && <span className="text-ink3"> · {c.bank}</span>}
                          </th>
                          <td className="py-1.5 text-right tabular-nums">{formatINR(p.amount)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-line">
                      <th scope="row" className="py-2 text-left font-bold text-ink">
                        Total to deposit
                      </th>
                      <td className="py-2 text-right">
                        <MoneyText amount={cash.amount + instrumentTotal} tone="fin" className="text-base font-extrabold" />
                      </td>
                    </tr>
                  </tfoot>
                </table>
                <p className="text-xs text-ink3">Digital collections of {formatINR(digital)} settle to the bank directly.</p>
                <p className="flex items-start gap-1.5 rounded-control border border-line px-3 py-2 text-xs text-ink2">
                  <Lock className="mt-px size-3.5 shrink-0" aria-hidden />
                  Closed by {getStaff(closing.closedBy)?.name ?? 'the cashier'} at {formatTime(closing.closedAt)}. Today's {covered.length} entries are locked.
                </p>
              </div>
            </SectionCard>
          )}

          {after.length > 0 && (
            <SectionCard title="After closing" aside={formatINR(after.reduce((s, p) => s + p.amount, 0))}>
              <p className="px-5 py-4 text-sm text-ink2">
                {after.length} online {after.length === 1 ? 'payment' : 'payments'} arrived after the day closed. {after.length === 1 ? 'It goes' : 'They go'} into
                tomorrow's closing.
              </p>
            </SectionCard>
          )}
        </div>
      </div>

      <section aria-labelledby="closings-title" className="flex flex-col gap-2">
        <h2 id="closings-title" className="text-base font-bold text-ink">
          Previous closings
        </h2>
        <DataTable
          label="Previous closings"
          data={history}
          columns={historyColumns}
          getRowId={(c) => c.date}
          initialSort={{ id: 'date', dir: 'desc' }}
          defaultDensity="dense"
          emptyState={
            <EmptyState
              compact
              module="fin"
              title="No closings yet"
              description="Each day you close appears here with its deposit."
              action={closing ? undefined : { label: 'Close day', onClick: () => setConfirmOpen(true) }}
            />
          }
        />
      </section>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Close today's counter?"
        description={`Cash in hand should be ${formatINR(cash.amount)}, with ${instruments.length} ${instruments.length === 1 ? 'cheque or DD' : 'cheques and DDs'} to deposit. After closing, today's entries are locked and the counter takes no more collections today.`}
        confirmLabel="Close day"
        onConfirm={confirmClose}
      />
      <ReceiptDialog open={receipt.open} payment={receipt.payment} onOpenChange={(open) => setReceipt((r) => ({ ...r, open }))} />
    </div>
  )
}
