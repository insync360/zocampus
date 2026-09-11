// Teacher "Students" and "Me" fixtures (Prompt 13).
import type { ReimbursementClaim, StudentRemark } from '../types'

/** Days a year for each leave type. The days left are on each staff record (staff.leaveBalance). */
export const LEAVE_ENTITLEMENT = { CL: 12, SL: 10, EL: 15 } as const
export const LEAVE_TYPE_NAME = { CL: 'Casual leave', SL: 'Sick leave', EL: 'Earned leave' } as const

/** Salary is credited on the last day of the month. (The July and August payslips are in data/staff.ts.) */
export const PAYSLIP_PAID_ON: Record<string, string> = { '2026-08': '2026-08-31', '2026-07': '2026-07-31' }

/** Who can see fee details on a student's profile. Teachers see "Fee details are visible to the office". */
export const ROLE_PERMISSIONS: Record<string, { viewFees: boolean }> = {
  teacher: { viewFees: false },
  staff: { viewFees: false },
  principal: { viewFees: true },
  admin: { viewFees: true },
  accountant: { viewFees: true },
  parent: { viewFees: true },
}

/** The demo file the "Attach receipt" button adds to a claim. */
export const DEMO_RECEIPT_FILE = 'receipt-auto-fare.jpg'

/** Priya's remarks on her students. */
export const studentRemarks: StudentRemark[] = [
  { id: 'rm-1', studentId: 'stu-rahul', category: 'positive', text: 'Helped two classmates with quadratic equations during the lab period.', date: '2026-09-08', by: 'stf-priya', sharedWithParent: true },
  { id: 'rm-2', studentId: 'stu-rahul', category: 'behaviour', text: 'Chatting during assembly. Spoke to him after class and he apologised.', date: '2026-08-18', by: 'stf-priya', sharedWithParent: false },
  { id: 'rm-3', studentId: 'stu-rahul', category: 'academic', text: 'Scored 22/25 in the Unit Test 1 Maths paper. Should practise word problems.', date: '2026-07-30', by: 'stf-priya', sharedWithParent: true },
  { id: 'rm-4', studentId: 'stu-10a-05', category: 'attention', text: 'Absent three days in a row. Called the parents on 9 Sep; waiting to hear back.', date: '2026-09-09', by: 'stf-priya', sharedWithParent: false },
  { id: 'rm-5', studentId: 'stu-10a-18', category: 'attention', text: 'Absent three days running with no message from home.', date: '2026-09-09', by: 'stf-priya', sharedWithParent: false },
  { id: 'rm-6', studentId: 'stu-10a-07', category: 'positive', text: 'Top score in the June class test. Well done.', date: '2026-06-30', by: 'stf-priya', sharedWithParent: true },
  { id: 'rm-7', studentId: 'stu-9b-10', category: 'academic', text: 'Quick with polynomials; ready for the olympiad practice set.', date: '2026-09-04', by: 'stf-priya', sharedWithParent: true },
]

/**
 * Staff reimbursement claims: Priya's (her Me → Claims tab) and a few from other staff for HR's claims queue.
 * New claims continue the numbering.
 */
export const reimbursementClaims: ReimbursementClaim[] = [
  { id: 'CLM-0036', staffId: 'stf-priya', type: 'Other', amount: 1_250, date: '2026-08-29', description: 'Graph paper and geometry kits for the Maths lab', receiptName: 'stationery-bill.pdf', status: 'approved', submittedOn: '2026-08-30' },
  { id: 'CLM-0031', staffId: 'stf-priya', type: 'Travel', amount: 640, date: '2026-08-22', description: 'Auto fare to the inter-school maths olympiad, Jayanagar', receiptName: 'auto-receipt-2208.jpg', status: 'paid', submittedOn: '2026-08-23' },
  { id: 'CLM-0019', staffId: 'stf-priya', type: 'Other', amount: 2_400, date: '2026-07-18', description: 'Workshop fee: CBSE assessment training', status: 'rejected', submittedOn: '2026-07-19', note: "Covered by the school's training budget" },
  // Other staff (HR's queue only).
  { id: 'CLM-0035', staffId: 'stf-arjun', type: 'Other', amount: 1_499, date: '2026-09-08', description: 'Replacement keyboard for the computer lab', receiptName: 'keyboard-invoice.pdf', status: 'submitted', submittedOn: '2026-09-09' },
  { id: 'CLM-0034', staffId: 'stf-harpreet', type: 'Travel', amount: 1_850, date: '2026-09-03', description: 'Bus fare for the inter-school athletics meet, Mysuru', receiptName: 'ksrtc-tickets.pdf', status: 'submitted', submittedOn: '2026-09-05' },
  { id: 'CLM-0033', staffId: 'stf-mary', type: 'Other', amount: 960, date: '2026-09-01', description: 'First-aid supplies for the sick room', receiptName: 'pharmacy-bill.jpg', status: 'submitted', submittedOn: '2026-09-02' },
  { id: 'CLM-0032', staffId: 'stf-imran', type: 'Travel', amount: 2_300, date: '2026-08-27', description: 'Diesel for Route 2 while the fuel card was blocked', receiptName: 'fuel-receipt.jpg', status: 'approved', submittedOn: '2026-08-28' },
  { id: 'CLM-0030', staffId: 'stf-ravi', type: 'Travel', amount: 540, date: '2026-08-20', description: 'Auto fare for science fair judging at a partner school', receiptName: 'auto-2008.jpg', status: 'paid', submittedOn: '2026-08-21' },
]
