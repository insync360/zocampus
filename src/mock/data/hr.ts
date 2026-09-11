// HR and payroll fixtures (Prompt 26). Pay itself comes from each staff record's salary and the payslips fixture
// (one source); this file adds leave policy, salary templates, bank details, other deductions, holidays, Form 16
// and the payroll calendar. Fixed seed, so every reload is identical.
import type { Form16Record, Holiday, LeavePolicy, LineItem, PayrollRun, SalaryAssignment, SalaryComponent, SalaryTemplate, SalaryTemplateId, Staff } from '../types'
import { staff } from './staff'
import { createRng } from './util'

const rng = createRng(2626)

/** ESI applies when monthly gross is this or less. */
export const ESI_WAGE_LIMIT = 21_000
/** Karnataka professional tax, a month. */
export const PT_MONTHLY = 200

/** The quotas for CL, SL and EL match LEAVE_ENTITLEMENT (12, 10, 15). */
export const LEAVE_POLICIES: LeavePolicy[] = [
  { code: 'CL', name: 'Casual leave', quota: 12, accrual: 'Credited in full on 1 April', carryForward: 'Lapses on 31 March', encashment: 'Not encashable' },
  { code: 'SL', name: 'Sick leave', quota: 10, accrual: 'Credited in full on 1 April', carryForward: 'Up to 30 days', encashment: 'Not encashable' },
  { code: 'EL', name: 'Earned leave', quota: 15, accrual: '1.25 days a month', carryForward: 'Up to 45 days', encashment: 'Up to 15 days a year, at basic + DA' },
  { code: 'ML', name: 'Maternity leave', quota: 182, accrual: 'On eligibility (26 weeks)', carryForward: '—', encashment: 'Not encashable' },
  { code: 'PL', name: 'Paternity leave', quota: 5, accrual: 'On eligibility', carryForward: '—', encashment: 'Not encashable' },
  { code: 'LOP', name: 'Leave without pay', quota: null, accrual: 'When other leave is used up', carryForward: '—', encashment: '—' },
]

/** Every template shares the salary rules the payslips use: HRA 40% and DA 10% of basic, ₹1,600 transport, PF 12% up to ₹1,800, PT ₹200. */
function components(extra: SalaryComponent[]): SalaryComponent[] {
  return [
    { id: 'basic', name: 'Basic', kind: 'fixed', value: 0, unit: 'staff', note: 'From the staff record' },
    { id: 'hra', name: 'HRA', kind: 'fixed', value: 40, unit: 'percent' },
    { id: 'da', name: 'DA', kind: 'fixed', value: 10, unit: 'percent' },
    { id: 'ta', name: 'Transport allowance', kind: 'fixed', value: 1_600, unit: 'month' },
    ...extra,
    { id: 'pf', name: 'Provident fund', kind: 'fixed', value: 12, unit: 'percent', deduction: true, note: 'Up to ₹1,800 a month' },
    { id: 'pt', name: 'Professional tax', kind: 'fixed', value: PT_MONTHLY, unit: 'month', deduction: true, note: 'When gross is ₹25,000 or more' },
  ]
}

export const SALARY_TEMPLATES: SalaryTemplate[] = [
  {
    id: 'pgt', name: 'PGT', description: 'Principal and post-graduate teachers', basicRange: [55_000, 1_00_000],
    components: components([
      { id: 'exam', name: 'Exam duty allowance', kind: 'variable', value: 500, unit: 'day' },
      { id: 'books', name: 'Books and journals', kind: 'claim', value: 1_000, unit: 'cap' },
    ]),
    changes: [],
  },
  {
    id: 'tgt', name: 'TGT', description: 'Trained graduate teachers, Classes 6–10', basicRange: [34_000, 55_000],
    components: components([
      { id: 'sub', name: 'Substitution allowance', kind: 'variable', value: 300, unit: 'day' },
      { id: 'books', name: 'Books and journals', kind: 'claim', value: 750, unit: 'cap' },
    ]),
    changes: [],
  },
  {
    id: 'prt', name: 'PRT', description: 'Primary teachers, Classes 1–5', basicRange: [28_000, 38_000],
    components: components([
      { id: 'sub', name: 'Substitution allowance', kind: 'variable', value: 250, unit: 'day' },
      { id: 'books', name: 'Books and teaching aids', kind: 'claim', value: 600, unit: 'cap' },
    ]),
    changes: [],
  },
  {
    id: 'office', name: 'Office', description: 'Administration, accounts, front office, IT and health', basicRange: [22_000, 40_000],
    components: components([
      { id: 'ot', name: 'Overtime', kind: 'variable', value: 400, unit: 'day' },
      { id: 'phone', name: 'Phone and internet', kind: 'claim', value: 500, unit: 'cap' },
    ]),
    changes: [],
  },
  {
    id: 'support', name: 'Support', description: 'Drivers, security, lab and facilities staff', basicRange: [15_000, 28_000],
    components: components([
      { id: 'night', name: 'Night duty allowance', kind: 'variable', value: 300, unit: 'day' },
      { id: 'uniform', name: 'Uniform', kind: 'claim', value: 100, unit: 'cap' },
    ]),
    changes: [],
  },
]

/** The template a staff member starts the year on. */
function defaultTemplate(s: Staff): SalaryTemplateId {
  if (s.designation === 'Principal') return 'pgt'
  if (s.type === 'teaching') return 'tgt'
  return ['Transport', 'Facilities', 'Science'].includes(s.department) ? 'support' : 'office'
}

/** Everyone was assigned a template when the year opened (1 Apr). Later changes are added with their own date. */
export const salaryAssignments: SalaryAssignment[] = staff.map((s) => ({ staffId: s.id, templateId: defaultTemplate(s), effectiveFrom: '2026-04-01' }))

const BANK_NAMES = ['Canara Bank', 'State Bank of India', 'HDFC Bank', 'ICICI Bank', 'Karnataka Bank']
/** Salary accounts. Prakash Naik and Neha Joshi haven't given their bank details yet. */
export const STAFF_BANK: Record<string, { bank: string; accountNo: string } | undefined> = Object.fromEntries(
  staff.map((s) => [s.id, ['stf-prakash', 'stf-neha'].includes(s.id) ? undefined : { bank: rng.pick(BANK_NAMES), accountNo: `•••• ${rng.int(1000, 9999)}` }]),
)

/** Deductions other than PF, ESI, PT and TDS, from September: Kiran Kumar is repaying an August salary advance. */
export const OTHER_DEDUCTIONS: Record<string, LineItem[]> = { 'stf-kiran': [{ name: 'Salary advance recovery', amount: 2_000 }] }

/** Departments whose September attendance hasn't been locked yet (the transport crew's comes from the bus log). */
export const ATTENDANCE_NOT_LOCKED = ['Transport']

/** 2026-27 holidays. They match the calendar (15 Aug, Ganesh Chaturthi 14 Sep, Gandhi Jayanti 2 Oct, Dussehra 19–24 Oct). */
export const HOLIDAYS: Holiday[] = [
  { id: 'hol-1', date: '2026-04-14', name: 'Ambedkar Jayanti', kind: 'National' },
  { id: 'hol-2', date: '2026-05-01', name: 'May Day', kind: 'State' },
  { id: 'hol-3', date: '2026-08-15', name: 'Independence Day', kind: 'National' },
  { id: 'hol-4', date: '2026-09-14', name: 'Ganesh Chaturthi', kind: 'Festival' },
  { id: 'hol-5', date: '2026-10-02', name: 'Gandhi Jayanti', kind: 'National' },
  { id: 'hol-6', date: '2026-10-19', endDate: '2026-10-24', name: 'Dussehra holidays', kind: 'School' },
  { id: 'hol-7', date: '2026-11-01', name: 'Kannada Rajyotsava', kind: 'State' },
  { id: 'hol-8', date: '2026-11-10', name: 'Deepavali (Balipadyami)', kind: 'Festival' },
  { id: 'hol-9', date: '2026-12-25', name: 'Christmas', kind: 'Festival' },
  { id: 'hol-10', date: '2027-01-15', name: 'Makara Sankranti', kind: 'Festival' },
  { id: 'hol-11', date: '2027-01-26', name: 'Republic Day', kind: 'National' },
  { id: 'hol-12', date: '2027-03-06', name: 'Maha Shivaratri', kind: 'Festival' },
]

const tdsOf = (s: Staff) => s.salary.deductions.find((d) => d.name === 'TDS')?.amount ?? 0

/** Form 16 for the last two financial years. Joseph Mathew's 2025-26 form waits on a PAN check. */
export const FORM16: Form16Record[] = ['2025-26', '2024-25'].flatMap((fy) =>
  staff.map((s): Form16Record => {
    if (!tdsOf(s)) return { fy, staffId: s.id, status: 'not_required', note: 'No tax deducted' }
    if (fy === '2025-26' && s.id === 'stf-joseph') return { fy, staffId: s.id, status: 'pending', note: 'PAN not verified on the income-tax portal' }
    return { fy, staffId: s.id, status: 'issued', issuedOn: fy === '2025-26' ? '2026-06-12' : '2025-06-14' }
  }),
)

/** July and August are processed (their payslips are in the fixture); September is still to run. Pay-out dates match the payslips. */
export const PAYROLL_RUNS: PayrollRun[] = [
  { month: '2026-07', status: 'processed', lockedOn: '2026-07-28', lockedBy: 'stf-shalini', payslipsOn: '2026-07-29', paidOn: '2026-07-31' },
  { month: '2026-08', status: 'processed', lockedOn: '2026-08-28', lockedBy: 'stf-shalini', payslipsOn: '2026-08-29', paidOn: '2026-08-31' },
  { month: '2026-09', status: 'open' },
]
