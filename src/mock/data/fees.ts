// Fees console fixtures (Prompt 24): fee setup, concessions, cheques, reminders and day-end closings.
// Fixed seed, so every reload is identical. Built on the fee accounts and payments in ./students.
import type {
  ChequeEntry,
  ClassFeeSetup,
  ConcessionRequest,
  ConcessionRule,
  DayClosing,
  FeeAccount,
  FeeReminder,
  LineItem,
  OneTimeFee,
  RouteFee,
} from '../types'
import { instalmentRemaining } from '@/lib/fees'
import { feeStructures, routes, TODAY_ISO } from './school'
import { feeAccounts, guardians, HISTORY_DAYS, payments, students } from './students'
import { addDays, createRng, weekdayOf } from './util'

const rng = createRng(2424)

/** Classes the school fixture has no structure for (1–5 and 7): [tuition, activities, exam], priced around the sample classes. */
const OTHER_CLASSES: Record<string, [number, number, number]> = {
  '1': [26_000, 4_000, 3_000],
  '2': [26_000, 4_000, 3_000],
  '3': [28_000, 4_000, 3_000],
  '4': [28_000, 4_000, 3_000],
  '5': [28_000, 4_500, 3_000],
  '7': [32_000, 4_500, 3_500],
}

/**
 * Fee heads for Classes 1–10 (the sample classes 6, 8, 9 and 10 use the school fixture). Amounts are annual;
 * "termly" heads are split across the three terms, as every account is today.
 */
export const feeSetup: ClassFeeSetup[] = Array.from({ length: 10 }, (_, i) => String(i + 1)).map((className) => {
  const [tuition, activities, exam] = OTHER_CLASSES[className] ?? [0, 0, 0]
  const heads: LineItem[] = feeStructures.find((f) => f.className === className)?.heads ?? [
    { name: 'Tuition', amount: tuition },
    { name: 'Transport', amount: 10_000 },
    { name: 'Activities', amount: activities },
    { name: 'Exam', amount: exam },
  ]
  return {
    className,
    heads: heads.map((h) => ({ name: h.name, amount: h.amount, frequency: 'termly' as const, busOnly: h.name === 'Transport' ? true : undefined })),
  }
})

/** 2025-26 amounts, for "Copy from previous year": about 7% lower, rounded to ₹500 (Transport was ₹9,500). */
export const previousYearHeads: Record<string, LineItem[]> = Object.fromEntries(
  feeSetup.map((f) => [f.className, f.heads.map((h) => ({ name: h.name, amount: Math.round(h.amount / 1.07 / 500) * 500 }))]),
)

/** The longer routes that started in September cost more. */
const LONG_ROUTE_FEE: Record<string, number> = { 'rt-5': 12_000, 'rt-6': 14_000 }

/** Annual transport fee per route: ₹10,000 on Routes 1–4 (matching the fee accounts), ₹12,000 and ₹14,000 on Routes 5 and 6. */
export const routeFees: RouteFee[] = routes.map((r) => ({ routeId: r.id, amount: LONG_ROUTE_FEE[r.id] ?? 10_000 }))

export const oneTimeFees: OneTimeFee[] = [
  { name: 'Admission fee', amount: 10_000, refundable: false, note: 'Charged once when a new student joins' },
  { name: 'Caution deposit', amount: 5_000, refundable: true, note: 'Refunded when the student leaves the school' },
]

/** Names match the concession lines on fee accounts ("Sibling discount", "Merit scholarship"). */
export const concessionRules: ConcessionRule[] = [
  { id: 'cr-sibling', name: 'Sibling discount', kind: 'percent', value: 10, appliesTo: 'Tuition', cap: 3_000, eligibility: 'Younger children of families with more than one child in the school', approver: 'Accountant', active: true },
  { id: 'cr-staff', name: 'Staff ward', kind: 'percent', value: 50, appliesTo: 'Tuition', eligibility: 'Children of school staff', approver: 'Principal', active: true },
  { id: 'cr-rte', name: 'RTE', kind: 'percent', value: 100, appliesTo: 'All heads', eligibility: 'RTE Act seats (25% quota at entry level), verified by the office', approver: 'Admin', active: true },
  { id: 'cr-merit', name: 'Merit scholarship', kind: 'fixed', value: 5_000, appliesTo: 'All heads', eligibility: 'Top performers, reviewed every year', approver: 'Principal', active: true },
  { id: 'cr-mgmt', name: 'Management discretionary', kind: 'discretionary', value: 0, appliesTo: 'All heads', eligibility: 'Case by case, for families in difficulty', approver: 'Principal', active: true },
]

/** Who signs off each rule, as a staff id (for the concession register). */
export const CONCESSION_APPROVERS: Record<ConcessionRule['approver'], string> = { Accountant: 'stf-shalini', Principal: 'stf-meera', Admin: 'stf-ramesh' }
/** Concessions already on fee accounts were approved when the year opened. */
export const AY_START = '2026-04-01'

/** What a rule takes off a student's annual fee. Discretionary amounts come from the request. */
export function concessionAmount(rule: ConcessionRule, account: Pick<FeeAccount, 'heads'>, requested = 0): number {
  if (rule.kind === 'discretionary') return requested
  if (rule.kind === 'fixed') return rule.value
  const base = rule.appliesTo === 'Tuition' ? (account.heads.find((h) => h.name === 'Tuition')?.amount ?? 0) : account.heads.reduce((s, h) => s + h.amount, 0)
  const amount = Math.round((base * rule.value) / 100)
  return rule.cap ? Math.min(amount, rule.cap) : amount
}

const accountOf = (studentId: string) => feeAccounts.find((a) => a.studentId === studentId)!
const ruleOf = (id: string) => concessionRules.find((r) => r.id === id)!

/** First student in the section with only Term 3 left to pay, no concession yet, and enough still due to absorb the concession. */
function pickStudent(sectionId: string, needed: number, busUser = false) {
  return students.find((s) => {
    if (s.sectionId !== sectionId || s.feeStatus !== 'due' || s.siblingIds.length > 0 || (busUser && !s.routeId)) return false
    const a = accountOf(s.id)
    return a.concessions.length === 0 && a.instalments.reduce((t, i) => t + instalmentRemaining(i), 0) >= needed
  })!
}

const staffWard = pickStudent('sec-6b', 15_000, true)
const merit = pickStudent('sec-9b', 5_000)
const hardship = pickStudent('sec-10a', 8_000)

/** Waiting for approval. Approving takes the amount off the student's unpaid instalments, latest first. */
export const concessionRequests: ConcessionRequest[] = [
  {
    id: 'crq-1', studentId: staffWard.id, ruleId: 'cr-staff', amount: concessionAmount(ruleOf('cr-staff'), accountOf(staffWard.id)),
    reason: 'Mother joined the school as a lab assistant on 1 Sep', requestedBy: 'stf-ramesh', requestedOn: '2026-09-07', status: 'pending',
  },
  {
    id: 'crq-2', studentId: merit.id, ruleId: 'cr-merit', amount: 5_000,
    reason: 'State-level winner, Karnataka Science Olympiad', requestedBy: 'stf-meera', requestedOn: '2026-09-08', status: 'pending',
  },
  {
    id: 'crq-3', studentId: hardship.id, ruleId: 'cr-mgmt', amount: 8_000,
    reason: 'Father lost his job in August; the family asked for relief on Term 3', requestedBy: 'stf-priya', requestedOn: '2026-09-09', status: 'pending',
  },
]

const BANKS = ['Canara Bank', 'State Bank of India', 'HDFC Bank', 'ICICI Bank', 'Karnataka Bank', 'Axis Bank', 'Bank of Baroda']
const instrumentNo = () => String(rng.int(100_000, 999_999))

/**
 * Cheques and DDs received. Today's are still at the counter ("received") until the day is closed;
 * the last three days' are in clearing; older ones cleared two days after deposit.
 */
export const chequeEntries: ChequeEntry[] = payments
  .filter((p) => p.mode === 'cheque')
  .map((p, i): ChequeEntry => {
    const today = p.date === TODAY_ISO
    const recent = p.date >= addDays(TODAY_ISO, -3)
    return {
      id: `chq-${i + 1}`,
      kind: 'cheque',
      number: instrumentNo(),
      bank: rng.pick(BANKS),
      studentId: p.studentId,
      amount: p.amount,
      receivedOn: p.date,
      paymentId: p.id,
      status: today ? 'received' : recent ? 'in_clearing' : 'cleared',
      depositedOn: today ? undefined : p.date,
      clearedOn: today || recent ? undefined : addDays(p.date, 2),
    }
  })

// One Term 2 cheque bounced, which is why that student is overdue. It was never credited, so it has no payment.
const bounced = students.find((s) => s.feeStatus === 'overdue')
if (bounced) {
  chequeEntries.push({
    id: 'chq-bounced', kind: 'cheque', number: instrumentNo(), bank: 'Karnataka Bank', studentId: bounced.id, amount: accountOf(bounced.id).instalments[1].amount,
    receivedOn: '2026-07-09', depositedOn: '2026-07-09', status: 'bounced', note: 'Returned unpaid: insufficient funds',
  })
}

/** The latest fee reminder sent to each overdue student's family (about three in four have had one). */
const REMINDER_DATES = ['2026-08-05', '2026-08-20', '2026-09-02']
export const feeReminders: FeeReminder[] = students
  .filter((s) => s.feeStatus === 'overdue')
  .flatMap((s): FeeReminder[] => {
    if (!rng.chance(0.75)) return []
    const g = guardians.find((x) => x.id === s.guardianIds[0])
    return [{ studentId: s.id, sentOn: rng.pick(REMINDER_DATES), channel: g?.hasWhatsApp === false ? 'sms' : 'whatsapp' }]
  })

/** Counter closings for the last 12 school days (Saturdays close after the half day). Totals come from the payments. */
export const dayClosings: DayClosing[] = HISTORY_DAYS.slice(-12)
  .reverse()
  .map((date) => ({
    date,
    closedAt: weekdayOf(date) === 6 ? `13:${String(rng.int(5, 40)).padStart(2, '0')}` : `17:${String(rng.int(0, 35)).padStart(2, '0')}`,
    closedBy: 'stf-shalini',
    slipNo: `DS-${date.slice(5, 7)}${date.slice(8)}`,
  }))

/** Estimated cost per fee reminder (₹): WhatsApp where the parent uses it, SMS otherwise. */
export const REMINDER_COST = { whatsapp: 0.4, sms: 0.25 }

/** Where the day's cash, cheques and DDs are deposited. */
export const SCHOOL_BANK = { name: 'Canara Bank', branch: 'Jayanagar 4th Block', accountNo: '•••• 4521' }
