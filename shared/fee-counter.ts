// The fee counter, receipts and day-end (Prompt 17; PRD FEE-2, FEE-3, FEE-4, FEE-5): the contract between the app's
// Fees → Counter and Day-end tabs, the receipt dialog and print page, and the API (server/src/routes/fees-counter.ts).
// Amounts are integer paise. The money rules are shared/fee-ledger.ts (allocatePayment); the day's totals are here so
// the app and the API add up the same way.
//
//   POST /v1/fees/counter/collect             CollectBody → ApiReceipt (201): the payment, its ledger entries and a
//                                             receipt numbered from the school's gapless series, in one transaction
//   GET  /v1/fees/receipts/:id                ApiReceipt (the print page and the dialog; a parent: own children)
//   POST /v1/fees/receipts/:id/cancel         CancelReceiptBody → ApiReceipt: reversal entries, the receipt stays
//                                             visible as cancelled and its number is never used again
//   GET  /v1/fees/day-end?date=               ApiDayEnd: the day's receipts and totals (frozen once closed)
//   POST /v1/fees/day-end/close               → ApiDayEnd: closes today's counter (no more collections today)
//   GET  /v1/fees/day-closings?before=&limit= ApiClosingsPage: past closings with their bank deposits
//   POST /v1/fees/day-closings/:id/deposits   DepositBody → ApiDayClosing: a bank deposit matched to a closing
import type { PaymentMode } from './types/fees'

/** How the counter takes money (online payments, Prompt 19, add net banking through the gateway). */
export const COUNTER_MODES = ['cash', 'cheque', 'dd', 'upi', 'card'] as const
export type CounterMode = (typeof COUNTER_MODES)[number]

/** Every payment mode, in the order the day-end lists them (cash first). */
export const DAY_END_MODES: readonly PaymentMode[] = ['cash', 'cheque', 'dd', 'upi', 'card', 'netbanking']

/** What each counter mode must carry: a reference (cheque or DD number, UPI id, approval code) and the bank. */
export const COUNTER_MODE_NEEDS: Record<CounterMode, { reference: boolean; bank: boolean }> = {
  cash: { reference: false, bank: false },
  cheque: { reference: true, bank: true },
  dd: { reference: true, bank: true },
  upi: { reference: true, bank: false },
  card: { reference: true, bank: false },
}

/** Cheques and DDs go to the bank with the day's deposit and clear later. */
export const isInstrumentMode = (mode: PaymentMode): boolean => mode === 'cheque' || mode === 'dd'

export const COUNTER_LIMITS = {
  reference: 30,
  bank: 40,
  remarks: 200,
  reason: 500,
  /** A cancellation's reason must say something. */
  minReason: 5,
  depositReference: 40,
  depositNote: 200,
} as const

/** POST /v1/fees/counter/collect. The student is the API's id; the day is the server's (IST). */
export interface CollectBody {
  studentId: string
  amountPaise: number
  mode: CounterMode
  /** Cheque or DD number, UPI transaction id or card approval code (required for every mode but cash). */
  reference?: string
  /** Cheques and DDs. */
  bank?: string
  remarks?: string
  /**
   * Who paid (Prompt 18): one of the student's guardians. Two guardians may each pay part of one instalment; the
   * account shows what each paid.
   */
  payerGuardianId?: string
}

export interface CancelReceiptBody {
  reason: string
}

export interface DepositBody {
  /** The day the money went into the bank (not before the closing, not in the future). */
  depositedOn: string
  amountPaise: number
  /** The bank's slip or challan number. */
  reference: string
  note?: string
}

export interface ApiReceiptLine {
  /** "Term 3", "Term 3 (part)", "Brought forward". */
  label: string
  amountPaise: number
}

/**
 * A cheque or DD: received at the counter until the day closes (it goes to the bank with the deposit slip), then in
 * clearing. Clearing and bounces are recorded later (a bounce cancels the receipt, with its reason).
 */
export type InstrumentStatus = 'received' | 'in_clearing'

/** A refund against a receipt (Prompt 18; the full record is shared/fee-concessions.ts ApiRefund). */
export interface ApiReceiptRefund {
  id: string
  amountPaise: number
  /** How the money is handed back. */
  mode: PaymentMode
  reference: string | null
  reason: string
  requestedByName: string
  requestedOn: string
  status: 'pending' | 'approved' | 'rejected'
  decidedByName: string | null
  decidedOn: string | null
  note: string | null
}

export interface ApiReceipt {
  id: string
  /** "AY26-0336" */
  receiptNo: string
  /** "2026-27": the April–March year whose series numbered it. */
  financialYear: string
  /** The IST day it was issued. */
  issuedOn: string
  issuedAt: string
  student: {
    id: string
    name: string
    admissionNo: string
    /** "10-A" */
    sectionLabel: string | null
    rollNo: number | null
    /** The first guardian, as the receipt names the parent. */
    guardianName: string | null
  }
  amountPaise: number
  mode: PaymentMode
  /** counter: taken at the fee counter. online (Prompt 19): paid by a parent through the school's gateway. */
  channel: 'counter' | 'online'
  reference: string | null
  bank: string | null
  remarks: string | null
  collectedByName: string
  /** The guardian who paid, when the counter named one (Prompt 18). */
  payerName: string | null
  /** What it paid, as issued: "Term 2, Term 3 (part)", "Advance (credit)" for what was more than was owed. */
  head: string
  lines: ApiReceiptLine[]
  /**
   * What was still owed on the account right after it (removed without the fee_dues field rule); negative when the
   * account holds credit (Prompt 18).
   */
  balanceAfterPaise?: number
  /** Handed back from it so far through approved refunds (Prompt 18). */
  refundedPaise: number
  /** Refunds asked for against it (Prompt 18), oldest first: waiting for approval, approved or rejected. */
  refunds: ApiReceiptRefund[]
  status: 'issued' | 'cancelled'
  cancellation: { reason: string; byName: string; at: string } | null
  /** Cheques and DDs only. */
  instrumentStatus: InstrumentStatus | null
}

export interface ApiModeTotal {
  mode: PaymentMode
  count: number
  amountPaise: number
}

export interface ApiDayTotals {
  /** Receipts that count (cancelled ones don't). */
  count: number
  totalPaise: number
  /** Every mode in DAY_END_MODES order, zeros included. */
  byMode: ApiModeTotal[]
  /** Expected in the cash drawer. */
  cashPaise: number
  cashCount: number
  /** Cheques and DDs to deposit. */
  instrumentsPaise: number
  instrumentCount: number
  /** UPI, card and net banking: settled to the bank directly. */
  digitalPaise: number
  /** Of the digital money, what parents paid online through the gateway (Prompt 19). */
  onlinePaise: number
  onlineCount: number
}

export interface ApiBankDeposit {
  id: string
  depositedOn: string
  amountPaise: number
  reference: string
  note: string | null
  recordedByName: string
  recordedAt: string
}

export interface ApiDayClosing {
  id: string
  date: string
  closedAt: string
  closedByName: string
  /** "DS-260910" */
  slipNo: string
  /** Frozen when the day closed. */
  totals: ApiDayTotals
  /** What goes to the bank: cash and cheques/DDs. */
  toDepositPaise: number
  /** Matched so far. */
  depositedPaise: number
  deposits: ApiBankDeposit[]
}

export interface ApiDayEnd {
  date: string
  /** The counter takes collections today (false once closed, or for a past day). */
  open: boolean
  closing: ApiDayClosing | null
  /** The closing's frozen totals once closed; otherwise the receipts issued so far that still count. */
  totals: ApiDayTotals
  /** Every receipt issued that day, newest first, cancelled ones included (marked). */
  receipts: ApiReceipt[]
}

export interface ApiClosingsPage {
  closings: ApiDayClosing[]
  /** Pass back as ?before= for older closings; null on the last page. */
  nextBefore: string | null
}

/** The day's totals from its receipts: cancelled receipts don't count. */
export function dayTotals(
  receipts: readonly (Pick<ApiReceipt, 'mode' | 'amountPaise' | 'status'> & { channel?: ApiReceipt['channel'] })[],
): ApiDayTotals {
  const counted = receipts.filter((r) => r.status === 'issued')
  const byMode = DAY_END_MODES.map((mode): ApiModeTotal => {
    const of = counted.filter((r) => r.mode === mode)
    return { mode, count: of.length, amountPaise: of.reduce((s, r) => s + r.amountPaise, 0) }
  })
  const pick = (mode: PaymentMode) => byMode.find((m) => m.mode === mode)!
  const totalPaise = counted.reduce((s, r) => s + r.amountPaise, 0)
  const instruments = [pick('cheque'), pick('dd')]
  const instrumentsPaise = instruments.reduce((s, m) => s + m.amountPaise, 0)
  const online = counted.filter((r) => r.channel === 'online')
  return {
    count: counted.length,
    totalPaise,
    byMode,
    cashPaise: pick('cash').amountPaise,
    cashCount: pick('cash').count,
    instrumentsPaise,
    instrumentCount: instruments.reduce((s, m) => s + m.count, 0),
    digitalPaise: totalPaise - pick('cash').amountPaise - instrumentsPaise,
    onlinePaise: online.reduce((s, r) => s + r.amountPaise, 0),
    onlineCount: online.length,
  }
}

/** The deposit slip's number for a day: DS-YYMMDD. */
export function slipNoOf(date: string): string {
  return `DS-${date.slice(2, 4)}${date.slice(5, 7)}${date.slice(8, 10)}`
}
