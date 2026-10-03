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
const istDateTime = (iso: string) => istLocal(iso).slice(0, 16)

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
    annualFee: toRupees(api.annualFeePaise + Math.max(0, api.openingBalancePaise)),
    paid: toRupees(api.paidPaise),
    due: toRupees(api.instalments.reduce((s, i) => s + i.remainingPaise, 0)),
    concessions: api.concessions.map((c) => ({ name: c.name, amount: toRupees(c.amountPaise) })),
    instalments,
    // Prompt 18: credit held, late fees, and the guardians who may be named as the payer.
    credit: toRupees(api.advancePaise ?? 0),
    lateFees: toRupees(api.lateFeePaise ?? 0),
    payerOptions: api.guardians ?? [],
  }
}

/** A payment on an account as the app's payment (a payment made before School OS has no receipt number). */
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
    channel: 'counter',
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
