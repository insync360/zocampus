// Prompt 18's money rules (PRD FEE-6): what changes an account after it was raised, other than a payment. Pure
// functions over integer paise and ISO dates, shared by the API and the app (tested in shared/__tests__).
//
//   allocateConcession   an approved concession taken off the account's unpaid instalments, latest first (the parts
//                        are the ledger's concession entries; never more than is unpaid)
//   lateFeeCharges       the late fees the school's rule asks for today: per day or per week after a grace period,
//                        never on a holiday, never twice for one instalment and period, up to a cap per instalment
//
// Advances held as credit and refunds are read by allocateLedger (shared/fee-ledger.ts).
import { FeeRuleError, type LedgerReading } from './fee-ledger'

// ── Concessions ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ConcessionPart {
  instalmentId: string
  seq: number
  name: string
  /** What comes off this instalment (positive here; the ledger stores it negative). */
  amountPaise: number
}

/**
 * An approved concession off the unpaid instalments, the latest first (the mock's decideConcession; CLAUDE.md "Fees
 * console"): Term 3 before Term 2. "Unpaid" is what the ledger reads as still owed on each instalment (payments go to
 * the oldest dues first), so a paid term is never reduced and a part-paid term gives only what is still owed. Never
 * more than is unpaid in all (the parts may add up to less than asked); balances brought forward and late fees are not
 * instalments and are never reduced. Refuses an amount that isn't whole paise, nothing, or an account with nothing
 * unpaid.
 */
export function allocateConcession(reading: Pick<LedgerReading, 'instalments'>, amountPaise: number): ConcessionPart[] {
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    throw new FeeRuleError('A concession must be a whole amount in paise, more than nothing.')
  }
  const unpaid = reading.instalments
    .filter((i) => i.kind === 'instalment' && i.id !== null && i.remainingPaise > 0)
    .sort((a, b) => b.dueDate.localeCompare(a.dueDate) || b.seq - a.seq)
  if (!unpaid.length) throw new FeeRuleError('Nothing is unpaid on this account: there is nothing to take it off.')
  const parts: ConcessionPart[] = []
  let left = amountPaise
  for (const i of unpaid) {
    if (!left) break
    const take = Math.min(left, i.remainingPaise)
    left -= take
    parts.push({ instalmentId: i.id!, seq: i.seq, name: i.name, amountPaise: take })
  }
  return parts
}

// ── Late fees ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const LATE_FEE_KINDS = ['fixed', 'percent'] as const
export const LATE_FEE_PERIODS = ['day', 'week'] as const

/** The school's late-fee rule (a version of it), as the job applies it. */
export interface LateFeeRuleTerms {
  /** fixed: amountPaise per period; percent: percentBp of what is still unpaid on the instalment, per period. */
  kind: (typeof LATE_FEE_KINDS)[number]
  amountPaise: number | null
  /** Basis points: 100 = 1%. */
  percentBp: number | null
  per: (typeof LATE_FEE_PERIODS)[number]
  /** Days after the due date before the first late fee (0: from the day after). */
  graceDays: number
  /** The most one instalment's late fees may add up to (null: no cap). */
  capPaise: number | null
  /** The day this version took effect: no period before it is charged. */
  effectiveFrom: string
}

export interface LateFeeInstalment {
  id: string
  name: string
  dueDate: string
  /** What is still owed on the instalment today (allocateLedger). */
  remainingPaise: number
  /**
   * No period before this day is charged: the day after money that had paid the account was last taken back (a refund,
   * a cancelled receipt), so an instalment that stood paid is never charged for the days it was.
   */
  notBefore?: string | null
}

/** A late fee already in the ledger for an instalment and period (a waived one is reversed: never charged again). */
export interface ChargedLateFee {
  instalmentId: string
  /** The day it was for (per day), or its week's first day (per week). */
  period: string
  amountPaise: number
  reversed: boolean
  /** How many days the period covered: 1 per day, 7 per week (the rule version it was charged under). Default 1. */
  days?: number
}

export interface LateFeeCharge {
  instalmentId: string
  period: string
  /** The day it is charged on (the period's day, or its week's first working day). */
  effectiveOn: string
  amountPaise: number
}

const DAY_MS = 86_400_000
const dayNumber = (iso: string) =>
  Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / DAY_MS
const isoOfDay = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10)
/** The ISO date `days` after `iso` (UTC arithmetic: dates, not instants). */
export const addDays = (iso: string, days: number) => isoOfDay(dayNumber(iso) + days)

/** A late fee never looks back more than a year (a missed run is caught up; a rule is never applied for ever). */
const MAX_LOOKBACK_DAYS = 366

/**
 * The late fees the rule asks for, as of `today` (the school's IST date), oldest period first. An instalment is late
 * from the day after its due date plus the grace days, while something is still owed on it today. Per day: one fee for
 * each late day that isn't a holiday; per week: one fee for each week from the first late day, charged on that week's
 * first day that isn't a holiday. Periods before the rule took effect are never charged (per week: a week that began
 * before it is skipped whole, so the first weekly fee falls on a week's start); periods already in the ledger (waived
 * ones included) never again, so running twice on a day charges once, and a missed run catches up. Nor is any day an
 * earlier charge on the instalment already covered, so changing the rule (per day ↔ per week, other grace days) never
 * charges the same days twice: a new period must start after the last day already covered. Nor any period before
 * the instalment's `notBefore` (money taken back opened it again: it is late from then, not for the days it stood
 * paid). The fees on
 * one instalment never add up to more than the cap (the last one trimmed to fit). A fixed fee is its amount; a
 * percentage is of what is still owed on the instalment today, to the paisa.
 */
export function lateFeeCharges(
  rule: LateFeeRuleTerms,
  instalments: readonly LateFeeInstalment[],
  charged: readonly ChargedLateFee[],
  today: string,
  isHoliday: (iso: string) => boolean,
): LateFeeCharge[] {
  const out: LateFeeCharge[] = []
  const todayN = dayNumber(today)
  const fromN = Math.max(dayNumber(rule.effectiveFrom), todayN - MAX_LOOKBACK_DAYS)
  for (const inst of instalments) {
    if (inst.remainingPaise <= 0) continue
    const firstLate = dayNumber(inst.dueDate) + rule.graceDays + 1
    if (firstLate > todayN) continue
    const startN = inst.notBefore ? Math.max(fromN, dayNumber(inst.notBefore)) : fromN
    const mine = charged.filter((c) => c.instalmentId === inst.id)
    const done = new Set(mine.map((c) => c.period))
    // The last day an earlier charge (under any version of the rule, waived ones included) already covers.
    const coveredThrough = mine.reduce((max, c) => Math.max(max, dayNumber(c.period) + (c.days ?? 1) - 1), -Infinity)
    let total = mine.filter((c) => !c.reversed).reduce((s, c) => s + c.amountPaise, 0)
    const amount =
      rule.kind === 'fixed'
        ? (rule.amountPaise ?? 0)
        : Math.round((inst.remainingPaise * (rule.percentBp ?? 0)) / 10_000)
    if (amount <= 0) continue
    const charge = (period: number, on: number) => {
      const room = rule.capPaise === null ? amount : Math.min(amount, rule.capPaise - total)
      if (room <= 0) return false
      out.push({ instalmentId: inst.id, period: isoOfDay(period), effectiveOn: isoOfDay(on), amountPaise: room })
      total += room
      return true
    }
    if (rule.per === 'day') {
      for (let d = Math.max(firstLate, startN); d <= todayN; d++) {
        if (d <= coveredThrough || done.has(isoOfDay(d)) || isHoliday(isoOfDay(d))) continue
        if (!charge(d, d)) break
      }
    } else {
      for (let start = firstLate; start <= todayN; start += 7) {
        if (start < startN || start <= coveredThrough || done.has(isoOfDay(start))) continue
        let on = start
        while (on <= Math.min(start + 6, todayN) && isHoliday(isoOfDay(on))) on++
        if (on > Math.min(start + 6, todayN)) continue
        if (!charge(start, on)) break
      }
    }
  }
  return out
}
