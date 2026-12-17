import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Banknote, CircleCheck, CreditCard, FileText, Landmark, Lock, Search, Smartphone, X, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { StatusKey } from '@/lib/design'
import { amountInWords, formatDate, formatDayMonth, formatINR, formatTime, parseISODate } from '@/lib/format'
import { instalmentRemaining, PAYMENT_MODE_LABEL } from '@/lib/fees'
import {
  fullName,
  getCollections,
  getDayClosing,
  getFeeAccount,
  getGuardiansOf,
  getAccountActivity,
  getStaff,
  getStudent,
  searchAll,
  sectionLabel,
  type FeeAccount,
  type FeeInstalment,
  type Payment,
  type PaymentMode,
  type Student,
} from '@/mock'
import { useDataStore, useSession } from '@/store'
import { newIdempotencyKey } from '@/lib/api'
import { LoadGate } from '@/data/LoadGate'
import { actionErrorMessage } from '@/data/people/actions'
import { useCounterActions } from '@/data/fees/counter-actions'
import { useCounterLoader } from '@/data/fees/counter-loaders'
import { feesToday } from '@/data/fees/counter-read'
import { useDataSource } from '@/data/source'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Avatar, EmptyState, MoneyText, SectionCard, StatusPill, toast, useTabParam } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { cashierOf, ReceiptDialog } from './ReceiptDialog'
import { AccountNotes } from './AccountNotes'
import { useYearWriteBlock } from '@/data/years/mode'
import { YearLockHint } from '@/components/app'

const SEARCH_ID = 'fee-student-search'

const MODES: { mode: PaymentMode; label: string; icon: LucideIcon; reference?: string; bank?: boolean }[] = [
  { mode: 'cash', label: 'Cash', icon: Banknote },
  { mode: 'cheque', label: 'Cheque', icon: FileText, reference: 'Cheque number', bank: true },
  { mode: 'dd', label: 'DD', icon: Landmark, reference: 'DD number', bank: true },
  { mode: 'upi', label: 'UPI at counter', icon: Smartphone, reference: 'UPI transaction ID' },
  { mode: 'card', label: 'Card', icon: CreditCard, reference: 'Card approval code' },
]

const FEE_STATUS: Record<Student['feeStatus'], { variant: StatusKey; label: string }> = {
  paid: { variant: 'good', label: 'Paid' },
  due: { variant: 'warn', label: 'Due' },
  overdue: { variant: 'bad', label: 'Overdue' },
}

const dayMonth = (iso: string) => formatDayMonth(parseISODate(iso))

function instalmentPill(i: FeeInstalment): { variant: StatusKey; label: string } {
  const remaining = instalmentRemaining(i)
  if (!remaining) return { variant: 'good', label: 'Paid' }
  const today = feesToday()
  if (i.dueDate < today) return { variant: 'bad', label: 'Overdue' }
  if ((i.paidAmount ?? 0) > 0) return { variant: 'warn', label: 'Part paid' }
  const days = Math.round((parseISODate(i.dueDate).getTime() - parseISODate(today).getTime()) / 86_400_000)
  if (days <= 7) return { variant: 'warn', label: days === 0 ? 'Due today' : `Due in ${days} ${days === 1 ? 'day' : 'days'}` }
  return { variant: 'neutral', label: 'Not due yet' }
}

/** The student ?student= names: an id, or an admission number. */
function studentOfParam(param: string): Student | undefined {
  return getStudent(param) ?? useDataStore.getState().students.find((s) => s.admissionNo === param)
}

/**
 * Counter: find a student (left) and collect fees with a receipt (right). ?student= preselects. In an API session it
 * loads the students, today's counter and the chosen student's account (Prompt 17).
 */
export function CounterTab() {
  const [params] = useSearchParams()
  const loader = useCounterLoader(studentOfParam(params.get('student') ?? '')?.id)
  return (
    <LoadGate loader={loader}>
      <CounterScreen />
    </LoadGate>
  )
}

function CounterScreen() {
  const [params, setParams] = useSearchParams()
  const [, setTab] = useTabParam('counter')
  const [receipt, setReceipt] = useState<{ open: boolean; payment?: Payment }>({ open: false })

  const param = params.get('student') ?? ''
  const student = studentOfParam(param)
  const account = student ? getFeeAccount(student.id) : undefined
  const closing = getDayClosing()
  const today = getCollections()
  // A cancelled receipt stays on the list, marked, but doesn't count.
  const counted = today.filter((p) => !p.cancelled)

  function selectStudent(id: string | null) {
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev)
        if (id) p.set('student', id)
        else p.delete('student')
        return p
      },
      { replace: true },
    )
  }
  const showReceipt = (payment: Payment) => setReceipt({ open: true, payment })

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      {/* ── Left: student search and account ── */}
      <div className="flex min-w-0 flex-col gap-4">
        <StudentSearch onSelect={selectStudent} autoFocus={!student} />
        {student ? (
          <AccountPanel student={student} onClear={() => selectStudent(null)} onViewReceipt={showReceipt} />
        ) : (
          <EmptyState
            icon={Search}
            title={param ? 'Student not found' : 'Find a student to collect fees'}
            description="Search by name or admission number, e.g. Rahul or APS-2017-0412. Their fee account opens here."
            action={{ label: 'Search students', onClick: () => document.getElementById(SEARCH_ID)?.focus() }}
          />
        )}
      </div>

      {/* ── Right: collect form and today's receipts ── */}
      <div className="flex min-w-0 flex-col gap-4">
        {closing ? (
          <section className="rounded-card border border-line bg-paper p-5">
            <div className="flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-paper2 text-ink2">
                <Lock className="size-5" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-bold text-ink">Today's counter is closed</h2>
                <p className="mt-1 text-sm text-ink3">
                  {closing.closedByName ?? getStaff(closing.closedBy)?.name ?? 'The cashier'} closed the day at {formatTime(closing.closedAt)}. Today's counter entries are locked, so
                  collections resume tomorrow.
                </p>
                <Button variant="outline" className="mt-3" onClick={() => setTab('day-end')}>
                  View day-end
                </Button>
              </div>
            </div>
          </section>
        ) : !student ? (
          <section className="rounded-card border border-line bg-paper">
            <h2 className="border-b border-line px-5 py-3.5 text-base font-bold text-ink">Collect fees</h2>
            <EmptyState
              compact
              module="fin"
              title="Select a student first"
              description="Search on the left, then enter the amount and payment mode here."
              action={{ label: 'Find a student', onClick: () => document.getElementById(SEARCH_ID)?.focus() }}
            />
          </section>
        ) : !account ? (
          <EmptyState module="fin" title="No fee account" description="Set up this student's fee account from the Structure tab before collecting." />
        ) : account.due === 0 ? (
          <section className="rounded-card border border-line bg-paper">
            <h2 className="border-b border-line px-5 py-3.5 text-base font-bold text-ink">Collect fees</h2>
            <EmptyState
              compact
              icon={CircleCheck}
              module="fin"
              title="All fees paid for the year"
              description={`Nothing is due from ${student.firstName}. Find another student to collect.`}
              action={{ label: 'Find another student', onClick: () => selectStudent(null) }}
            />
          </section>
        ) : (
          <CollectForm key={`${student.id}:${account.due}`} student={student} account={account} onCollected={showReceipt} />
        )}

        <SectionCard
          title="Today's receipts"
          aside={`${counted.length} · ${formatINR(counted.reduce((s, p) => s + p.amount, 0))}`}
          action={
            <Button variant="ghost" size="sm" onClick={() => setTab('day-end')}>
              Day-end
            </Button>
          }
        >
          {today.length === 0 ? (
            <EmptyState
              compact
              module="fin"
              title="No collections yet today"
              description="Receipts appear here as you collect fees."
              action={closing ? undefined : { label: 'Find a student', onClick: () => document.getElementById(SEARCH_ID)?.focus() }}
            />
          ) : (
            <ul className="max-h-80 divide-y divide-line overflow-y-auto">
              {today.map((p) => {
                const s = getStudent(p.studentId)
                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => showReceipt(p)}
                      className="flex w-full cursor-pointer items-center gap-3 px-5 py-2.5 text-left hover:bg-paper2"
                    >
                      <span className="w-24 shrink-0 text-sm font-semibold text-ink tabular-nums">{p.receiptNo}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm text-ink">{s ? fullName(s) : (p.party?.name ?? p.studentId)}</span>
                        <span className="block truncate text-xs text-ink3">
                          {PAYMENT_MODE_LABEL[p.mode]} · {p.time ? formatTime(p.time) : cashierOf(p)}
                        </span>
                      </span>
                      {p.cancelled ? (
                        <StatusPill variant="bad" size="sm">
                          Cancelled
                        </StatusPill>
                      ) : (
                        <MoneyText amount={p.amount} />
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </SectionCard>
      </div>

      <ReceiptDialog open={receipt.open} payment={receipt.payment} onOpenChange={(open) => setReceipt((r) => ({ ...r, open }))} />
    </div>
  )
}

/** Name / admission number autocomplete (↑ ↓ Enter Esc). */
function StudentSearch({ onSelect, autoFocus }: { onSelect: (id: string) => void; autoFocus?: boolean }) {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const wrapRef = useRef<HTMLDivElement>(null)
  const results = searchAll(query).students
  const show = open && query.trim().length >= 2

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [])

  function choose(id: string) {
    onSelect(id)
    setQuery('')
    setOpen(false)
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setOpen(true)
      setActive((i) => Math.min(i + 1, results.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter' && show && results[active]) {
      e.preventDefault()
      choose(results[active].id)
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <div ref={wrapRef} className="relative">
      <Label htmlFor={SEARCH_ID} className="sr-only">
        Find a student
      </Label>
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink3" aria-hidden />
      <Input
        id={SEARCH_ID}
        role="combobox"
        aria-expanded={show}
        aria-controls="fee-student-results"
        aria-autocomplete="list"
        aria-activedescendant={show && results[active] ? `fee-opt-${results[active].id}` : undefined}
        autoComplete="off"
        autoFocus={autoFocus}
        placeholder="Search by student name or admission no."
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setOpen(true)
          setActive(0)
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        className="h-11 bg-paper pl-9 text-base"
      />
      {show && (
        <div
          id="fee-student-results"
          role="listbox"
          aria-label="Matching students"
          className="absolute inset-x-0 top-full z-30 mt-1.5 rounded-card border border-line bg-paper p-1.5 shadow-lg"
        >
          {results.length === 0 ? (
            <p className="px-3 py-5 text-center text-sm text-ink3">No students match “{query.trim()}”. Try a first name or an admission number.</p>
          ) : (
            results.map((r, i) => {
              const found = getStudent(r.id)
              // No pill when the status isn't known (Prompt 27): never "Due" for a student who may have paid.
              const status = found && found.feeKnown !== false ? FEE_STATUS[found.feeStatus] : undefined
              return (
                <div
                  key={r.id}
                  id={`fee-opt-${r.id}`}
                  role="option"
                  aria-selected={i === active}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(r.id)}
                  className={cn('flex cursor-pointer items-center gap-3 rounded-control px-2 py-2', i === active && 'bg-paper2')}
                >
                  <Avatar name={r.title} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-ink">{r.title}</span>
                    <span className="block truncate text-xs text-ink3">{r.subtitle}</span>
                  </span>
                  {status && (
                    <StatusPill variant={status.variant} size="sm">
                      {status.label}
                    </StatusPill>
                  )}
                </div>
              )
            })
          )}
        </div>
      )}
    </div>
  )
}

function AccountPanel({ student, onClear, onViewReceipt }: { student: Student; onClear: () => void; onViewReceipt: (p: Payment) => void }) {
  const account = getFeeAccount(student.id)
  const guardian = getGuardiansOf(student.id)[0]
  const activity = getAccountActivity(student.id)
  const next = account?.instalments.find((i) => instalmentRemaining(i) > 0)
  const nextPill = next ? instalmentPill(next) : undefined

  return (
    <section aria-label={`Fee account of ${fullName(student)}`} className="overflow-hidden rounded-card border border-line bg-paper">
      <header className="flex items-start gap-3 border-b border-line p-4">
        <Avatar name={fullName(student)} size="lg" />
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold text-ink">{fullName(student)}</h2>
          <p className="text-sm text-ink3">
            Class {sectionLabel(student.sectionId)} · Roll {student.rollNo} · {student.admissionNo}
          </p>
          {guardian && (
            <p className="text-xs text-ink3">
              {guardian.name} ({guardian.relation}) · {guardian.phone}
            </p>
          )}
        </div>
        <Button variant="ghost" size="sm" onClick={onClear}>
          <X />
          Change student
        </Button>
      </header>

      {!account ? (
        <EmptyState compact module="fin" title="No fee account yet" description="Set up the class fee structure first." />
      ) : (
        <div className="flex flex-col gap-4 p-4">
          <dl className="grid grid-cols-3 gap-3">
            <div className="rounded-control bg-paper2 px-3 py-2.5">
              <dt className="text-xs font-semibold text-ink3">Annual fee</dt>
              <dd>
                <MoneyText amount={account.annualFee} className="text-xl font-extrabold" />
              </dd>
            </div>
            <div className="rounded-control bg-paper2 px-3 py-2.5">
              <dt className="text-xs font-semibold text-ink3">Paid</dt>
              <dd>
                <MoneyText amount={account.paid} tone="fin" className="text-xl font-extrabold" />
              </dd>
            </div>
            <div className="rounded-control bg-paper2 px-3 py-2.5">
              <dt className="text-xs font-semibold text-ink3">Due</dt>
              <dd>
                <MoneyText amount={account.due} tone={account.due ? 'default' : 'muted'} className="text-xl font-extrabold" />
              </dd>
            </div>
          </dl>

          {(account.credit ?? 0) > 0 && (
            // Prompt 18: paid beyond every due; the next charge uses it up.
            <p className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line px-3 py-2.5 text-sm text-ink2">
              <span>
                Credit held for the family: <span className="font-bold text-fin">{formatINR(account.credit ?? 0)}</span>
              </span>
              <span className="text-xs text-ink3">Used up by the next charge, or refunded from its receipt</span>
            </p>
          )}

          {next && nextPill ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line px-3 py-2.5">
              <p className="text-sm text-ink2">
                Next instalment: <span className="font-bold text-ink">{next.name}</span> · {formatINR(instalmentRemaining(next))} · due{' '}
                {formatDate(parseISODate(next.dueDate))}
              </p>
              <StatusPill variant={nextPill.variant} size="sm">
                {nextPill.label}
              </StatusPill>
            </div>
          ) : (
            <p className="flex items-center gap-2 rounded-control border border-line px-3 py-2.5 text-sm text-ink2">
              <CircleCheck className="size-4 text-good" aria-hidden />
              Every instalment is paid.
            </p>
          )}

          <AccountNotes notes={account.notes} />

          <div>
            <h3 className="mb-1.5 text-xs font-bold tracking-wide text-ink3 uppercase">Instalments</h3>
            <ul className="divide-y divide-line rounded-control border border-line">
              {account.instalments.map((i, index) => {
                const pill = instalmentPill(i)
                const part = (i.paidAmount ?? 0) > 0 && instalmentRemaining(i) > 0
                return (
                  <li key={`${index}-${i.name}`} className="flex items-center gap-3 px-3 py-2 text-sm">
                    <span className="w-16 font-semibold text-ink">{i.name}</span>
                    <span className="flex-1 text-ink3">
                      Due {dayMonth(i.dueDate)}
                      {part && ` · ${formatINR(i.paidAmount ?? 0)} paid`}
                      {/* Prompt 18: who paid it, when the counter named the payers. */}
                      {i.paidBy && i.paidBy.length > 0 && ` · ${i.paidBy.map((b) => `${b.name} ${formatINR(b.amount)}`).join(', ')}`}
                    </span>
                    <MoneyText amount={i.amount} className="font-medium" />
                    <StatusPill variant={pill.variant} size="sm" className="w-24 justify-center">
                      {pill.label}
                    </StatusPill>
                  </li>
                )
              })}
            </ul>
          </div>

          <div>
            <h3 className="mb-1.5 text-xs font-bold tracking-wide text-ink3 uppercase">Concessions</h3>
            {account.concessions.length === 0 ? (
              <p className="text-sm text-ink3">None. Request one from the Concessions tab.</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {account.concessions.map((c) => (
                  <li key={c.name} className="flex items-center justify-between text-sm">
                    <span className="font-medium text-fin">{c.name}</span>
                    <span className="font-semibold text-fin tabular-nums">−{formatINR(c.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <h3 className="mb-1.5 text-xs font-bold tracking-wide text-ink3 uppercase">Ledger</h3>
            {activity.length === 0 ? (
              <p className="text-sm text-ink3">No payments yet this year.</p>
            ) : (
              <ul className="divide-y divide-line rounded-control border border-line">
                {activity.map((row) => {
                  if (row.kind !== 'payment') {
                    // A refund, a late fee, a concession or an extra charge: what it is and which way the money goes,
                    // in words and sign.
                    const what = { refund: 'Refund', late_fee: 'Late fee', concession: 'Concession', extra_charge: 'Charge' }[row.kind]
                    const sign = row.kind === 'late_fee' || row.kind === 'extra_charge' ? '+' : '−'
                    const way = { refund: 'handed back', late_fee: 'charged', concession: 'off', extra_charge: 'charged' }[row.kind]
                    return (
                      <li key={row.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                        <span className="w-24 shrink-0 font-semibold text-ink tabular-nums">{row.receiptNo ?? '—'}</span>
                        <span className="min-w-0 flex-1 truncate text-ink3">
                          {dayMonth(row.date)} · {what}
                          {row.detail ? ` · ${row.detail}` : ''}
                        </span>
                        <span className="shrink-0 font-medium text-ink tabular-nums">
                          {sign}
                          {formatINR(row.amount)} <span className="font-normal text-ink3">{way}</span>
                        </span>
                      </li>
                    )
                  }
                  const p = row.payment
                  return (
                  <li key={p.id}>
                    {/* A payment made before ZoCampus has no receipt to open (the API's ledger, Prompt 17). */}
                    <button
                      type="button"
                      onClick={() => p.receiptNo && onViewReceipt(p)}
                      disabled={!p.receiptNo}
                      aria-label={p.receiptNo ? `View receipt ${p.receiptNo}` : `${p.head}, no ZoCampus receipt`}
                      className="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left text-sm hover:bg-paper2 disabled:cursor-default disabled:hover:bg-transparent"
                    >
                      <span className="w-24 shrink-0 font-semibold text-ink tabular-nums">{p.receiptNo || '—'}</span>
                      <span className="min-w-0 flex-1 truncate text-ink3">
                        {dayMonth(p.date)} · {p.head} · {PAYMENT_MODE_LABEL[p.mode]}
                      </span>
                      {p.cancelled ? (
                        <StatusPill variant="bad" size="sm">
                          Cancelled
                        </StatusPill>
                      ) : (
                        <MoneyText amount={p.amount} className="font-medium" />
                      )}
                    </button>
                  </li>
                  )
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  )
}

function CollectForm({ student, account, onCollected }: { student: Student; account: FeeAccount; onCollected: (p: Payment) => void }) {
  const yearLock = useYearWriteBlock()
  const user = useSession((s) => s.currentUser)
  const { collectAtCounter } = useCounterActions()
  // One key per opening of the form: a retried submit (a double click, a dropped answer) never takes the money twice.
  const [idempotencyKey] = useState(newIdempotencyKey)
  const [saving, setSaving] = useState(false)
  const next = account.instalments.find((i) => instalmentRemaining(i) > 0)
  const nextAmount = next ? instalmentRemaining(next) : account.due

  const [amountText, setAmountText] = useState(String(nextAmount))
  const [mode, setMode] = useState<PaymentMode>('cash')
  const [reference, setReference] = useState('')
  const [bank, setBank] = useState('')
  const [remarks, setRemarks] = useState('')
  const [payer, setPayer] = useState('')
  const [touched, setTouched] = useState(false)
  // In an API session (Prompt 18) more than is due is held as credit; the mock still refuses it.
  const takesCredit = useDataSource() === 'api'
  const payers = account.payerOptions ?? []

  const amount = Number(amountText || 0)
  const meta = MODES.find((m) => m.mode === mode)!
  const errors = {
    amount: !amount ? 'Enter the amount to collect.' : amount > account.due && !takesCredit ? `Only ${formatINR(account.due)} is due.` : '',
    // Keep acronyms as written: "Enter the DD number.", "Enter the UPI transaction ID.", "Enter the cheque number."
    reference: meta.reference && !reference.trim() ? `Enter the ${mode === 'dd' || mode === 'upi' ? meta.reference : meta.reference.toLowerCase()}.` : '',
    bank: meta.bank && !bank.trim() ? 'Enter the bank name.' : '',
  }
  const valid = !errors.amount && !errors.reference && !errors.bank
  // A mock session refuses more than is due: say so as it's typed. An API session holds the rest as credit.
  const overDue = amount > account.due && !takesCredit
  const credit = takesCredit && amount > account.due ? (Math.round(amount * 100) - Math.round(account.due * 100)) / 100 : 0
  const chips: [string, number][] = next && nextAmount !== account.due ? [[next.name, nextAmount], ['Full due', account.due]] : [['Full due', account.due]]

  async function submit(e: FormEvent) {
    e.preventDefault()
    setTouched(true)
    if (!valid || saving) return
    setSaving(true)
    try {
      const payment = await collectAtCounter(
        { studentId: student.id, amount, mode, reference, bank, remarks, collectedBy: user?.id ?? '', ...(payer ? { payerGuardianId: payer } : {}) },
        idempotencyKey,
      )
      if (!payment) {
        toast.error('Could not collect', { description: 'Nothing is due on this account.' })
        return
      }
      toast.success(`Fee collected ${formatINR(payment.amount)}`, { description: `${payment.receiptNo} · ${fullName(student)}` })
      onCollected(payment)
    } catch (error) {
      toast.error('Could not collect', { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={submit} noValidate aria-labelledby="collect-title" className="rounded-card border border-line bg-paper">
      <header className="flex items-baseline justify-between gap-3 border-b border-line px-5 py-3.5">
        <h2 id="collect-title" className="text-base font-bold text-ink">
          Collect fees
        </h2>
        <span className="text-sm text-ink3">Cashier: {user?.name ?? '—'}</span>
      </header>

      <div className="flex flex-col gap-5 px-5 py-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="collect-amount" className="text-ink2">
            Amount
          </Label>
          <div className="relative">
            <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-lg font-bold text-ink3">₹</span>
            <Input
              id="collect-amount"
              inputMode="numeric"
              autoComplete="off"
              value={amountText}
              onChange={(e) => setAmountText(e.target.value.replace(/\D/g, '').slice(0, 7))}
              aria-invalid={Boolean((touched || overDue) && errors.amount)}
              aria-describedby="collect-amount-hint"
              className="h-12 pl-8 text-lg font-bold tabular-nums"
            />
          </div>
          <p id="collect-amount-hint" className="min-h-4 text-xs text-ink3">
            {(touched || overDue) && errors.amount ? <span className="font-medium text-bad">{errors.amount}</span> : amount ? amountInWords(amount) : ''}
          </p>
          {credit > 0 && (
            <p className="text-xs font-medium text-ink2">
              {formatINR(credit)} more than is due will be held as credit for the family.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {chips.map(([label, value]) => (
              <button
                key={label}
                type="button"
                onClick={() => setAmountText(String(value))}
                className={cn(
                  'cursor-pointer rounded-full border px-3 py-1 text-xs font-semibold',
                  amount === value ? 'border-role bg-role-tint text-role' : 'border-line text-ink2 hover:bg-paper2',
                )}
              >
                {label} · {formatINR(value)}
              </button>
            ))}
          </div>
        </div>

        <fieldset>
          <legend className="mb-2 text-sm font-medium text-ink2">Payment mode</legend>
          <div role="radiogroup" aria-label="Payment mode" className="grid grid-cols-5 gap-2">
            {MODES.map((m) => {
              const on = mode === m.mode
              return (
                <button
                  key={m.mode}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => {
                    setMode(m.mode)
                    setReference('')
                    setBank('')
                  }}
                  className={cn(
                    'flex cursor-pointer flex-col items-center gap-1 rounded-control border px-1 py-2.5 text-center text-xs font-semibold transition-colors',
                    on ? 'border-role bg-role-tint text-role' : 'border-line text-ink2 hover:bg-paper2',
                  )}
                >
                  <m.icon className="size-5" aria-hidden />
                  {m.label}
                </button>
              )
            })}
          </div>
        </fieldset>

        {(meta.reference || meta.bank) && (
          <div className={cn('grid gap-3', meta.bank ? 'grid-cols-2' : 'grid-cols-1')}>
            {meta.reference && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="collect-ref" className="text-ink2">
                  {meta.reference}
                </Label>
                <Input
                  id="collect-ref"
                  autoComplete="off"
                  value={reference}
                  onChange={(e) => setReference(e.target.value.slice(0, 30))}
                  aria-invalid={Boolean(touched && errors.reference)}
                />
                {touched && errors.reference && <p className="text-xs font-medium text-bad">{errors.reference}</p>}
              </div>
            )}
            {meta.bank && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="collect-bank" className="text-ink2">
                  Bank
                </Label>
                <Input
                  id="collect-bank"
                  autoComplete="off"
                  placeholder="e.g. Canara Bank"
                  value={bank}
                  onChange={(e) => setBank(e.target.value.slice(0, 40))}
                  aria-invalid={Boolean(touched && errors.bank)}
                />
                {touched && errors.bank && <p className="text-xs font-medium text-bad">{errors.bank}</p>}
              </div>
            )}
          </div>
        )}

        {payers.length > 0 && (
          // Prompt 18: who paid, when more than one guardian pays towards the fees.
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="collect-payer" className="text-ink2">
              Paid by <span className="font-normal text-ink3">(optional)</span>
            </Label>
            <Select value={payer || 'none'} onValueChange={(v) => setPayer(v === 'none' ? '' : v)}>
              <SelectTrigger id="collect-payer" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Not named</SelectItem>
                {payers.map((g) => (
                  <SelectItem key={g.id} value={g.id}>
                    {g.name}
                    {g.relation ? ` (${g.relation})` : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="collect-remarks" className="text-ink2">
            Remarks <span className="font-normal text-ink3">(optional)</span>
          </Label>
          <Textarea id="collect-remarks" rows={2} value={remarks} onChange={(e) => setRemarks(e.target.value.slice(0, 200))} placeholder="e.g. Paid by grandfather" />
        </div>
      </div>

      <footer className="flex flex-col gap-2 border-t border-line px-5 py-4">
        <YearLockHint lock={yearLock} />
        <Button type="submit" size="lg" className="w-full" disabled={saving || overDue || yearLock.blocked}>
          Collect {amount ? formatINR(amount) : ''}
        </Button>
      </footer>
    </form>
  )
}
