// Fees and fee account for a mid-year admission (Prompt 25). Used by the Admit dialog and the admitEnquiry store action.
import type { ConcessionRule, FeeAccount, FeeHeadSetting, FeeInstalment, LineItem } from '@/mock/types'
import { feeStructures, TODAY_ISO } from '@/mock/data/school'
import { concessionAmount, oneTimeFees } from '@/mock/data/fees'

export const HOUSES = ['Ganga', 'Yamuna', 'Kaveri', 'Godavari']

const round100 = (n: number) => Math.round(n / 100) * 100
const total = (items: { amount: number }[]) => items.reduce((s, i) => s + i.amount, 0)

/** Terms a student joining today still pays for (on 10 Sep: Term 3). Every class shares the term dates. */
export function remainingTerms() {
  return feeStructures[0].instalments.filter((i) => i.dueDate >= TODAY_ISO)
}

export interface AdmissionFees {
  /** Admission fee and caution deposit */
  oneTime: LineItem[]
  /** The remaining terms' share of the class's annual heads */
  recurring: LineItem[]
  concessions: LineItem[]
  gross: number
  net: number
  termNames: string[]
}

/**
 * Fees for a mid-year admission: the one-time heads now, plus the remaining terms' share of the class's annual heads
 * (Transport only with a bus route). Concessions are worked out on those amounts and never exceed them.
 */
export function admissionFees(heads: FeeHeadSetting[], opts: { routeFee?: number; rules: ConcessionRule[] }): AdmissionFees {
  const terms = remainingTerms()
  const share = terms.length / 3
  const recurring = heads
    .filter((h) => h.frequency !== 'one_time' && (!h.busOnly || opts.routeFee != null))
    .map((h) => ({ name: h.name, amount: round100((h.busOnly ? (opts.routeFee ?? h.amount) : h.amount) * share) }))
  const oneTime = oneTimeFees.map((f) => ({ name: f.name, amount: f.amount }))
  const gross = total(oneTime) + total(recurring)
  let room = gross
  const concessions = opts.rules
    .map((rule) => {
      const amount = Math.min(room, concessionAmount(rule, { heads: [...oneTime, ...recurring] }))
      room -= amount
      return { name: rule.name, amount }
    })
    .filter((c) => c.amount > 0)
  return { oneTime, recurring, concessions, gross, net: gross - total(concessions), termNames: terms.map((t) => t.name) }
}

/**
 * The new student's fee account: "Admission" (one-time heads, due today) and the remaining terms.
 * Concessions come off the last instalment first; instalments that drop to zero are left out.
 */
export function buildAdmissionAccount(studentId: string, fees: AdmissionFees): FeeAccount {
  const terms = remainingTerms()
  const recurringTotal = total(fees.recurring)
  const part = terms.length ? round100(recurringTotal / terms.length) : 0
  const planned: FeeInstalment[] = [
    { name: 'Admission', dueDate: TODAY_ISO, amount: total(fees.oneTime), status: 'due' },
    ...terms.map((t, i): FeeInstalment => ({
      name: t.name,
      dueDate: t.dueDate,
      amount: i < terms.length - 1 ? part : recurringTotal - part * (terms.length - 1),
      status: 'due',
    })),
  ]
  let left = total(fees.concessions)
  const instalments = [...planned]
    .reverse()
    .map((inst) => {
      const cut = Math.min(inst.amount, left)
      left -= cut
      return { ...inst, amount: inst.amount - cut }
    })
    .reverse()
    .filter((i) => i.amount > 0)
  const annualFee = total(instalments)
  return { studentId, heads: [...fees.oneTime, ...fees.recurring], annualFee, paid: 0, due: annualFee, concessions: fees.concessions, instalments }
}
