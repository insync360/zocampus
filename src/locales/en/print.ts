import type { Dict } from '../types'

/**
 * Printable documents (/print/*, Prompt 32). The documents a family or a teacher prints — fee receipt, payslip,
 * class timetable — follow the active language. Office documents (certificate, attendance register, report card)
 * print in English with the rest of the console, which console roles see anyway.
 */
export default {
  // Page chrome: toolbar, letterhead, footer, and the "not in this session" state
  hint: 'Use your browser’s print dialogue to print this page or save it as a PDF.',
  affiliated: 'Affiliated to {board} · Academic year {year}',
  generated: 'Generated on {date}, {time}',
  computerGenerated: 'Computer-generated document from School OS.',
  'missing.title': 'Nothing to print',
  'missing.action': 'Go back',
  'missing.receipt': 'This receipt is not in this session. Open the payment in Fees and print it again.',
  'missing.payslip': 'This payslip is not in this session. Open it in Payslips and print it again.',
  'missing.certificate': 'This certificate is not in this session. Issue it again from the student’s profile.',
  'missing.reportCard': 'This report card is not in this session. Open the exam and print it again.',
  'missing.timetable': 'This class has no timetable yet. Build it in Timetable and print it again.',
  'missing.register': 'This section has no students on School OS, so there is no register to print.',

  // Fee receipt
  'receipt.doc': 'Fee receipt',
  'receipt.copy.school': 'School copy',
  'receipt.copy.parent': 'Parent copy',
  'receipt.no': 'Receipt no.',
  'receipt.admissionNo': 'Admission no.',
  'receipt.parent': 'Parent / guardian',
  'receipt.particulars': 'Particulars',
  'receipt.line': 'School fees · {head}',
  'receipt.total': 'Total received',
  'receipt.inWords': 'In words',
  'receipt.mode': 'Mode',
  'receipt.ref': 'Reference',
  'receipt.receivedBy': 'Received by',
  'receipt.signature': 'Cashier',
  'receipt.heads': 'Fee heads for the year',
  'receipt.concession': 'Concession',
  'receipt.annual': 'Annual fee',
  'receipt.paidToDate': 'Paid to date',
  'receipt.balance': 'Balance due',
  'receipt.cut': 'Cut here',
  'receipt.cancelled': 'CANCELLED · this receipt is not valid',

  // Payslip
  'payslip.doc': 'Payslip for {month}',
  'payslip.employee': 'Employee',
  'payslip.employeeId': 'Employee ID',
  'payslip.designation': 'Designation',
  'payslip.department': 'Department',
  'payslip.joined': 'Date of joining',
  'payslip.pan': 'PAN',
  'payslip.bank': 'Bank account',
  'payslip.paidOn': 'Paid on',
  'payslip.daysPaid': 'Days paid',
  'payslip.lop': 'Loss of pay (days)',
  'payslip.earnings': 'Earnings',
  'payslip.deductions': 'Deductions',
  'payslip.gross': 'Gross earnings',
  'payslip.totalDeductions': 'Total deductions',
  'payslip.net': 'Net pay',
  'payslip.inWords': 'Net pay in words',
  'payslip.signature': 'Authorised signatory',
  'payslip.forSchool': 'For {school}',

  // Class timetable
  'timetable.doc': 'Class timetable',
  'timetable.classTeacher': 'Class teacher',
  'timetable.room': 'Room',
  'timetable.free': 'Free',
  'timetable.effective': 'Timetable as on {date}',
  'timetable.periods': '{count} periods a week',
} satisfies Dict
