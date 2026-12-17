// Fee types shared by the app and the server.
import type { ISODate } from './common'

export type FeeStatus = 'paid' | 'due' | 'overdue'

export interface FeeInstalment {
  /** "Term 1" */
  name: string
  dueDate: ISODate
  amount: number
  status: FeeStatus
  /** Amount paid so far towards a part-paid instalment (status stays due/overdue until covered). */
  paidAmount?: number
  paidOn?: ISODate
  /** Latest receipt that paid towards this instalment. */
  receiptNo?: string
  /**
   * API sessions (Prompt 18): an instalment of the plan, a balance brought forward, an instalment's late fees, a
   * refund owed again, or an extra charge such as the hostel fee (Dec 2026). Unset (the mock): an instalment.
   */
  kind?: 'instalment' | 'brought_forward' | 'late_fee' | 'refund' | 'extra_charge'
  /** Who paid towards it at the counter (API sessions, Prompt 18: two guardians may each pay part). */
  paidBy?: { name: string; amount: number }[]
}

/** A refund asked for against a receipt (API sessions, Prompt 18). Rupees. */
export interface PaymentRefund {
  id: string
  amount: number
  mode: PaymentMode
  reference?: string
  reason: string
  requestedByName: string
  requestedOn: ISODate
  status: 'pending' | 'approved' | 'rejected'
  decidedByName?: string
  decidedOn?: ISODate
  note?: string
}

export type PaymentMode = 'upi' | 'card' | 'netbanking' | 'cash' | 'cheque' | 'dd'

export interface Payment {
  id: string
  studentId: string
  date: ISODate
  amount: number
  mode: PaymentMode
  receiptNo: string
  /** What it paid for, e.g. "Term 2" or "Term 3 (part)" */
  head: string
  status: 'success' | 'pending' | 'failed'
  /** "11:05" for payments made in the app */
  time?: string
  /** Where it was taken. Unset on older records: cash, cheque and DD count as counter, the rest as online. */
  channel?: 'online' | 'counter'
  /** Staff id of the cashier (counter payments). */
  collectedBy?: string
  /** Cheque / DD number, UPI transaction id or card approval code. */
  reference?: string
  remarks?: string
  // Receipts from the API (Prompt 17): what the receipt itself says, so the dialog and print page need nothing else.
  /** The cashier's name as the receipt records it. */
  collectedByName?: string
  /** Cheques and DDs. */
  bank?: string
  /** Still owed right after it (absent without the fee_dues field rule). */
  balanceAfter?: number
  /** What it paid, as issued: "Term 3", "Term 3 (part)". */
  lines?: { label: string; amount: number }[]
  /** The student as the receipt names them. */
  party?: { name: string; admissionNo: string; classLabel: string | null; rollNo: number | null; parent: string | null }
  /** A cancelled receipt: it stays visible, its number is never used again. */
  cancelled?: { reason: string; byName: string; at: string }
  // Prompt 18 (API sessions).
  /** The guardian who paid, when the counter named one. */
  payerName?: string
  /** Handed back from it through approved refunds. */
  refunded?: number
  /** Refunds asked for against it, oldest first. */
  refunds?: PaymentRefund[]
}
