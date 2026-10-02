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
}
