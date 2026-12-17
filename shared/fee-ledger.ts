// The fee money rules (Prompt 16; PRD FEE-1, FEE-2), shared by the API, the seed and the app. Pure functions over
// integer paise: no rounding to rupees anywhere except the instalment plan's ₹100 parts, which always add up exactly.
//
//   accountHeads          the heads a student pays: transport only for bus users, at their route's fee
//   percentConcession     a percentage rule's amount (the sibling rule: 10% of tuition, capped at ₹3,000)
//   siblingDiscountees    who in a family gets the sibling rule: every child but the eldest
//   instalmentLines       the annual fee split into instalments, as the ledger's charge and concession entries
//   allocateLedger        the ledger read back: each instalment's due, paid and remaining (payments go to the oldest
//                         dues first), late fees as dues of their own, refunds taking credit back, the balance (always
//                         the sum of the ledger) and any advance held as credit
//   allocatePayment       a counter payment split over what is still owed, oldest dues first (Prompt 17); more than is
//                         owed is held as credit (an advance part, Prompt 18): the payment's ledger entries and the
//                         receipt's particulars
//
// Concessions off the unpaid instalments and the late-fee rule are shared/fee-adjustments.ts (Prompt 18).
//
// The ledger (ledger_entries) is append-only: a mistake is undone by a reversal entry that cancels the entry it names.
// A balance is never stored; it is the sum of the account's entries, and allocateLedger checks its own figures against
// that sum before answering.
import { formatINR, formatINRPaise } from './format'
import type { FeeStatus } from './types/fees'

export const FEE_FREQUENCIES = ['termly', 'annual', 'monthly', 'one_time'] as const
/** How a head is billed: termly and monthly heads are spread over the instalments; annual and one-time heads go with the first. */
export type FeeFrequency = (typeof FEE_FREQUENCIES)[number]

export const FEE_HEAD_CATEGORIES = ['tuition', 'transport', 'other'] as const
/** Tuition is what the sibling rule takes its percentage of; transport is charged to bus users only. */
export type FeeHeadCategory = (typeof FEE_HEAD_CATEGORIES)[number]

export const LEDGER_ENTRY_TYPES = [
  'charge',
  'concession',
  'opening_balance',
  'imported_payment',
  'payment',
  'late_fee',
  'refund',
  'extra_charge',
  'reversal',
] as const
/**
 * charge            the fee for one instalment (positive)
 * concession        an approved concession on one instalment (negative), naming its rule
 * opening_balance   owed from before ZoCampus (positive), or an advance held (negative); one per student, imported
 * imported_payment  a payment made before ZoCampus, loaded with the school's records (negative). Not a receipt:
 *                   receipts are numbered by the counter (Prompt 17) and never invented for old payments
 * payment           a ZoCampus payment's share of one due (negative; Prompt 17): one entry per instalment (or the
 *                   brought-forward balance, or the advance held as credit) the payment went to when it was taken,
 *                   naming the payment and its receipt
 * late_fee          a late fee on one overdue instalment for one period (positive; Prompt 18), naming the school's
 *                   late-fee rule; never twice for the same instalment and period (a unique key)
 * refund            money handed back to the family (positive; Prompt 18), approved, naming the refund and through
 *                   it the receipt it gives back from
 * extra_charge      a charge added to an existing account after its year was billed (positive; Hostel, Dec 2026):
 *                   on no instalment, with its own name ("Hostel fee") and due date; a due of its own
 * reversal         cancels the entry it names, with a reason (the same amount, the other sign)
 */
export type LedgerEntryType = (typeof LEDGER_ENTRY_TYPES)[number]

/** Upper bound for any one amount: ₹1 crore (also a CHECK in migration 0017). */
export const MAX_AMOUNT_PAISE = 1_000_000_000

/** The instalment plan rounds its parts to ₹100. */
export const PLAN_ROUNDING_PAISE = 10_000

/** Paise as the office reads them: ₹4,500, or ₹4,500.50 when there are paise; "-₹2,000" for a credit. */
export function rupeesOfPaise(paise: number): string {
  return paise % 100 === 0 ? formatINR(paise / 100) : formatINRPaise(paise / 100)
}

export class FeeRuleError extends Error {
  override name = 'FeeRuleError'
}

export interface FeeHeadLine {
  name: string
  category: FeeHeadCategory
  /** Annual amount. */
  amountPaise: number
  frequency: FeeFrequency
}

export interface PlanInstalment {
  id: string
  seq: number
  name: string
  dueDate: string
}

const isPaise = (n: number) => Number.isSafeInteger(n)
const sum = (values: readonly number[]) => values.reduce((s, v) => s + v, 0)

// ── Heads ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The heads a student pays from their class's structure. Transport is for bus users only (`transportPaise` null for
 * everyone else), at their route's annual fee; a class whose structure has no transport head gets one for its bus
 * users.
 */
export function accountHeads(structure: readonly FeeHeadLine[], transportPaise: number | null): FeeHeadLine[] {
  const heads = structure
    .filter((h) => h.category !== 'transport' || transportPaise !== null)
    .map((h) =>
      h.category === 'transport' && transportPaise !== null ? { ...h, amountPaise: transportPaise } : { ...h },
    )
  if (transportPaise !== null && !heads.some((h) => h.category === 'transport')) {
    heads.push({ name: 'Transport', category: 'transport', amountPaise: transportPaise, frequency: 'termly' })
  }
  return heads
}

// ── Concession rules ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface PercentRule {
  /** Basis points: 1,000 = 10%. */
  percentBp: number
  capPaise: number | null
  appliesTo: 'tuition' | 'all'
}

/** What a percentage rule takes off: a percentage of tuition (or of every head), to the paisa, up to its cap. */
export function percentConcession(rule: PercentRule, heads: readonly FeeHeadLine[]): number {
  const base = sum(heads.filter((h) => rule.appliesTo === 'all' || h.category === 'tuition').map((h) => h.amountPaise))
  const amount = Math.round((base * rule.percentBp) / 10_000)
  return rule.capPaise === null ? amount : Math.min(amount, rule.capPaise)
}

export interface SiblingCandidate {
  id: string
  /** ISO; null when unknown (sorts as the youngest). */
  dob: string | null
  /** The class's sort order (higher is a higher class). */
  classOrder: number
  admissionNo: string
  guardianIds: readonly string[]
}

/**
 * Students who get the sibling rule: in every family with more than one child enrolled, everyone but the eldest.
 * A family is the students linked through any shared guardian. The eldest is the earliest date of birth, then the
 * higher class, then the lower admission number (twins), so the answer never depends on the order of the list.
 */
export function siblingDiscountees(students: readonly SiblingCandidate[]): Set<string> {
  const parent = new Map<string, string>()
  const find = (x: string): string => {
    let root = x
    while (parent.get(root) !== root) root = parent.get(root)!
    while (parent.get(x) !== root) {
      const next = parent.get(x)!
      parent.set(x, root)
      x = next
    }
    return root
  }
  for (const s of students) parent.set(s.id, s.id)
  const byGuardian = new Map<string, string>()
  for (const s of students) {
    for (const g of s.guardianIds) {
      const other = byGuardian.get(g)
      if (other) parent.set(find(s.id), find(other))
      else byGuardian.set(g, s.id)
    }
  }
  const families = new Map<string, SiblingCandidate[]>()
  for (const s of students) families.set(find(s.id), [...(families.get(find(s.id)) ?? []), s])
  const elderFirst = (a: SiblingCandidate, b: SiblingCandidate) =>
    (a.dob ?? '9999-12-31').localeCompare(b.dob ?? '9999-12-31') ||
    b.classOrder - a.classOrder ||
    a.admissionNo.localeCompare(b.admissionNo) ||
    a.id.localeCompare(b.id)
  const out = new Set<string>()
  for (const members of families.values()) {
    if (members.length < 2) continue
    for (const s of [...members].sort(elderFirst).slice(1)) out.add(s.id)
  }
  return out
}

// ── Instalments ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Splits an amount into `n` parts rounded to ₹100, with the rest on the last part (as the schools write their term
 * fees: ₹55,000 is ₹18,300 + ₹18,300 + ₹18,400). Falls back to rounding down when rounding to the nearest ₹100 would
 * leave the last part negative. Always adds up to the total.
 */
export function splitPlan(totalPaise: number, n: number): number[] {
  if (!isPaise(totalPaise) || totalPaise < 0 || !Number.isInteger(n) || n < 1) {
    throw new FeeRuleError('An instalment plan needs a whole, non-negative amount and at least one instalment.')
  }
  let part = Math.round(totalPaise / n / PLAN_ROUNDING_PAISE) * PLAN_ROUNDING_PAISE
  if (part * (n - 1) > totalPaise) part = Math.floor(totalPaise / n / PLAN_ROUNDING_PAISE) * PLAN_ROUNDING_PAISE
  return Array.from({ length: n }, (_, i) => (i < n - 1 ? part : totalPaise - part * (n - 1)))
}

/** Splits an amount into `n` equal parts to the paisa, the rest on the last. */
export function splitEvenly(totalPaise: number, n: number): number[] {
  if (!isPaise(totalPaise) || totalPaise < 0 || !Number.isInteger(n) || n < 1) {
    throw new FeeRuleError('Can only split a whole, non-negative amount into one or more parts.')
  }
  const part = Math.floor(totalPaise / n)
  return Array.from({ length: n }, (_, i) => (i < n - 1 ? part : totalPaise - part * (n - 1)))
}

export interface ConcessionLine {
  /** The concession rule (version) it comes from. */
  ruleId: string
  name: string
  amountPaise: number
}

export interface InstalmentLine {
  instalmentId: string
  seq: number
  /** The charge entry for this instalment (0: no entry). */
  chargePaise: number
  /** Each concession's share of this instalment (positive here; the ledger stores it negative). */
  concessions: ConcessionLine[]
  /** What the instalment asks for: the charge less its concessions. */
  netPaise: number
}

/**
 * The annual fee in instalments, as the ledger records it. The plan is worked out on the fee after concessions, so
 * every term asks for a round amount (Ananya: ₹45,000 is three terms of ₹15,000): termly and monthly heads less the
 * concessions are split with splitPlan; annual and one-time heads go with the first instalment (a concession bigger
 * than the spread heads comes off those). Each concession is spread evenly over the instalments, and each
 * instalment's charge is its share of the plan plus its concessions, so the charges add up to the heads and the
 * concessions to the concessions, to the paisa.
 */
export function instalmentLines(
  heads: readonly FeeHeadLine[],
  instalments: readonly PlanInstalment[],
  concessions: readonly ConcessionLine[],
): InstalmentLine[] {
  if (!instalments.length) throw new FeeRuleError('The structure has no instalments.')
  for (const h of heads) {
    if (!isPaise(h.amountPaise) || h.amountPaise < 0) throw new FeeRuleError(`${h.name} is not an amount in paise.`)
  }
  for (const c of concessions) {
    if (!isPaise(c.amountPaise) || c.amountPaise < 0) throw new FeeRuleError(`${c.name} is not an amount in paise.`)
  }
  const ordered = [...instalments].sort((a, b) => a.seq - b.seq)
  const n = ordered.length
  const spread = sum(
    heads.filter((h) => h.frequency === 'termly' || h.frequency === 'monthly').map((h) => h.amountPaise),
  )
  const upfront = sum(
    heads.filter((h) => h.frequency === 'annual' || h.frequency === 'one_time').map((h) => h.amountPaise),
  )
  const off = sum(concessions.map((c) => c.amountPaise))
  if (off > spread + upfront) throw new FeeRuleError('The concessions are more than the fee.')
  const fromSpread = Math.min(off, spread)
  const net = splitPlan(spread - fromSpread, n)
  net[0]! += upfront - (off - fromSpread)
  const shares = concessions.map((c) => splitEvenly(c.amountPaise, n))
  return ordered.map((inst, i) => {
    const mine = concessions.map((c, k) => ({ ...c, amountPaise: shares[k]![i]! }))
    return {
      instalmentId: inst.id,
      seq: inst.seq,
      chargePaise: net[i]! + sum(mine.map((c) => c.amountPaise)),
      concessions: mine,
      netPaise: net[i]!,
    }
  })
}

// ── The ledger read back ─────────────────────────────────────────────────────────────────────────────────────────────

export interface LedgerLine {
  id: string
  type: LedgerEntryType
  /** Positive: owed; negative: paid, conceded or credited. */
  amountPaise: number
  instalmentId: string | null
  /** The day it counts from (ISO). */
  effectiveOn: string
  reversesEntryId: string | null
  ruleId?: string | null
  /** A payment entry: the payment it is part of. */
  paymentId?: string | null
  /** A refund entry: the payment (through its receipt) the money is handed back from. */
  refundsPaymentId?: string | null
  /** An extra charge: the day it falls due (ISO). */
  dueOn?: string | null
  /** An extra charge: what it is for ("Hostel fee"), its due's name. */
  chargeName?: string | null
}

/**
 * What a due is: an instalment of the plan, a balance brought forward (an opening balance), the late fees on an
 * instalment (one due per instalment, Prompt 18), a refund larger than the credit it came from (money handed back
 * that is owed again; can't happen through the API), or an extra charge (Hostel, Dec 2026: one due per entry).
 */
export type DueKind = 'instalment' | 'brought_forward' | 'late_fee' | 'refund' | 'extra_charge'

export interface AllocatedInstalment {
  /**
   * The instalment (an instalment, or the one its late fees are for); null for a balance brought forward, a refund
   * owed again and an extra charge.
   */
  id: string | null
  /** An extra charge: its ledger entry (set on extra charges only). */
  entryId?: string
  kind: DueKind
  seq: number
  name: string
  dueDate: string
  amountPaise: number
  paidPaise: number
  remainingPaise: number
  status: FeeStatus
  /** When the payment that completed it was made (paid instalments). */
  paidOn: string | null
  /**
   * The credits that paid it, as the ledger reads (oldest dues first): the credit's entry id (a payment, an imported
   * payment, an advance brought forward) and how much of it went here. Who paid what (Prompt 18: two guardians paying
   * parts of one instalment) is read from these.
   */
  paidFrom: { entryId: string; amountPaise: number }[]
}

export interface LedgerReading {
  /** Opening balance first (if any), then the instalments in order. */
  instalments: AllocatedInstalment[]
  /** The year's fee: charges less concessions, as the instalments ask for it (opening balance not included). */
  annualFeePaise: number
  /** Late fees charged (net of waivers). */
  lateFeePaise: number
  /** Money handed back (refunds). */
  refundedPaise: number
  /** Concessions by rule (positive amounts). */
  concessions: { ruleId: string | null; amountPaise: number }[]
  /** Owed from before ZoCampus (net of reversals; negative: an advance). */
  openingBalancePaise: number
  /** Payments and credits applied to dues. */
  paidPaise: number
  /** Credit left after every due is paid. */
  advancePaise: number
  /** The sum of the ledger: positive is owed, negative is held for the family. */
  balancePaise: number
}

/** The sum of the ledger: the only balance there is. */
export function ledgerBalance(entries: readonly Pick<LedgerLine, 'amountPaise'>[]): number {
  return sum(entries.map((e) => e.amountPaise))
}

/**
 * Reads an account's ledger. Reversals cancel the entry they name. Charges and concessions belong to their instalment;
 * a positive opening balance is a due of its own ("Brought forward", due on its date), the oldest; an instalment's late
 * fees are one due of their own ("Term 3 late fee", from the first one's day); payments and advances are credits,
 * applied to the dues in due-date order (FEE-2: oldest dues first), each due recording the day of the credit that
 * completed it. A refund (money handed back) takes credit back, from the payment it names (its newest part first), then
 * the newest credit: an advance refunded is gone, and a payment refunded leaves a due open again. An extra charge (the
 * hostel fee) is a due of its own, named and dated by itself, after the instalments due the same day. Credit left
 * after every due is the advance: a later charge (a late fee) uses it up when the ledger is next read (FEE-7). Throws
 * when the ledger can't be read (a reversal of an entry that isn't there, an entry for an instalment outside the plan,
 * an extra charge without its name or due date) and when its figures don't add up to the sum of the ledger.
 */
export function allocateLedger(
  plan: readonly PlanInstalment[],
  entries: readonly LedgerLine[],
  today: string,
): LedgerReading {
  const byId = new Map(entries.map((e) => [e.id, e]))
  const cancelled = new Set<string>()
  for (const e of entries) {
    if (e.type !== 'reversal') continue
    const original = e.reversesEntryId ? byId.get(e.reversesEntryId) : undefined
    if (
      !original ||
      original.type === 'reversal' ||
      cancelled.has(original.id) ||
      original.amountPaise !== -e.amountPaise
    ) {
      throw new FeeRuleError('The ledger has a reversal that doesn’t match an entry.')
    }
    cancelled.add(original.id)
    cancelled.add(e.id)
  }
  const live = entries.filter((e) => !cancelled.has(e.id))

  const buckets = new Map(plan.map((p) => [p.id, 0]))
  const planOf = new Map(plan.map((p) => [p.id, p]))
  const concessions = new Map<string | null, number>()
  type Due = {
    id: string | null
    entryId?: string
    kind: DueKind
    seq: number
    name: string
    dueDate: string
    amount: number
  }
  // `order`: where the entry is in the ledger (the order entries went in), so two credits of one day apply in the order
  // they were made.
  type Credit = { on: string; amount: number; key: string; order: number; paymentId?: string | null }
  const position = new Map(entries.map((e, i) => [e.id, i]))
  const dues: Due[] = []
  const credits: Credit[] = []
  const lateFees = new Map<string, { amount: number; from: string }>()
  let opening = 0
  let refunded = 0
  let lastRefundOn = ''
  const refunds: { amount: number; paymentId: string | null }[] = []
  // Extra charges come after every instalment of the same day, in the order they were charged.
  let extraSeq = plan.reduce((max, p) => Math.max(max, p.seq), 0)
  for (const e of live) {
    if (e.type === 'charge' || e.type === 'concession') {
      if (!e.instalmentId || !buckets.has(e.instalmentId)) {
        throw new FeeRuleError('The ledger has an entry for an instalment outside the account’s plan.')
      }
      buckets.set(e.instalmentId, buckets.get(e.instalmentId)! + e.amountPaise)
      if (e.type === 'concession') {
        const rule = e.ruleId ?? null
        concessions.set(rule, (concessions.get(rule) ?? 0) - e.amountPaise)
      }
    } else if (e.type === 'opening_balance') {
      opening += e.amountPaise
      if (e.amountPaise > 0) {
        dues.push({
          id: null,
          kind: 'brought_forward',
          seq: 0,
          name: 'Brought forward',
          dueDate: e.effectiveOn,
          amount: e.amountPaise,
        })
      } else credits.push({ on: e.effectiveOn, amount: -e.amountPaise, key: e.id, order: position.get(e.id)! })
    } else if (e.type === 'imported_payment' || e.type === 'payment') {
      // A payment is a credit like any other: whatever instalment it was taken for, the money goes to the oldest dues
      // first, so cancelling an earlier receipt moves a later payment back onto the older due (FEE-2).
      if (e.amountPaise >= 0) throw new FeeRuleError('A payment must reduce what is owed.')
      credits.push({
        on: e.effectiveOn,
        amount: -e.amountPaise,
        key: e.id,
        order: position.get(e.id)!,
        paymentId: e.paymentId ?? null,
      })
    } else if (e.type === 'late_fee') {
      // The late fees on one instalment are one due of their own, from the first one's day.
      if (!e.instalmentId || !planOf.has(e.instalmentId)) {
        throw new FeeRuleError('The ledger has a late fee for an instalment outside the account’s plan.')
      }
      if (e.amountPaise <= 0) throw new FeeRuleError('A late fee must add to what is owed.')
      const was = lateFees.get(e.instalmentId)
      lateFees.set(e.instalmentId, {
        amount: (was?.amount ?? 0) + e.amountPaise,
        from: was && was.from < e.effectiveOn ? was.from : e.effectiveOn,
      })
    } else if (e.type === 'refund') {
      // Money handed back takes back credit (below).
      if (e.amountPaise <= 0) throw new FeeRuleError('A refund must add to what is owed.')
      refunded += e.amountPaise
      refunds.push({ amount: e.amountPaise, paymentId: e.refundsPaymentId ?? null })
      if (e.effectiveOn > lastRefundOn) lastRefundOn = e.effectiveOn
    } else if (e.type === 'extra_charge') {
      // A due of its own, named and dated by itself (never an instalment's: late fees and concessions don't reach it).
      if (e.amountPaise <= 0) throw new FeeRuleError('An extra charge must add to what is owed.')
      if (e.instalmentId || !e.dueOn || !e.chargeName?.trim()) {
        throw new FeeRuleError('The ledger has an extra charge without its name or due date.')
      }
      dues.push({
        id: null,
        entryId: e.id,
        kind: 'extra_charge',
        seq: ++extraSeq,
        name: e.chargeName.trim(),
        dueDate: e.dueOn,
        amount: e.amountPaise,
      })
    } else {
      throw new FeeRuleError(`The ledger has an entry of an unknown type: ${String(e.type)}.`)
    }
  }
  let annual = 0
  for (const p of plan) {
    const amount = buckets.get(p.id)!
    annual += amount
    // An instalment conceded below nothing (it can't happen through the API) gives the rest back as a credit.
    if (amount < 0) credits.push({ on: p.dueDate, amount: -amount, key: `~${p.id}`, order: entries.length })
    dues.push({
      id: p.id,
      kind: 'instalment',
      seq: p.seq,
      name: p.name,
      dueDate: p.dueDate,
      amount: Math.max(0, amount),
    })
  }
  let late = 0
  for (const [instalmentId, fee] of lateFees) {
    const p = planOf.get(instalmentId)!
    late += fee.amount
    dues.push({
      id: instalmentId,
      kind: 'late_fee',
      seq: p.seq,
      name: `${p.name} late fee`,
      dueDate: fee.from,
      amount: fee.amount,
    })
  }

  credits.sort((a, b) => a.on.localeCompare(b.on) || a.order - b.order || a.key.localeCompare(b.key))
  // A refund gives back money the family paid. It comes out of the payment it names (through its receipt), that
  // payment's newest part first (the advance before the dues), so another payer's payment stands; whatever is left
  // (a refund that names no payment) comes out of the credits, the newest first. More than every credit (it can't
  // happen through the API: a refund is never more than its receipt) is owed again, as a due of its own.
  let toTakeBack = 0
  for (const refund of refunds) {
    let rest = refund.amount
    for (let i = credits.length - 1; i >= 0 && rest > 0 && refund.paymentId; i--) {
      if (credits[i]!.paymentId !== refund.paymentId) continue
      const take = Math.min(credits[i]!.amount, rest)
      credits[i]!.amount -= take
      rest -= take
    }
    toTakeBack += rest
  }
  for (let i = credits.length - 1; i >= 0 && toTakeBack > 0; i--) {
    const take = Math.min(credits[i]!.amount, toTakeBack)
    credits[i]!.amount -= take
    toTakeBack -= take
  }
  if (toTakeBack > 0) {
    dues.push({ id: null, kind: 'refund', seq: 0, name: 'Refunded', dueDate: lastRefundOn, amount: toTakeBack })
  }
  const liveCredits = credits.filter((x) => x.amount > 0)

  // Oldest first: the brought-forward balances (seq 0) before an instalment due the same day, an instalment before its
  // late fees.
  const kindOrder: Record<DueKind, number> = {
    brought_forward: 0,
    instalment: 1,
    late_fee: 2,
    refund: 3,
    extra_charge: 4,
  }
  dues.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.seq - b.seq || kindOrder[a.kind] - kindOrder[b.kind])
  let c = 0
  let left = liveCredits[0]?.amount ?? 0
  let paidTotal = 0
  const instalments = dues.map((d): AllocatedInstalment => {
    let remaining = d.amount
    let paidOn: string | null = null
    const paidFrom: AllocatedInstalment['paidFrom'] = []
    while (remaining > 0 && c < liveCredits.length) {
      const take = Math.min(remaining, left)
      remaining -= take
      left -= take
      paidTotal += take
      if (take > 0) paidFrom.push({ entryId: liveCredits[c]!.key, amountPaise: take })
      if (remaining === 0) paidOn = liveCredits[c]!.on
      if (left === 0) {
        c++
        left = liveCredits[c]?.amount ?? 0
      }
    }
    const status: FeeStatus = remaining === 0 ? 'paid' : d.dueDate < today ? 'overdue' : 'due'
    return {
      id: d.id,
      ...(d.entryId ? { entryId: d.entryId } : {}),
      kind: d.kind,
      seq: d.seq,
      name: d.name,
      dueDate: d.dueDate,
      amountPaise: d.amount,
      paidPaise: d.amount - remaining,
      remainingPaise: remaining,
      status,
      paidOn: remaining === 0 && d.amount > 0 ? paidOn : null,
      paidFrom,
    }
  })
  const advance = left + sum(liveCredits.slice(c + 1).map((x) => x.amount))
  const balance = ledgerBalance(entries)
  // The figures must be the ledger's: what is still owed less what is held is exactly the sum of the entries.
  if (sum(instalments.map((i) => i.remainingPaise)) - advance !== balance) {
    throw new FeeRuleError('The fee account doesn’t add up to its ledger.')
  }
  return {
    instalments,
    annualFeePaise: annual,
    lateFeePaise: late,
    refundedPaise: refunded,
    concessions: [...concessions].map(([ruleId, amountPaise]) => ({ ruleId, amountPaise })),
    openingBalancePaise: opening,
    paidPaise: paidTotal,
    advancePaise: advance,
    balancePaise: balance,
  }
}

// ── A payment at the counter ─────────────────────────────────────────────────────────────────────────────────────────

export interface PaymentPart {
  /**
   * The instalment it pays, or whose late fees it pays (null: the brought-forward balance, an extra charge, or the
   * advance).
   */
  instalmentId: string | null
  /** What it pays: a due's kind, or 'advance' for what is held as credit. */
  kind: DueKind | 'advance'
  seq: number
  name: string
  amountPaise: number
  /** Less than the due's remainder: the receipt says "(part)". */
  part: boolean
}

/** The receipt line and ledger part for money held as credit. */
export const ADVANCE_LABEL = 'Advance (credit)'

/**
 * Splits a payment over what an account still owes, oldest dues first (the order allocateLedger keeps): each part is
 * one ledger entry and one line of the receipt. What is more than the account owes (all of it, when nothing is owed)
 * is held as credit: an 'advance' part, which the next charge (a late fee, a balance brought forward) uses up when the
 * ledger is read (Prompt 18; FEE-7). Refuses an amount that isn't whole paise, or nothing.
 */
export function allocatePayment(reading: Pick<LedgerReading, 'instalments'>, amountPaise: number): PaymentPart[] {
  if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
    throw new FeeRuleError('A payment must be a whole amount in paise, more than nothing.')
  }
  const parts: PaymentPart[] = []
  let left = amountPaise
  for (const due of reading.instalments) {
    if (!left) break
    if (due.remainingPaise <= 0) continue
    const take = Math.min(left, due.remainingPaise)
    left -= take
    parts.push({
      instalmentId: due.id,
      kind: due.kind,
      seq: due.seq,
      name: due.name,
      amountPaise: take,
      part: take < due.remainingPaise,
    })
  }
  if (left > 0) {
    parts.push({ instalmentId: null, kind: 'advance', seq: 0, name: ADVANCE_LABEL, amountPaise: left, part: false })
  }
  return parts
}

/** A part as the receipt and the ledger name it: "Term 3", "Term 3 (part)", "Advance (credit)". */
export const paymentPartLabel = (p: Pick<PaymentPart, 'name' | 'part'>) => (p.part ? `${p.name} (part)` : p.name)
