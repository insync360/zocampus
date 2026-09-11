// Fee effect of moving a student onto, off or between bus routes (Prompt 27). Pure, so the Assign panel's preview and
// the assignTransport store action always agree.
import type { FeeAccount, FeeStatus } from '@/mock/types'
import { TODAY_ISO } from '@/mock/data/school'
import { instalmentRemaining } from '@/lib/fees'
import { remainingTerms } from '@/lib/admissions'

const round100 = (n: number) => Math.round(n / 100) * 100

/** What the rest of the year costs for a route change: the annual difference × the share of terms still to come (Term 3 = ⅓). */
export function transportDelta(oldFee: number, newFee: number): number {
  return round100((newFee - oldFee) * (remainingTerms().length / 3))
}

/**
 * The account after a route change. The difference goes on the next unpaid instalment (a new "Transport" instalment if
 * that term is already paid; a cheaper route only reduces what's still unpaid). The Transport head shows what the year
 * now costs, so heads − concessions still equals the annual fee.
 */
export function applyTransportChange(account: FeeAccount, oldFee: number, newFee: number): { account: FeeAccount; applied: number; instalment?: string } {
  const delta = transportDelta(oldFee, newFee)
  const instalments = account.instalments.map((i) => ({ ...i }))
  const next = instalments.find((i) => i.dueDate >= TODAY_ISO)
  if (!delta || !next) return { account, applied: 0 }

  let applied = 0
  let instalment = next.name
  if (delta > 0) {
    if (instalmentRemaining(next) > 0) next.amount += delta
    else {
      instalment = 'Transport (from September)'
      instalments.push({ name: instalment, dueDate: next.dueDate, amount: delta, status: 'due' })
    }
    applied = delta
  } else {
    const cut = Math.min(-delta, instalmentRemaining(next))
    next.amount -= cut
    applied = -cut
  }

  const transport = (account.heads.find((h) => h.name === 'Transport')?.amount ?? 0) + applied
  const others = account.heads.filter((h) => h.name !== 'Transport')
  const heads = transport > 0 ? [...others, { name: 'Transport', amount: transport }] : others
  return { account: { ...account, heads, instalments, annualFee: account.annualFee + applied, due: account.due + applied }, applied, instalment }
}

/** Paid, due or overdue, from what's left on each instalment. */
export function feeStatusOf(account: FeeAccount): FeeStatus {
  if (account.instalments.some((i) => instalmentRemaining(i) > 0 && i.dueDate < TODAY_ISO)) return 'overdue'
  return account.due > 0 ? 'due' : 'paid'
}
