// Defaulters, reminders, fee reports and exports (Prompt 20; PRD FEE-9, FEE-10): the contract between the app's
// Fees → Defaulters and Reports tabs, the dashboards' fee tiles, and the API (server/src/routes/fees-reports.ts), plus
// the pure rules both sides share. Amounts are integer paise.
//
// Nothing here is stored: every figure is worked out from the ledger when it is asked for (shared/fee-ledger.ts
// allocateLedger reads each account; the rules below add the readings up), so a report can never drift from the
// balance the counter shows for the same account.
//
//   GET  /v1/fees/summary                     ApiFeeSummary: the dashboards' tiles and the daily collection series
//   GET  /v1/fees/defaulters?…                ApiDefaultersPage: accounts with something past its due date
//   POST /v1/fees/reminders/estimate          ReminderBody → ApiReminderEstimate: who would be reminded, and the cost
//   POST /v1/fees/reminders                   ReminderBody → ApiReminderRun (201): reminders through the message gateway
//   GET  /v1/fees/reminders/channels          ApiReminderChannels: whether WhatsApp can carry a reminder now
//   GET  /v1/fees/reports/collections?from=&to=        ApiCollectionReport: by day, mode, class and head
//   GET  /v1/fees/reports/outstanding                  ApiOutstandingReport: dues by section, with ageing
//   GET  /v1/fees/reports/concessions?from=&to=        ApiConcessionReport
//   GET  /v1/fees/reports/cancelled-receipts?from=&to= ApiCancelledReceiptsReport
//   GET  /v1/fees/reports/cheques?from=&to=            ApiChequeReport
//   GET  /v1/fees/reports/refunds?from=&to=            ApiRefundReport
//   POST /v1/fees/exports                     ExportBody → a CSV file (or Tally XML), audited
import { startsLikeFormula } from './csv'
import type { ApiFeeStudent } from './fee-concessions'
import { ADVANCE_LABEL, type AllocatedInstalment, type DueKind, type LedgerReading } from './fee-ledger'
import type { PaymentMode } from './types/fees'

// ── Days and ageing ──────────────────────────────────────────────────────────────────────────────────────────────────

const dayNumber = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000)

/** Whole days from one ISO date to another (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from)
}

/** How long a due has been overdue, as the office buckets it. */
export const AGEING_BUCKETS = ['1-30', '31-60', '61-90', '90+'] as const
export type AgeingBucket = (typeof AGEING_BUCKETS)[number]

export const AGEING_LABEL: Record<AgeingBucket, string> = {
  '1-30': '1–30 days',
  '31-60': '31–60 days',
  '61-90': '61–90 days',
  '90+': 'Over 90 days',
}

/** The bucket for a number of days overdue (1 or more: a due is overdue from the day after its due date). */
export function ageingBucket(daysOverdue: number): AgeingBucket {
  if (!Number.isInteger(daysOverdue) || daysOverdue < 1) {
    throw new RangeError('ageingBucket: a due is overdue for a whole number of days, 1 or more')
  }
  if (daysOverdue <= 30) return '1-30'
  if (daysOverdue <= 60) return '31-60'
  if (daysOverdue <= 90) return '61-90'
  return '90+'
}

/** Overdue paise by bucket. */
export type Ageing = Record<AgeingBucket, number>

export const emptyAgeing = (): Ageing => ({ '1-30': 0, '31-60': 0, '61-90': 0, '90+': 0 })

export function addAgeing(into: Ageing, add: Ageing): Ageing {
  for (const b of AGEING_BUCKETS) into[b] += add[b]
  return into
}

/**
 * What a reminder is about, for "not twice for the same instalment on the same day": an instalment's id (its late
 * fees go with it), or the balance brought forward, or a refund owed again, or an extra charge's ledger entry id.
 */
export type DueKey = string

export const BROUGHT_FORWARD_KEY = 'brought_forward'
export const REFUND_DUE_KEY = 'refund'

export function dueKeyOf(due: Pick<AllocatedInstalment, 'id' | 'kind' | 'entryId'>): DueKey {
  if (due.kind === 'brought_forward') return BROUGHT_FORWARD_KEY
  if (due.kind === 'refund') return REFUND_DUE_KEY
  if (due.kind === 'extra_charge') {
    if (!due.entryId) throw new Error('dueKeyOf: an extra charge must name its ledger entry')
    return due.entryId
  }
  if (!due.id) throw new Error('dueKeyOf: an instalment or its late fees must name the instalment')
  return due.id
}

export interface OverdueDue {
  key: DueKey
  /** The instalment (null for a balance brought forward, a refund owed again or an extra charge). */
  instalmentId: string | null
  kind: DueKind
  name: string
  dueDate: string
  remainingPaise: number
  daysOverdue: number
}

/** An account's dues as the defaulters list and the reports read them, from its ledger reading. */
export interface AccountDues {
  /** Everything still owed, including what isn't due yet. */
  duePaise: number
  /** What is past its due date and still unpaid. */
  overduePaise: number
  /** Credit held for the family. */
  creditPaise: number
  /** The sum of the ledger: duePaise − creditPaise. */
  balancePaise: number
  /** The oldest missed due date (null when nothing is overdue). */
  since: string | null
  /** Days since `since` (0 when nothing is overdue). */
  daysOverdue: number
  ageing: Ageing
  overdue: OverdueDue[]
  /** What fell due on or before today (for the collection rate), and how much of it is paid. */
  billedSoFarPaise: number
  paidOfBilledPaise: number
}

/**
 * Reads an account's dues off its ledger reading (allocateLedger with the same `today`). Each overdue due is aged by
 * its own due date; the account's `since` is the oldest. The figures add up to the reading's: duePaise − creditPaise is
 * the ledger's balance.
 */
export function accountDues(
  reading: Pick<LedgerReading, 'instalments' | 'advancePaise' | 'balancePaise'>,
  today: string,
): AccountDues {
  const ageing = emptyAgeing()
  const overdue: OverdueDue[] = []
  let due = 0
  let overduePaise = 0
  let billed = 0
  let paidOfBilled = 0
  let since: string | null = null
  for (const d of reading.instalments) {
    due += d.remainingPaise
    if (d.dueDate <= today) {
      billed += d.amountPaise
      paidOfBilled += d.paidPaise
    }
    if (d.remainingPaise <= 0 || d.dueDate >= today) continue
    const days = daysBetween(d.dueDate, today)
    overduePaise += d.remainingPaise
    ageing[ageingBucket(days)] += d.remainingPaise
    if (since === null || d.dueDate < since) since = d.dueDate
    overdue.push({
      key: dueKeyOf(d),
      instalmentId: d.kind === 'instalment' || d.kind === 'late_fee' ? d.id : null,
      kind: d.kind,
      name: d.name,
      dueDate: d.dueDate,
      remainingPaise: d.remainingPaise,
      daysOverdue: days,
    })
  }
  if (due - reading.advancePaise !== reading.balancePaise) {
    throw new Error('accountDues: the dues don’t add up to the ledger’s balance')
  }
  return {
    duePaise: due,
    overduePaise,
    creditPaise: reading.advancePaise,
    balancePaise: reading.balancePaise,
    since,
    daysOverdue: since ? daysBetween(since, today) : 0,
    ageing,
    overdue,
    billedSoFarPaise: billed,
    paidOfBilledPaise: paidOfBilled,
  }
}

/**
 * Why an account gets no reminder. 'not_reachable': nobody could be told (no guardian has the app, and no WhatsApp or
 * SMS would go to the family now); nothing is recorded for it, so it can be reminded later the same day.
 */
export type ReminderSkip = 'nothing_due' | 'not_overdue' | 'already_today' | 'no_account' | 'not_reachable'

/**
 * Whether an account may be reminded at all, from its dues now: never when its balance is zero or in credit, and only
 * about something past its due date. (Whether it was already reminded today is the database's to say.)
 */
export function reminderDues(dues: AccountDues): { ok: true; keys: DueKey[] } | { ok: false; why: ReminderSkip } {
  if (dues.balancePaise <= 0) return { ok: false, why: 'nothing_due' }
  if (!dues.overdue.length || dues.overduePaise <= 0) return { ok: false, why: 'not_overdue' }
  return { ok: true, keys: [...new Set(dues.overdue.map((d) => d.key))] }
}

// ── Splitting money exactly ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * Splits an amount in proportion to weights, to the paisa, so the parts always add up to the amount (largest
 * remainders get the odd paise; ties go to the earlier weight). With no weight at all, everything goes to the first.
 */
export function splitByWeights(amountPaise: number, weights: readonly number[]): number[] {
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 0) {
    throw new RangeError('splitByWeights: a whole, non-negative amount in paise')
  }
  if (!weights.length) throw new RangeError('splitByWeights: at least one weight')
  if (weights.some((w) => !Number.isSafeInteger(w) || w < 0)) {
    throw new RangeError('splitByWeights: weights are whole and non-negative')
  }
  const total = weights.reduce((s, w) => s + w, 0)
  if (total === 0) return weights.map((_, i) => (i === 0 ? amountPaise : 0))
  // BigInt: an amount times a weight can pass 2^53 (both go up to ₹1 crore in paise).
  const big = BigInt(amountPaise)
  const bigTotal = BigInt(total)
  const parts = weights.map((w) => Number((big * BigInt(w)) / bigTotal))
  const remainders = weights.map((w, i) => ({ i, r: (big * BigInt(w)) % bigTotal }))
  let left = amountPaise - parts.reduce((s, p) => s + p, 0)
  remainders.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1))
  for (let k = 0; left > 0; k++, left--) parts[remainders[k % remainders.length]!.i]! += 1
  return parts
}

/** What one line of a receipt paid: a due's kind, or the advance held as credit. */
export type PartKind = DueKind | 'advance'

/** The heads money that isn't for a term's fees is reported under. */
export const LATE_FEE_HEAD = 'Late fees'
export const BROUGHT_FORWARD_HEAD = 'Brought forward'
export const ADVANCE_HEAD = 'Advance (credit)'
export const OTHER_DUES_HEAD = 'Other dues'

const withoutPart = (label: string) => label.replace(/ \(part\)$/, '')

/**
 * What a receipt line paid, from the line as the counter wrote it (shared/fee-ledger.ts paymentPartLabel: the due's
 * name, "(part)" when it didn't cover it), the instalment its ledger entry names and the extra charge it names: the
 * instalment itself when the label is its name, its late fees otherwise; an extra charge when the entry names one
 * (Hostel, Dec 2026); otherwise the advance or the balance brought forward.
 */
export function partKindOf(label: string, instalmentName: string | null, chargeName: string | null = null): PartKind {
  const name = withoutPart(label.trim())
  if (instalmentName !== null) return name === instalmentName ? 'instalment' : 'late_fee'
  if (chargeName !== null) return 'extra_charge'
  if (name === ADVANCE_LABEL) return 'advance'
  return name === 'Refunded' ? 'refund' : 'brought_forward'
}

export interface HeadWeight {
  name: string
  /** The head's annual amount on the account. */
  amountPaise: number
}

export interface ReceiptPart {
  kind: PartKind
  amountPaise: number
  /** An extra charge's name ("Hostel fee"): the head it is reported under. */
  name?: string
}

/**
 * A receipt's money by fee head. A part that paid an instalment is split over the account's heads in proportion to
 * their annual amounts (the plan bills the heads together, so a term's payment isn't for one head); late fees, a
 * balance brought forward and an advance are heads of their own, and an extra charge is reported under its own name
 * ("Hostel fee"). Always adds up to the receipt.
 */
export function headSplit(
  parts: readonly ReceiptPart[],
  heads: readonly HeadWeight[],
): { name: string; amountPaise: number }[] {
  const out = new Map<string, number>()
  const add = (name: string, paise: number) => {
    if (paise) out.set(name, (out.get(name) ?? 0) + paise)
  }
  for (const p of parts) {
    if (p.kind === 'late_fee') add(LATE_FEE_HEAD, p.amountPaise)
    else if (p.kind === 'brought_forward') add(BROUGHT_FORWARD_HEAD, p.amountPaise)
    else if (p.kind === 'advance') add(ADVANCE_HEAD, p.amountPaise)
    else if (p.kind === 'extra_charge') add(p.name?.trim() || OTHER_DUES_HEAD, p.amountPaise)
    else if (p.kind === 'refund' || !heads.length) add(OTHER_DUES_HEAD, p.amountPaise)
    else {
      const split = splitByWeights(
        p.amountPaise,
        heads.map((h) => h.amountPaise),
      )
      heads.forEach((h, i) => add(h.name, split[i]!))
    }
  }
  return [...out].map(([name, amountPaise]) => ({ name, amountPaise }))
}

// ── Collections ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A receipt as the collection reports count it. */
export interface CollectedReceipt {
  issuedOn: string
  amountPaise: number
  mode: PaymentMode
  /** A cancelled receipt counts for nothing (as at day-end). */
  cancelled: boolean
  /** Cancelled after its counter day was closed (a bounced cheque or DD): the closing's frozen total still has it. */
  cancelledAfterClose?: boolean
  /** "10-A": the student's section this year, or null when they have none. */
  sectionLabel: string | null
  className: string | null
  /** The receipt's money by head (headSplit); adds up to amountPaise. */
  heads: readonly { name: string; amountPaise: number }[]
}

export interface ApiCollectionDay {
  date: string
  count: number
  totalPaise: number
  /** By mode, in MODE_ORDER. */
  byMode: Record<PaymentMode, number>
  /** Receipts issued that day and since cancelled (in none of the figures above). */
  cancelledCount: number
  cancelledPaise: number
  /**
   * The part of cancelledPaise cancelled after the day was closed. A closed day's frozen day-end total is
   * totalPaise + cancelledAfterClosePaise (a receipt cancelled before the close was never in the closing).
   */
  cancelledAfterClosePaise: number
}

export interface ApiCollectionSlice {
  /** The mode, the class ("10"), the section ("10-A") or the head. */
  key: string
  count: number
  amountPaise: number
}

export const REPORT_MODES: readonly PaymentMode[] = ['cash', 'cheque', 'dd', 'upi', 'card', 'netbanking']

const zeroModes = (): Record<PaymentMode, number> => ({ cash: 0, cheque: 0, dd: 0, upi: 0, card: 0, netbanking: 0 })

export interface CollectionTotals {
  count: number
  totalPaise: number
  /** Days that issued a receipt, oldest first. */
  days: ApiCollectionDay[]
  byMode: ApiCollectionSlice[]
  byClass: ApiCollectionSlice[]
  bySection: ApiCollectionSlice[]
  byHead: ApiCollectionSlice[]
}

const NO_CLASS = 'No class'

/** Natural order for class and section names: "2" before "10", "10-A" before "10-B". */
export const byName = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })

/**
 * Adds receipts up by day, mode, class, section and head, a receipt (or a page of them) at a time, so a long period is
 * never held in memory. Cancelled receipts count for nothing in any total, so every view's total is the same: the money
 * the receipts that stand took. Each day also says what was cancelled of it (`cancelledCount`, `cancelledPaise`): a
 * day closed at the counter keeps its frozen total, which still includes a cheque that bounced after the close, so a
 * closed day's day-end total is the day's total here plus what was cancelled after it closed
 * (`cancelledAfterClosePaise`; a receipt cancelled before the close was never in the closing).
 */
export function collectionAccumulator(): {
  add(receipts: readonly CollectedReceipt[]): void
  totals(): CollectionTotals & { cancelledCount: number; cancelledPaise: number }
} {
  const days = new Map<string, ApiCollectionDay>()
  const modes = new Map<string, ApiCollectionSlice>()
  const classes = new Map<string, ApiCollectionSlice>()
  const sections = new Map<string, ApiCollectionSlice>()
  const heads = new Map<string, ApiCollectionSlice>()
  const bump = (map: Map<string, ApiCollectionSlice>, key: string, paise: number) => {
    const was = map.get(key) ?? { key, count: 0, amountPaise: 0 }
    was.count += 1
    was.amountPaise += paise
    map.set(key, was)
  }
  let count = 0
  let total = 0
  let cancelledCount = 0
  let cancelledPaise = 0
  return {
    add(receipts) {
      for (const r of receipts) {
        const day = days.get(r.issuedOn) ?? {
          date: r.issuedOn,
          count: 0,
          totalPaise: 0,
          byMode: zeroModes(),
          cancelledCount: 0,
          cancelledPaise: 0,
          cancelledAfterClosePaise: 0,
        }
        days.set(r.issuedOn, day)
        if (r.cancelled) {
          day.cancelledCount++
          day.cancelledPaise += r.amountPaise
          if (r.cancelledAfterClose) day.cancelledAfterClosePaise += r.amountPaise
          cancelledCount++
          cancelledPaise += r.amountPaise
          continue
        }
        if (r.heads.reduce((s, h) => s + h.amountPaise, 0) !== r.amountPaise) {
          throw new Error('collectionTotals: a receipt’s heads don’t add up to it')
        }
        count++
        total += r.amountPaise
        day.count++
        day.totalPaise += r.amountPaise
        day.byMode[r.mode] += r.amountPaise
        bump(modes, r.mode, r.amountPaise)
        bump(classes, r.className ?? NO_CLASS, r.amountPaise)
        bump(sections, r.sectionLabel ?? NO_CLASS, r.amountPaise)
        // A head's count is the receipts that paid towards it.
        for (const h of r.heads) bump(heads, h.name, h.amountPaise)
      }
    },
    totals: () => ({
      count,
      totalPaise: total,
      cancelledCount,
      cancelledPaise,
      days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
      byMode: REPORT_MODES.flatMap((m) => (modes.has(m) ? [modes.get(m)!] : [])),
      byClass: [...classes.values()].sort((a, b) => byName(a.key, b.key)),
      bySection: [...sections.values()].sort((a, b) => byName(a.key, b.key)),
      byHead: [...heads.values()].sort((a, b) => b.amountPaise - a.amountPaise || a.key.localeCompare(b.key)),
    }),
  }
}

/** collectionAccumulator over one list. */
export function collectionTotals(receipts: readonly CollectedReceipt[]): CollectionTotals {
  const acc = collectionAccumulator()
  acc.add(receipts)
  const { cancelledCount: _n, cancelledPaise: _p, ...totals } = acc.totals()
  return totals
}

// ── The API's answers ────────────────────────────────────────────────────────────────────────────────────────────────

/** Days a report or an export may span, and the most rows one export writes. */
export const REPORT_LIMITS = {
  maxDays: 400,
  /** Rows per page the server reads for an export (it never holds more than a page). */
  exportPage: 500,
  /** An export stops here and says so in its last line. */
  exportMaxRows: 50_000,
  /** Students one reminder request may name. */
  reminderStudents: 5_000,
  defaultersPage: 200,
  /** The most one page may ask for: a whole school's list in one reading of the ledgers. */
  defaultersMax: 5_000,
} as const

/** GET /v1/fees/summary. The dues figures need the fee_dues field rule (absent without it). */
export interface ApiFeeSummary {
  /** The server's IST date: money is always dated by it. */
  today: string
  yearLabel: string
  collectedTodayPaise: number
  receiptsToday: number
  collectedThisMonthPaise: number
  collectedThisYearPaise: number
  /** Past its due date and unpaid, across the school. */
  outstandingPaise?: number
  /** Students with something overdue. */
  outstandingStudents?: number
  /** Everything still owed this year, including what isn't due yet. */
  duePaise?: number
  /** Students who owe anything. */
  dueStudents?: number
  /** Of the fees that fell due so far, the fraction paid (0–1); null when nothing has fallen due. */
  collectionRate?: number | null
  /** The last 60 days ending today, every day (zeros included), oldest first. */
  daily: { date: string; amountPaise: number; count: number }[]
  /** This academic year by month ("2026-09"), months that took money only. */
  monthly: { month: string; amountPaise: number; count: number }[]
}

export interface ApiDefaulter {
  student: ApiFeeStudent
  /** The student's section this year (the list's class filter, and the export's). */
  sectionId: string | null
  /** The first guardian, as the receipt names the parent. */
  guardianName: string | null
  /** Removed without the guardian_phones field rule. */
  guardianPhone?: string | null
  duePaise: number
  overduePaise: number
  since: string
  daysOverdue: number
  bucket: AgeingBucket
  ageing: Ageing
  /** The latest reminder that reached this account's family (in the app, or by a paid message). */
  lastReminder: { sentOn: string; channel: ReminderChannel } | null
  /**
   * Whether a reminder could reach the family now: a guardian has the app, or the school has a paid channel on for the
   * first guardian's phone. False: "Not reachable" until the family installs the app or a channel is switched on.
   */
  reachable: boolean
}

export interface DefaultersQuery {
  /** A section's id. */
  sectionId?: string
  classId?: string
  /** Overdue for at least this many days. */
  minDays?: number
  /** Owing more than this in all (paise). */
  minDuePaise?: number
  bucket?: AgeingBucket
  cursor?: string
  limit?: number
}

export interface ApiDefaultersPage {
  today: string
  items: ApiDefaulter[]
  nextCursor: string | null
  /** Across everything the filters match (every page). */
  totals: { students: number; overduePaise: number; duePaise: number; ageing: Ageing }
}

/** How a family's reminder goes beyond the app: by a paid channel, or in the app (and its push) only. */
export type ReminderChannel = 'app' | 'whatsapp' | 'sms'

/**
 * The channel a sender picks for a reminder (the principal's Money: "Send in app" / "Send on WhatsApp").
 *   app       the bell item and a push only (free, never capped);
 *   whatsapp  the app as well, plus one WhatsApp per family (never SMS), billed under the cap. Refused with
 *             channel_not_configured unless WhatsApp is available (ApiReminderChannels).
 */
export const REMINDER_SEND_CHANNELS = ['app', 'whatsapp'] as const
export type ReminderSendChannel = (typeof REMINDER_SEND_CHANNELS)[number]

/**
 * Whether WhatsApp can carry a reminder now: `not_connected` while the platform has no WhatsApp provider wired,
 * `off_for_school` when one is wired but the school has WhatsApp switched off.
 */
export type WhatsAppReminderState = 'available' | 'not_connected' | 'off_for_school'

/** GET /v1/fees/reminders/channels: which reminder channels can be used now (read-only). */
export interface ApiReminderChannels {
  app: 'available'
  whatsapp: WhatsAppReminderState
}

export interface ReminderBody {
  /** The API's student ids (at most REPORT_LIMITS.reminderStudents). */
  studentIds: string[]
  /**
   * The console's Defaulters tab: also by WhatsApp or SMS where the school has them on (billed, under the monthly
   * cap). Push and in-app always go. Not together with `channel`.
   */
  paid?: boolean
  /** The channel picked (see REMINDER_SEND_CHANNELS). Not together with `paid`. */
  channel?: ReminderSendChannel
}

export type ReminderSkips = Record<ReminderSkip, number>

/** POST /v1/fees/reminders/estimate: what a send of the same body would do now. Writes nothing. */
export interface ApiReminderEstimate {
  /** Students asked for. */
  selected: number
  /** Accounts that would be reminded: owing, not yet reminded today, and reachable. */
  accounts: number
  skipped: ReminderSkips
  /** Guardians with the app who get it in the bell (and as a push to their devices). */
  inApp: number
  /** Paid messages that would go, one per family phone. */
  whatsapp: number
  sms: number
  /** Paid messages held back: the school's test mode, a channel that is off, or the monthly cap. */
  notReached: number
  /** What the paid messages would bill the school (the gateway's own plan: quote plus markup, under the cap). */
  estimatedPaise: number
  estimatedByChannel: { whatsapp: number; sms: number }
  /** One message's billed price per channel now; null when the school has the channel off. */
  perMessagePaise: { whatsapp: number | null; sms: number | null }
  /** The total overdue across the accounts that would be reminded. */
  overduePaise: number
}

/** POST /v1/fees/reminders. */
export interface ApiReminderRun {
  /** Null when the run reminded nobody (nothing was written). */
  id: string | null
  sentOn: string
  /** Accounts reminded by this run (0: nothing new to send). */
  accounts: number
  skipped: ReminderSkips
  inApp: number
  /** Families a paid message was planned for (what really went is in the message log). */
  paidFamilies: number
  /** The billed estimate when it was sent. */
  estimatedPaise: number
}

export interface ReportRange {
  from: string
  to: string
}

/** GET /v1/fees/reports/collections. */
export interface ApiCollectionReport extends ReportRange, CollectionTotals {
  /** Receipts cancelled among those issued in the range (not counted above). */
  cancelledCount: number
  cancelledPaise: number
  /** Refunds approved in the range (money handed back; not taken off the collections above). */
  refundedPaise: number
}

export interface ApiOutstandingRow {
  sectionId: string | null
  /** "10-A"; "No class" for accounts whose student has no section this year. */
  sectionLabel: string
  className: string | null
  /** Accounts in the section. */
  students: number
  /** Students who owe anything, and who have something overdue. */
  dueStudents: number
  overdueStudents: number
  duePaise: number
  overduePaise: number
  creditPaise: number
  ageing: Ageing
}

/** GET /v1/fees/reports/outstanding. Every figure is the sum of the section's accounts as their ledgers read today. */
export interface ApiOutstandingReport {
  today: string
  rows: ApiOutstandingRow[]
  totals: Omit<ApiOutstandingRow, 'sectionId' | 'sectionLabel' | 'className'>
  /** Accounts whose ledger couldn't be read (left out of every figure, and named so nobody trusts a short total). */
  unreadable: number
}

export interface ApiConcessionReportRow {
  student: ApiFeeStudent
  /** The rule's name ("Sibling discount"). */
  rule: string
  amountPaise: number
  /** The day it went on the account. */
  on: string
}

/** GET /v1/fees/reports/concessions: concessions that stand, entered in the range. */
export interface ApiConcessionReport extends ReportRange {
  rows: ApiConcessionReportRow[]
  byRule: ApiCollectionSlice[]
  totalPaise: number
  /** More rows matched than were returned (the export has them all). */
  truncated: boolean
}

export interface ApiCancelledReceipt {
  id: string
  receiptNo: string
  issuedOn: string
  cancelledOn: string
  student: ApiFeeStudent
  amountPaise: number
  mode: PaymentMode
  reason: string
  cancelledByName: string
}

/** GET /v1/fees/reports/cancelled-receipts: receipts cancelled in the range. */
export interface ApiCancelledReceiptsReport extends ReportRange {
  rows: ApiCancelledReceipt[]
  totalPaise: number
  truncated: boolean
}

/** A cheque or DD: at the counter, gone to the bank with its day's deposit, or bounced (its receipt cancelled). */
export type ApiChequeStatus = 'received' | 'in_clearing' | 'bounced'

export interface ApiCheque {
  /** The receipt's id. */
  id: string
  receiptNo: string
  kind: 'cheque' | 'dd'
  number: string
  bank: string
  student: ApiFeeStudent
  amountPaise: number
  receivedOn: string
  status: ApiChequeStatus
  /** The day its counter day was closed (it went to the bank with that deposit slip). */
  closedOn: string | null
  /** Why it bounced (the cancellation's reason). */
  note: string | null
}

/** GET /v1/fees/reports/cheques. */
export interface ApiChequeReport extends ReportRange {
  rows: ApiCheque[]
  truncated: boolean
}

export interface ApiRefundReportRow {
  id: string
  receiptNo: string
  student: ApiFeeStudent
  amountPaise: number
  mode: PaymentMode
  approvedOn: string
  reason: string
}

/** GET /v1/fees/reports/refunds: refunds approved in the range. */
export interface ApiRefundReport extends ReportRange {
  rows: ApiRefundReportRow[]
  totalPaise: number
  truncated: boolean
}

/** What POST /v1/fees/exports writes. */
export const EXPORT_KINDS = [
  'receipts',
  'collections_by_day',
  'defaulters',
  'outstanding',
  'dues_by_student',
  'concessions',
  'cancelled_receipts',
  'cheques',
  'refunds',
  'tally',
] as const
export type ExportKind = (typeof EXPORT_KINDS)[number]

/** Exports over a date range (the others read the accounts as they stand today). */
export const RANGED_EXPORTS: readonly ExportKind[] = [
  'receipts',
  'collections_by_day',
  'concessions',
  'cancelled_receipts',
  'cheques',
  'refunds',
  'tally',
]

export interface ExportBody {
  kind: ExportKind
  from?: string
  to?: string
  /** Defaulters only: the list's filters. */
  sectionId?: string
  minDays?: number
  minDuePaise?: number
}

/** "fee-receipts-2026-04-01-to-2026-10-10.csv" */
export function exportFileName(kind: ExportKind, range: ReportRange | null, today: string): string {
  const stem = kind.replace(/_/g, '-')
  if (kind === 'tally') return `tally-fee-receipts-${range!.from}-to-${range!.to}.xml`
  return range ? `fee-${stem}-${range.from}-to-${range.to}.csv` : `fee-${stem}-${today}.csv`
}

// ── CSV ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Paise as a plain decimal for a spreadsheet: 1840050 → "18400.50" (no ₹, no commas). */
export function paiseToDecimal(paise: number): string {
  if (!Number.isSafeInteger(paise)) throw new RangeError('paiseToDecimal: whole paise')
  const abs = Math.abs(paise)
  return `${paise < 0 ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/

/**
 * One CSV cell. Text that a spreadsheet would run as a formula (startsLikeFormula in csv.ts: =, +, - or @, also
 * full-width or behind spaces, or a tab or carriage return) gets a leading apostrophe, so a name typed as
 * "=HYPERLINK(...)" stays text; plain numbers are left alone.
 * Quotes, commas and line breaks are quoted.
 */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  let text = typeof value === 'number' ? String(value) : value
  if (typeof value !== 'number' && !PLAIN_NUMBER.test(text) && startsLikeFormula(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** One CSV line (CRLF, as spreadsheets expect). */
export function csvRow(cells: readonly (string | number | null | undefined)[]): string {
  return `${cells.map(csvCell).join(',')}\r\n`
}
