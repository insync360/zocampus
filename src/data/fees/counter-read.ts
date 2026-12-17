// How the '@/mock' fee selectors read the counter's API answers (Prompt 17): fee accounts, payments and receipts, the
// counter's day and its closings, turned into the app's shapes (rupees, the app's student ids) so the Counter, Day-end,
// the receipt dialog, the print page and the parent's fee screens stay as they are.
//
// Money records carry the server's date: in an API session the counter's "today" is the server's IST date (for the
// demo school too: a receipt is never dated by the browser), from GET /me's clock.
import type { ApiFeeAccount, ApiAccountPayment } from '@shared/fee-setup'
import type { ApiDayClosing, ApiDayEnd, ApiReceipt } from '@shared/fee-counter'
import type { DayClosing, FeeAccount, FeeInstalment, Payment, PaymentMode } from '@/mock/types'
import type { LedgerRow } from '@/mock'
import { TODAY_ISO } from '@/mock/data/school'
import { useSession } from '@/store/session'
import { useFeesCache } from '@/store/feesCache'
import { usePeopleCache } from '@/store/peopleCache'
import { isApiSource } from '@/data/source'
import { bridgeFor } from '@/data/people/bridge'
import { istToday } from '@/data/attendance/today'
import { toRupees } from './normalize'

/** The counter's day: the server's IST date in an API session, the mock's fixed day otherwise. */
export function feesToday(now: Date = new Date()): string {
  if (!isApiSource()) return TODAY_ISO
  return istToday(new Date(now.getTime() + (useSession.getState().serverSkewMs ?? 0)))
}

/** The app's id for a student the API names (the demo's mock id by admission number). */
export function studentAppId(apiId: string, admissionNo: string): string {
  const known = usePeopleCache.getState().appId[apiId]
  if (known) return known
  return bridgeFor(useSession.getState().school?.subdomain).student(apiId, admissionNo)
}

const istLocal = (iso: string) => new Date(new Date(iso).getTime() + 330 * 60_000).toISOString()
/** "11:05" in India. */
const istTime = (iso: string) => istLocal(iso).slice(11, 16)
/** "2026-10-03T11:05" in India (the app's date-time shape). */
export const istDateTime = (iso: string) => istLocal(iso).slice(0, 16)

/** An API account as the app's fee account. A brought-forward balance is the first instalment, as the API lists it. */
export function feeAccountOf(api: ApiFeeAccount, studentId: string): FeeAccount {
  const instalments = api.instalments.map(
    (i): FeeInstalment => ({
      kind: i.kind,
      name: i.name,
      dueDate: i.dueDate,
      amount: toRupees(i.amountPaise),
      status: i.status,
      ...(i.paidPaise > 0 ? { paidAmount: toRupees(i.paidPaise) } : {}),
      ...(i.paidOn ? { paidOn: i.paidOn } : {}),
      ...(i.receiptNo ? { receiptNo: i.receiptNo } : {}),
      ...(i.paidBy?.length ? { paidBy: i.paidBy.map((p) => ({ name: p.name, amount: toRupees(p.amountPaise) })) } : {}),
    }),
  )
  return {
    studentId,
    heads: api.heads.map((h) => ({ name: h.name, amount: toRupees(h.amountPaise) })),
    // The year's fee, a balance brought forward, and extra charges such as the hostel fee (each a due of its own).
    annualFee: toRupees(
      api.annualFeePaise +
        Math.max(0, api.openingBalancePaise) +
        api.instalments.reduce((s, i) => s + (i.kind === 'extra_charge' ? i.amountPaise : 0), 0),
    ),
    paid: toRupees(api.paidPaise),
    due: toRupees(api.instalments.reduce((s, i) => s + i.remainingPaise, 0)),
    concessions: api.concessions.map((c) => ({ name: c.name, amount: toRupees(c.amountPaise) })),
    instalments,
    // Prompt 18: credit held, late fees, and the guardians who may be named as the payer.
    credit: toRupees(api.advancePaise ?? 0),
    lateFees: toRupees(api.lateFeePaise ?? 0),
    payerOptions: api.guardians ?? [],
    // Hostel (Task 7): the office's notes, which only school-wide readers get.
    ...(api.notes?.length ? { notes: api.notes } : {}),
  }
}

/** A payment on an account as the app's payment (a payment made before ZoCampus has no receipt number). */
export function accountPaymentOf(p: ApiAccountPayment, studentId: string): Payment {
  return {
    id: p.id,
    studentId,
    date: p.date,
    amount: toRupees(p.amountPaise),
    mode: (p.mode ?? 'cash') as PaymentMode,
    receiptNo: p.receiptNo ?? '',
    head: p.head,
    status: 'success',
    ...(p.time ? { time: p.time } : {}),
    ...(p.kind === 'receipt' ? { channel: 'counter' as const } : {}),
    ...(p.collectedByName ? { collectedByName: p.collectedByName } : {}),
    ...(p.reference ? { reference: p.reference } : {}),
    ...(p.remarks ? { remarks: p.remarks } : {}),
    ...(p.status === 'cancelled' ? { cancelled: { reason: '', byName: '', at: '' } } : {}),
    ...(p.payerName ? { payerName: p.payerName } : {}),
    ...(p.refundedPaise ? { refunded: toRupees(p.refundedPaise) } : {}),
  }
}

/** A receipt as the app's payment, with what the receipt itself says (the student, its lines, the balance after). */
export function receiptPaymentOf(r: ApiReceipt): Payment {
  return {
    id: r.id,
    studentId: studentAppId(r.student.id, r.student.admissionNo),
    date: r.issuedOn,
    time: istTime(r.issuedAt),
    amount: toRupees(r.amountPaise),
    mode: r.mode,
    receiptNo: r.receiptNo,
    head: r.head,
    status: 'success',
    // Prompt 19: counter, or online (paid by a parent through the school's gateway).
    channel: r.channel ?? 'counter',
    collectedByName: r.collectedByName,
    ...(r.reference ? { reference: r.reference } : {}),
    ...(r.bank ? { bank: r.bank } : {}),
    ...(r.remarks ? { remarks: r.remarks } : {}),
    ...(r.balanceAfterPaise !== undefined ? { balanceAfter: toRupees(r.balanceAfterPaise) } : {}),
    lines: r.lines.map((l) => ({ label: l.label, amount: toRupees(l.amountPaise) })),
    party: {
      name: r.student.name,
      admissionNo: r.student.admissionNo,
      classLabel: r.student.sectionLabel,
      rollNo: r.student.rollNo,
      parent: r.student.guardianName,
    },
    ...(r.cancellation ? { cancelled: { ...r.cancellation, at: istDateTime(r.cancellation.at) } } : {}),
    ...(r.payerName ? { payerName: r.payerName } : {}),
    ...(r.refundedPaise ? { refunded: toRupees(r.refundedPaise) } : {}),
    ...(r.refunds?.length
      ? {
          refunds: r.refunds.map((f) => ({
            id: f.id,
            amount: toRupees(f.amountPaise),
            mode: f.mode,
            ...(f.reference ? { reference: f.reference } : {}),
            reason: f.reason,
            requestedByName: f.requestedByName,
            requestedOn: f.requestedOn,
            status: f.status,
            ...(f.decidedByName ? { decidedByName: f.decidedByName } : {}),
            ...(f.decidedOn ? { decidedOn: f.decidedOn } : {}),
            ...(f.note ? { note: f.note } : {}),
          })),
        }
      : {}),
  }
}

/** An API closing as the app's day closing. */
export function dayClosingOf(c: ApiDayClosing): DayClosing {
  return {
    id: c.id,
    date: c.date,
    closedAt: istTime(c.closedAt),
    closedBy: c.closedByName,
    closedByName: c.closedByName,
    slipNo: c.slipNo,
    deposited: toRupees(c.depositedPaise),
    toDeposit: toRupees(c.toDepositPaise),
  }
}

// ── Reads the selectors make ─────────────────────────────────────────────────────────────────────────────────────

const cache = () => useFeesCache.getState()
const isDemo = () => useSession.getState().school?.subdomain === 'aarambh'

/** Whether the selectors answer from the API (an API session), and whether the demo may fall back to the mock. */
export const feesFromApi = () => isApiSource()
/** The demo school falls back to the mock until the API has answered; any other school sees only the API's. */
export const mockFallback = () => isDemo()

let accountMemo: { api: ApiFeeAccount; id: string; view: FeeAccount } | null = null
/** A student's account from the API (undefined until it has loaded). */
export function cachedFeeAccount(studentId: string): FeeAccount | undefined {
  const api = cache().accounts[studentId]
  if (!api) return undefined
  if (accountMemo?.api !== api || accountMemo.id !== studentId) {
    accountMemo = { api, id: studentId, view: feeAccountOf(api, studentId) }
  }
  return accountMemo.view
}

export const feeAccountLoaded = (studentId: string) => Boolean(cache().accounts[studentId])

/**
 * A student's fee ledger from the API (Prompt 18: the account ledger view): every entry as it went in, oldest first,
 * charges and late fees as debits, payments, concessions and credits as credits, refunds as debits, with the running
 * balance (which ends at the sum of the ledger: negative is credit held).
 */
export function cachedFeeLedger(studentId: string): LedgerRow[] | undefined {
  const api = cache().accounts[studentId]
  if (!api) return undefined
  let balance = 0
  return api.ledger.map((e) => {
    balance += e.amountPaise
    const extra = [e.payerName && `paid by ${e.payerName}`, e.reason || e.note].filter(Boolean).join(' · ')
    return {
      id: e.id,
      date: e.effectiveOn,
      particulars: extra ? `${e.description} · ${extra}` : e.description,
      ...(e.amountPaise > 0 ? { debit: toRupees(e.amountPaise) } : { credit: toRupees(-e.amountPaise) }),
      balance: toRupees(balance),
    }
  })
}

/**
 * One line of the account's activity (the counter's Ledger list, the parent's refunds): a receipt or a payment made
 * before ZoCampus (`payment`), money handed back from a receipt, a late fee charged, a concession taken off, or an
 * extra charge added (the hostel fee).
 */
export type AccountActivity =
  | { kind: 'payment'; id: string; date: string; payment: Payment }
  | {
      kind: 'refund' | 'late_fee' | 'concession' | 'extra_charge'
      id: string
      date: string
      /** Refunds: the receipt the money was handed back from. */
      receiptNo?: string
      /**
       * What it is, after its kind: "Cash" (how a refund was handed back), "Term 3 (10 Oct)", "Merit (Term 3)",
       * "Hostel fee".
       */
      detail: string
      /** Rupees, always positive: the kind says which way it goes. */
      amount: number
    }

/**
 * An API account's activity, newest first: every payment (cancelled receipts included, marked), and from the ledger
 * every refund, late fee, concession and extra charge that stands (one that was reversed is gone, like its reversal).
 * The fee charges themselves are the instalments above the list.
 */
export function accountActivityOf(api: ApiFeeAccount, payments: readonly Payment[]): AccountActivity[] {
  const gone = new Set<string>()
  for (const e of api.ledger) {
    if (e.type === 'reversal' && e.reversesEntryId) gone.add(e.reversesEntryId).add(e.id)
  }
  const rows: { at: string; row: AccountActivity }[] = payments.map((p) => ({
    at: `${p.date}T${p.time ?? ''}`,
    row: { kind: 'payment', id: p.id, date: p.date, payment: p },
  }))
  for (const e of api.ledger) {
    if (gone.has(e.id)) continue
    if (e.type !== 'refund' && e.type !== 'late_fee' && e.type !== 'concession' && e.type !== 'extra_charge') continue
    // "Refund of AY26-0336 · Cash", "Late fee · Term 3 (10 Oct)", "Merit scholarship (Term 3)", "Hostel fee".
    const detail =
      e.type === 'concession' || e.type === 'extra_charge'
        ? e.description
        : e.description.includes(' · ')
          ? e.description.split(' · ').slice(1).join(' · ')
          : ''
    rows.push({
      at: `${e.effectiveOn}T${istTime(e.createdAt)}`,
      row: {
        kind: e.type,
        id: e.id,
        date: e.effectiveOn,
        ...(e.receiptNo ? { receiptNo: e.receiptNo } : {}),
        detail,
        amount: toRupees(Math.abs(e.amountPaise)),
      },
    })
  }
  // Newest first; entries of one moment keep the ledger's order reversed (stable sort over the reversed list).
  return rows
    .reverse()
    .sort((a, b) => b.at.localeCompare(a.at))
    .map((x) => x.row)
}

/** A student's account activity from the API (see accountActivityOf); undefined until the account is loaded. */
export function cachedAccountActivity(studentId: string): AccountActivity[] | undefined {
  const api = cache().accounts[studentId]
  if (!api) return undefined
  return accountActivityOf(api, cachedPayments(studentId) ?? [])
}

/** A student's payments from the API, newest first (receipts as the receipt cache knows them). */
export function cachedPayments(studentId: string): Payment[] | undefined {
  const api = cache().accounts[studentId]
  if (!api) return undefined
  const receipts = cache().receipts
  return api.payments.map((p) => (receipts[p.id] ? receiptPaymentOf(receipts[p.id]!) : accountPaymentOf(p, studentId)))
}

/** The counter's day from the API, once loaded. */
export const cachedDayEnd = (): ApiDayEnd | null => cache().dayEnd

/** The day's receipts as payments, newest first (cancelled ones included, marked). */
export function cachedCollections(): Payment[] | undefined {
  return cache().dayEnd?.receipts.map(receiptPaymentOf)
}

export function cachedDayClosing(): DayClosing | undefined {
  const closing = cache().dayEnd?.closing
  if (!closing) return undefined
  return { ...dayClosingOf(closing), paymentIds: cache().dayEnd!.receipts.filter((r) => r.status === 'issued').map((r) => r.id) }
}

/** A receipt by id as a payment (the print page, the dialog). */
export function cachedReceiptPayment(id: string): Payment | undefined {
  const r = cache().receipts[id]
  return r ? receiptPaymentOf(r) : undefined
}

/** Past closings with their frozen totals and deposits, as the Day-end tab's rows. */
export function cachedDayClosings() {
  return cache().closings?.map((c) => ({
    ...dayClosingOf(c),
    count: c.totals.count,
    total: toRupees(c.totals.totalPaise),
    cash: toRupees(c.totals.cashPaise),
    instruments: toRupees(c.totals.instrumentsPaise),
    instrumentCount: c.totals.instrumentCount,
  }))
}
