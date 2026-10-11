// Usage, cost and margin per school (Prompt 31; PRD BILL-1, BILL-2). The contract of /api/platform/usage* and the pure
// rules behind it, shared by the API (server/src/platform/usage.ts) and the console (src/pages/platform/UsageCost.tsx).
//
// Money is integer paise; months are IST calendar months ('YYYY-MM'), days IST dates ('YYYY-MM-DD').
//
// Where each figure comes from:
//   messages, messaging cost, messaging billed   usage_daily, which is rebuilt from message_log (per school, IST day and
//                                                channel: delivered rows counted, provider_cost_paise and billed_paise
//                                                summed). While a month is open it can be rebuilt at any time; the
//                                                report also carries the live message_log sums, so a difference shows.
//   students, storage, active users, price       the school's facts as recorded on the latest day of the month that has
//                                                them (the daily job records them; they can't be rebuilt for a past day).
//   subscription                                 the school's monthly price, if its billing had started on that day
//                                                (never the demo school or a training sandbox). Not prorated: an
//                                                ESTIMATE, until the month is invoiced.
//   revenue from invoices (Prompt 32)            once a school has an issued invoice for the month (or an annual
//                                                invoice whose term covers it), its revenue is what the invoices
//                                                charged, before GST and after credit notes: the subscription lines'
//                                                share of the month (by days, shared/billing.ts recognisedInMonth) and
//                                                the month's messaging lines. Each row says which it shows.
//   infrastructure                               the month's entered costs (AWS bill, other running costs), shared
//                                                across the listed schools in proportion to their students
//                                                (allocateByWeight: the shares always add up to the total).
//
//   revenue = subscription + messaging billed, for a school being billed; nothing for any other (the demo school, a
//             training sandbox, a school whose billing has not started: they are never invoiced, so what message_log
//             says they were billed earns nothing)
//   cost    = messaging cost + infrastructure share (every school's cost is shown, billed or not)
//   margin  = revenue − cost;   margin % = margin ÷ revenue (none when there is no revenue)
//
// The platform totals are the sums of the school rows, by construction (buildUsageMonth).
import type { LifecycleState } from './lifecycle'

export const USAGE_CHANNELS = ['sms', 'whatsapp', 'email', 'push'] as const
export type UsageChannel = (typeof USAGE_CHANNELS)[number]

export const USAGE_CHANNEL_LABEL: Record<UsageChannel, string> = {
  sms: 'SMS',
  whatsapp: 'WhatsApp',
  email: 'Email',
  push: 'Push',
}

/** The shared running costs the owner enters each month. */
export const INFRA_COST_CATEGORIES = ['aws', 'other'] as const
export type InfraCostCategory = (typeof INFRA_COST_CATEGORIES)[number]

export const INFRA_COST_LABEL: Record<InfraCostCategory, string> = {
  aws: 'AWS bill',
  other: 'Other running costs',
}

/** The largest monthly amount one cost entry may hold: ₹1 crore, in paise (migration 0028's CHECK). */
export const INFRA_COST_MAX_PAISE = 1_000_000_000

/** The margin target (PRD goal 5: 80–85% at ₹10,000 a school): below this a row says so. In basis points. */
export const MARGIN_TARGET_BP = 8000

// ── Months and days (IST) ───────────────────────────────────────────────────────────────────────────────────────────

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/

export function isUsageMonth(value: unknown): value is string {
  return typeof value === 'string' && MONTH.test(value) && Number(value.slice(0, 4)) >= 2000
}

/** The IST date an instant falls on, YYYY-MM-DD. */
export function istDayOf(instant: Date): string {
  return new Date(instant.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10)
}

function parts(month: string): [year: number, monthIndex: number] {
  if (!isUsageMonth(month)) throw new RangeError(`not a month (YYYY-MM): ${month}`)
  return [Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1]
}

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** The first day of a month, YYYY-MM-01. */
export function monthFirstDay(month: string): string {
  const [y, m] = parts(month)
  return iso(Date.UTC(y, m, 1))
}

/** The last day of a month. */
export function monthLastDay(month: string): string {
  const [y, m] = parts(month)
  return iso(Date.UTC(y, m + 1, 0))
}

/** The month `by` months after (or before) a month. */
export function shiftMonth(month: string, by: number): string {
  const [y, m] = parts(month)
  return iso(Date.UTC(y, m + by, 1)).slice(0, 7)
}

/** The day `by` days after (or before) a day. */
export function shiftDay(day: string, by: number): string {
  return iso(Date.parse(`${day}T00:00:00.000Z`) + by * 24 * 3600 * 1000)
}

/** The instant an IST day starts at. */
export function istDayStart(day: string): Date {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) - IST_OFFSET_MS)
}

/** Whether a month is over in India at `now` (its last day has ended). */
export function monthHasEnded(month: string, now: Date): boolean {
  return now.getTime() >= istDayStart(monthFirstDay(shiftMonth(month, 1))).getTime()
}

/**
 * How long after a month ends (IST) before it can be closed: a message is logged with the instant it was dispatched,
 * a little after the provider took it, so the last minutes of the month need time to reach message_log.
 */
export const CLOSE_GRACE_MS = 6 * 60 * 60 * 1000

/** Whether a month can be closed at `now`: it has ended and the grace period has passed. */
export function monthCanClose(month: string, now: Date): boolean {
  return now.getTime() >= istDayStart(monthFirstDay(shiftMonth(month, 1))).getTime() + CLOSE_GRACE_MS
}

/** How far back a cost may be entered, in months before the current one. */
export const COST_ENTRY_MONTHS_BACK = 24

/** Every month from `from` to `to`, newest first. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = []
  for (let m = to; m >= from && out.length < 240; m = shiftMonth(m, -1)) out.push(m)
  return out
}

// ── Allocation ──────────────────────────────────────────────────────────────────────────────────────────────────────

function assertPaise(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a whole number of paise ≥ 0`)
}

/**
 * Splits `totalPaise` in proportion to `weights` (student counts), to the paisa, by the largest-remainder method: each
 * share is rounded down, then the paise left over go one each to the largest fractional parts (ties to the earlier
 * entry). The shares always add up to the total exactly. When every weight is zero the total is split equally (there
 * is nothing to weigh by); with no entries there are no shares.
 */
export function allocateByWeight(totalPaise: number, weights: readonly number[]): number[] {
  assertPaise(totalPaise, 'total')
  for (const w of weights) {
    if (!Number.isSafeInteger(w) || w < 0) throw new RangeError('weights must be whole numbers ≥ 0')
  }
  if (!weights.length) return []
  const sum = weights.reduce((a, b) => a + b, 0)
  const effective = sum === 0 ? weights.map(() => 1) : weights
  const weightSum = BigInt(effective.reduce((a, b) => a + b, 0))
  const total = BigInt(totalPaise)
  const shares = effective.map((w) => (total * BigInt(w)) / weightSum)
  const remainders = effective.map((w, index) => ({ index, rest: (total * BigInt(w)) % weightSum }))
  let left = total - shares.reduce((a, b) => a + b, 0n)
  remainders.sort((a, b) => (a.rest === b.rest ? a.index - b.index : a.rest > b.rest ? -1 : 1))
  for (const r of remainders) {
    if (left <= 0n) break
    shares[r.index]! += 1n
    left -= 1n
  }
  return shares.map(Number)
}

// ── Margin ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Margin as a share of revenue in basis points (8,250 = 82.5%), rounded to the nearest; null without revenue. */
export function marginBp(revenuePaise: number, marginPaise: number): number | null {
  if (revenuePaise <= 0) return null
  return Math.round((marginPaise * 10_000) / revenuePaise)
}

export type MarginBand = 'not_billed' | 'loss' | 'below_target' | 'on_target'

/** Where a margin stands against the target. Always shown as words, never as a colour alone. */
export function marginBand(revenuePaise: number, marginPaise: number): MarginBand {
  if (revenuePaise <= 0) return 'not_billed'
  if (marginPaise < 0) return 'loss'
  // Judged on the rounded figure that is shown, so the percentage and the words never disagree.
  return (marginBp(revenuePaise, marginPaise) ?? 0) >= MARGIN_TARGET_BP ? 'on_target' : 'below_target'
}

export const MARGIN_BAND_LABEL: Record<MarginBand, string> = {
  not_billed: 'No revenue',
  loss: 'Loss',
  below_target: 'Below target',
  on_target: 'On target',
}

/** "82.5%" for 8250 basis points; "—" for none. */
export function formatBp(bp: number | null): string {
  if (bp === null) return '—'
  const sign = bp < 0 ? '−' : ''
  const abs = Math.abs(bp)
  return `${sign}${Math.floor(abs / 100)}.${Math.floor((abs % 100) / 10)}%`
}

// ── The month's report ──────────────────────────────────────────────────────────────────────────────────────────────

export interface ChannelUsage {
  /** Messages handed to the provider (message_log.status = 'delivered'). */
  messages: number
  /** What the providers charged (SUM of provider_cost_paise). */
  costPaise: number
  /** What the school is billed: cost plus its markup, per message (SUM of billed_paise). */
  billedPaise: number
}

export type ChannelTotals = Record<UsageChannel, ChannelUsage>

export function emptyChannels(): ChannelTotals {
  return {
    sms: { messages: 0, costPaise: 0, billedPaise: 0 },
    whatsapp: { messages: 0, costPaise: 0, billedPaise: 0 },
    email: { messages: 0, costPaise: 0, billedPaise: 0 },
    push: { messages: 0, costPaise: 0, billedPaise: 0 },
  }
}

/** A school's facts as recorded on one day (usage_daily's snapshot columns). */
export interface UsageFacts {
  /** The IST day they were recorded for. */
  day: string
  /** Students with status active. */
  students: number
  /** Total recorded size of the school's uploaded files, in bytes, and how many files. */
  storageBytes: number
  storageFiles: number
  lifecycleState: LifecycleState
  monthlyPricePaise: number | null
  /** Billing had started: a real school (not the demo, not a sandbox), live or suspended, with a price. */
  billable: boolean
}

/** Why a school has, or doesn't have, subscription revenue in the month. */
export type BillingStatus = 'billed' | 'demo' | 'training' | 'not_started' | 'no_facts'

export const BILLING_STATUS_LABEL: Record<BillingStatus, string> = {
  billed: 'Billed',
  demo: 'Not billed: demo school',
  training: 'Not billed: training sandbox',
  not_started: 'Not billed: billing has not started',
  no_facts: 'Not billed: no school facts recorded this month',
}

/** What buildUsageMonth needs for one school. */
export interface UsageSchoolInput {
  schoolId: string
  name: string
  subdomain: string
  /** The school's state now (the facts carry the state on the day they were recorded). */
  lifecycleState: LifecycleState
  isDemo: boolean
  isTraining: boolean
  /** The month's messages by channel, from usage_daily. */
  channels: ChannelTotals
  /** The most people seen in the month so far on any recorded day (null: never recorded). */
  activeUsers: number | null
  /** The facts on the latest day of the month that has them, or null. */
  facts: UsageFacts | null
  /** The same month counted and summed straight from message_log, now. */
  messageLog: { messages: number; costPaise: number; billedPaise: number }
  /**
   * Prompt 32: what issued invoices charged the school for this month, before GST and net of credit notes.
   * subscriptionPaise: the subscription lines' share of the month (null: no invoice covers it). messagingPaise: the
   * messaging lines of the month's own invoices (null: the month has no invoice). Absent or null: nothing is invoiced.
   */
  invoiced?: { subscriptionPaise: number | null; messagingPaise: number | null; invoiceNos: string[] } | null
}

/** Where a row's revenue comes from: issued invoices, the estimate (price + billed messaging), or both in part. */
export type RevenueSource = 'invoiced' | 'part_invoiced' | 'estimate' | 'none'

export const REVENUE_SOURCE_LABEL: Record<RevenueSource, string> = {
  invoiced: 'From invoices',
  part_invoiced: 'Part invoiced, part estimate',
  estimate: 'Estimate: not invoiced yet',
  none: 'No revenue',
}

export interface UsageSchoolRow extends UsageSchoolInput {
  billing: BillingStatus
  messages: number
  messagingCostPaise: number
  messagingBilledPaise: number
  subscriptionPaise: number
  /** The billed messaging that counts as revenue: messagingBilledPaise for a billed school, else 0. */
  messagingRevenuePaise: number
  /** subscription + messaging revenue. */
  revenuePaise: number
  /** Whether the revenue is what invoices charged or still the estimate. */
  revenueSource: RevenueSource
  /** The estimate (the full monthly price plus billed messaging, for a school being billed), whatever is shown. */
  estimatedRevenuePaise: number
  /** The invoices the revenue comes from. */
  invoiceNos: string[]
  /** This school's share of the month's infrastructure cost. */
  infraSharePaise: number
  /** messaging cost + infrastructure share. */
  costPaise: number
  /** revenue − cost. */
  marginPaise: number
  marginBp: number | null
  band: MarginBand
  /** usage_daily's message count, cost and billed amount equal message_log's for the month. */
  reconciled: boolean
}

export interface UsageTotals {
  schools: number
  students: number
  messages: number
  channels: ChannelTotals
  messagingCostPaise: number
  messagingBilledPaise: number
  subscriptionPaise: number
  messagingRevenuePaise: number
  revenuePaise: number
  infraSharePaise: number
  costPaise: number
  marginPaise: number
  marginBp: number | null
  band: MarginBand
  storageBytes: number
}

/** How the infrastructure cost was shared: by students, equally (no school has students), or not at all (no schools). */
export type AllocationBasis = 'students' | 'equal' | 'none'

export interface UsageMonthFigures {
  schools: UsageSchoolRow[]
  totals: UsageTotals
  infraTotalPaise: number
  /** Only when there is no school to carry it: infraTotalPaise − the shares. */
  infraUnallocatedPaise: number
  allocationBasis: AllocationBasis
  /** Every school's figures equal message_log's. */
  reconciled: boolean
}

function billingOf(s: UsageSchoolInput): BillingStatus {
  if (s.isDemo) return 'demo'
  if (s.isTraining) return 'training'
  if (!s.facts) return 'no_facts'
  return s.facts.billable && s.facts.monthlyPricePaise !== null ? 'billed' : 'not_started'
}

/**
 * The month's rows and totals. The infrastructure cost is shared by each school's students (its facts; a school with
 * none recorded weighs 0); every figure in `totals` is the sum of the rows, so the platform always equals its schools.
 */
export function buildUsageMonth(inputs: readonly UsageSchoolInput[], infraTotalPaise: number): UsageMonthFigures {
  assertPaise(infraTotalPaise, 'infrastructure cost')
  const weights = inputs.map((s) => s.facts?.students ?? 0)
  const shares = allocateByWeight(infraTotalPaise, weights)
  const allocationBasis: AllocationBasis = !inputs.length ? 'none' : weights.some((w) => w > 0) ? 'students' : 'equal'
  const schools = inputs.map((s, i): UsageSchoolRow => {
    const billing = billingOf(s)
    const messagingCostPaise = USAGE_CHANNELS.reduce((sum, c) => sum + s.channels[c].costPaise, 0)
    const messagingBilledPaise = USAGE_CHANNELS.reduce((sum, c) => sum + s.channels[c].billedPaise, 0)
    // The estimate: the full monthly price and the billed messaging, for a school being billed.
    const estimatedSubscription = billing === 'billed' ? (s.facts?.monthlyPricePaise ?? 0) : 0
    const estimatedMessaging = billing === 'billed' ? messagingBilledPaise : 0
    // What invoices charged takes its place, part by part, once they exist.
    const invoiced = s.invoiced ?? null
    const invoicedSubscription = invoiced?.subscriptionPaise ?? null
    const invoicedMessaging = invoiced?.messagingPaise ?? null
    const subscriptionPaise = invoicedSubscription ?? estimatedSubscription
    const messagingRevenuePaise = invoicedMessaging ?? estimatedMessaging
    const revenuePaise = subscriptionPaise + messagingRevenuePaise
    // A part left to the estimate only matters when the estimate has something in it.
    const estimateLeft =
      (invoicedSubscription === null && estimatedSubscription > 0) ||
      (invoicedMessaging === null && estimatedMessaging > 0)
    const revenueSource: RevenueSource =
      invoicedSubscription !== null || invoicedMessaging !== null
        ? estimateLeft
          ? 'part_invoiced'
          : 'invoiced'
        : billing === 'billed'
          ? 'estimate'
          : 'none'
    const messages = USAGE_CHANNELS.reduce((sum, c) => sum + s.channels[c].messages, 0)
    const infraSharePaise = shares[i] ?? 0
    const costPaise = messagingCostPaise + infraSharePaise
    const marginPaise = revenuePaise - costPaise
    return {
      ...s,
      billing,
      messages,
      messagingCostPaise,
      messagingBilledPaise,
      subscriptionPaise,
      messagingRevenuePaise,
      revenuePaise,
      revenueSource,
      estimatedRevenuePaise: estimatedSubscription + estimatedMessaging,
      invoiceNos: invoiced?.invoiceNos ?? [],
      infraSharePaise,
      costPaise,
      marginPaise,
      marginBp: marginBp(revenuePaise, marginPaise),
      band: marginBand(revenuePaise, marginPaise),
      reconciled:
        messages === s.messageLog.messages &&
        messagingCostPaise === s.messageLog.costPaise &&
        messagingBilledPaise === s.messageLog.billedPaise,
    }
  })
  const sum = (pick: (row: UsageSchoolRow) => number) => schools.reduce((total, row) => total + pick(row), 0)
  const channels = emptyChannels()
  for (const c of USAGE_CHANNELS) {
    channels[c] = {
      messages: sum((r) => r.channels[c].messages),
      costPaise: sum((r) => r.channels[c].costPaise),
      billedPaise: sum((r) => r.channels[c].billedPaise),
    }
  }
  const revenuePaise = sum((r) => r.revenuePaise)
  const marginPaise = sum((r) => r.marginPaise)
  const infraSharePaise = sum((r) => r.infraSharePaise)
  return {
    schools,
    totals: {
      schools: schools.length,
      students: sum((r) => r.facts?.students ?? 0),
      messages: sum((r) => r.messages),
      channels,
      messagingCostPaise: sum((r) => r.messagingCostPaise),
      messagingBilledPaise: sum((r) => r.messagingBilledPaise),
      subscriptionPaise: sum((r) => r.subscriptionPaise),
      messagingRevenuePaise: sum((r) => r.messagingRevenuePaise),
      revenuePaise,
      infraSharePaise,
      costPaise: sum((r) => r.costPaise),
      marginPaise,
      marginBp: marginBp(revenuePaise, marginPaise),
      band: marginBand(revenuePaise, marginPaise),
      storageBytes: sum((r) => r.facts?.storageBytes ?? 0),
    },
    infraTotalPaise,
    infraUnallocatedPaise: infraTotalPaise - infraSharePaise,
    allocationBasis,
    reconciled: schools.every((r) => r.reconciled),
  }
}

// ── The API contract ────────────────────────────────────────────────────────────────────────────────────────────────

/** One shared cost of the month, as the report uses it. */
export interface InfraCostLine {
  category: InfraCostCategory
  /** The amount used for this month (0 when nothing has ever been entered). */
  amountPaise: number
  /**
   * entered: recorded for this month. carried: nothing recorded for this month yet, so the latest earlier month's
   * amount is used (an estimate until the real bill is entered). none: never entered.
   */
  source: 'entered' | 'carried' | 'none'
  /** The month the amount was entered for (this month, or the earlier one it is carried from). */
  enteredFor: string | null
  note: string | null
  updatedAt: string | null
  updatedBy: string | null
}

/** GET /api/platform/usage?month=YYYY-MM */
export interface UsageReport extends UsageMonthFigures {
  month: string
  /** A closed month's figures never change again. */
  status: 'open' | 'closed'
  closedAt: string | null
  closedBy: string | null
  /** The months that can be picked, newest first. */
  months: string[]
  /** The latest day of the month with recorded usage, and when usage was last recorded. */
  recordedThrough: string | null
  recordedAt: string | null
  costs: InfraCostLine[]
  /** Whether the month is over (IST); what stops it being closed; and what closing it would fix for good, in words. */
  monthEnded: boolean
  closeBlockers: string[]
  /**
   * What closing would fix for good that the owner may not intend. To close, the owner sends back exactly the
   * warnings they were shown (POST /usage/close { acceptedWarnings }); if they have changed meanwhile the close is
   * refused with the new list.
   */
  closeWarnings: string[]
  /**
   * A closed month only: message_log rows of schools that are not in the closed figures (logged after the close, for
   * a school the month was closed without). They are in no closed month's figures.
   */
  loggedAfterClose: { schools: number; messages: number; costPaise: number; billedPaise: number }
  marginTargetBp: number
}

/** One day of one school (GET /api/platform/usage/schools/:id?month=). */
export interface UsageDay {
  day: string
  channels: ChannelTotals
  messagingCostPaise: number
  messagingBilledPaise: number
  /** The facts recorded that day, if any; and the people seen that day and in the month up to it. */
  facts: UsageFacts | null
  activeUsersDay: number | null
  activeUsersMonth: number | null
}

export interface UsageSchoolDetail {
  month: string
  status: 'open' | 'closed'
  school: { id: string; name: string; subdomain: string }
  days: UsageDay[]
  totals: { channels: ChannelTotals; messagingCostPaise: number; messagingBilledPaise: number }
  /** The same month counted and summed straight from message_log, now. */
  messageLog: { messages: number; costPaise: number; billedPaise: number }
  reconciled: boolean
}

/** PUT /api/platform/usage/costs */
export interface InfraCostRequest {
  month: string
  category: InfraCostCategory
  amountPaise: number
  note?: string
}

/** POST /api/platform/usage/refresh and POST /api/platform/usage/close ({ month, confirm: month } for close). */
export interface UsageMonthRequest {
  month: string
  confirm?: string
  /** Close only: the report.closeWarnings the owner was shown and accepts. */
  acceptedWarnings?: string[]
}

// ── What the console types and shows ────────────────────────────────────────────────────────────────────────────────

/** "11,000", "₹11,000.50" → paise; null when it isn't an amount in rupees (at most two decimals) within the limit. */
export function parseRupeesInput(raw: string): number | null {
  const cleaned = raw.trim().replace(/^₹\s*/, '').replace(/[,\s]/g, '')
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(cleaned)) return null
  const [rupees, fraction = ''] = cleaned.split('.')
  const paise = Number(rupees) * 100 + Number(fraction.padEnd(2, '0'))
  return paise <= INFRA_COST_MAX_PAISE ? paise : null
}

/** Paise as rupees with the paise shown, Indian grouping: 1000142 → "₹10,001.42"; −20000 → "−₹200.00". */
export function formatPaise(paise: number): string {
  const abs = Math.abs(paise)
  const rupees = Math.floor(abs / 100).toLocaleString('en-IN')
  return `${paise < 0 ? '−' : ''}₹${rupees}.${String(abs % 100).padStart(2, '0')}`
}

/** 204800 → "200 KB"; 0 → "0 KB"; sizes in binary units, one decimal from MB up. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024).toLocaleString('en-IN')} KB`
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}
