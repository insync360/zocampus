// Billing and GST invoices (Prompt 32; PRD BILL-3, BILL-4): the platform's invoices to schools. The pure rules and the
// contract of /api/platform/billing*, shared by the API (server/src/platform/billing*.ts) and the console
// (src/pages/platform/billing/).
//
// Money is integer paise. Days are IST dates ('YYYY-MM-DD'), months IST calendar months ('YYYY-MM').
//
// THE RULES, in one place (each is tested in shared/__tests__/billing.test.ts):
//
//   What is invoiced   One invoice per school per month, from the CLOSED usage month (shared/usage.ts): the
//                      subscription for the month, plus one line per paid messaging channel with what message_log
//                      billed the school that month from the day its billing started (provider cost plus the school's
//                      markup, usage_daily's frozen copy). No day's subscription is ever invoiced twice. The demo school, training sandboxes and schools whose billing has not started are never
//                      invoiced.
//   Monthly plan       The monthly price for each day the school was on the service in the month, from its billing
//                      start date to the day it was offboarded (both included): price × billed days ÷ days in the
//                      month, rounded half up to the paisa. A full month is exactly the price. Suspended days are
//                      billed (a school is suspended for not paying, not released from its contract).
//   Annual prepay      12 × the monthly price, less the school's discount, rounded half up to the paisa, invoiced with
//                      the first month of each 12-month term (the term starts on the first day not yet covered by an
//                      earlier invoice). The following months of the term carry messaging only.
//   GST                18% (Prompt 0, PRD pricing) on every line. The place of supply is the school's state. When it is
//                      the supplier's state: CGST 9% + SGST 9%; otherwise IGST 18%. Tax is computed PER LINE, each
//                      component as taxable value × its rate, rounded half up to the paisa (CGST and SGST are each
//                      rounded on their own, so together they can differ from 18% of the line by one paisa). The
//                      invoice totals are the sums of the lines, never recomputed from the total, and never rounded to
//                      the rupee.
//   Numbers            INV/26-27/00001 and CRN/26-27/00001: one gapless series each per financial year (April–March)
//                      of the document's own date, at most 16 characters (Rule 46 of the CGST Rules).
//   Credit notes       The only way to correct an issued invoice. A credit note credits part or all of the taxable
//                      value of named invoice lines; its tax is the credited value × the line's rate with the same
//                      rounding, except that crediting everything left on a line credits exactly the tax left on it, so
//                      a full credit reverses the invoice to the paisa.
//   Balance            total − credit notes − payments (a reversed payment doesn't count). Never stored.
import { formatMonthYear } from './format'
import { gstinProblem, normalizeGstin } from './onboarding'
import { INDIAN_STATES } from './onboarding-catalog'
import type { SchoolPlan } from './platform'
import { monthFirstDay, monthLastDay, USAGE_CHANNEL_LABEL, type UsageChannel } from './usage'

// ── GST ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** GST on every line: 18%, in basis points (Prompt 0 and Prompt 32; migration 0030 CHECKs the same). */
export const GST_RATE_BP = 1800
/** Each of CGST and SGST within the state: half the rate. */
export const GST_HALF_RATE_BP = GST_RATE_BP / 2

/** intra_state: the place of supply is the supplier's state (CGST + SGST). inter_state: it isn't (IGST). */
export type TaxRegime = 'intra_state' | 'inter_state'

export const TAX_REGIME_LABEL: Record<TaxRegime, string> = {
  intra_state: 'Within the state: CGST 9% + SGST 9%',
  inter_state: 'Between states: IGST 18%',
}

export interface TaxAmounts {
  cgstPaise: number
  sgstPaise: number
  igstPaise: number
}

function assertPaise(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a whole number of paise ≥ 0`)
}

/** numerator ÷ denominator rounded half up, in whole numbers (BigInt, so a large amount can't lose a paisa). */
export function divideHalfUp(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n || numerator < 0n)
    throw new RangeError('divideHalfUp takes a numerator ≥ 0 and a denominator > 0')
  return Number((numerator * 2n + denominator) / (denominator * 2n))
}

/** amount × basis points, rounded half up to the paisa: ratePaise(1000000, 900) = 90000. */
export function ratePaise(amountPaise: number, rateBp: number): number {
  assertPaise(amountPaise, 'amount')
  return divideHalfUp(BigInt(amountPaise) * BigInt(rateBp), 10_000n)
}

/** The GST state code of a state's name ("Karnataka" → "29"), or null. */
export function gstStateCode(stateName: string | null | undefined): string | null {
  return INDIAN_STATES.find((s) => s.name === stateName)?.gstCode ?? null
}

/** CGST + SGST when the place of supply is the supplier's state, IGST otherwise. */
export function taxRegimeOf(supplierStateCode: string, placeOfSupplyCode: string): TaxRegime {
  return supplierStateCode === placeOfSupplyCode ? 'intra_state' : 'inter_state'
}

/** One line's tax: each component is the taxable value × its own rate, rounded half up to the paisa. */
export function lineTax(taxablePaise: number, regime: TaxRegime): TaxAmounts {
  if (regime === 'intra_state') {
    const half = ratePaise(taxablePaise, GST_HALF_RATE_BP)
    return { cgstPaise: half, sgstPaise: half, igstPaise: 0 }
  }
  return { cgstPaise: 0, sgstPaise: 0, igstPaise: ratePaise(taxablePaise, GST_RATE_BP) }
}

export interface MoneyTotals extends TaxAmounts {
  taxablePaise: number
  totalPaise: number
}

/** The totals of a document: exactly the sums of its lines. */
export function sumLines(lines: readonly MoneyTotals[]): MoneyTotals {
  const sum = (pick: (l: MoneyTotals) => number) => lines.reduce((n, l) => n + pick(l), 0)
  return {
    taxablePaise: sum((l) => l.taxablePaise),
    cgstPaise: sum((l) => l.cgstPaise),
    sgstPaise: sum((l) => l.sgstPaise),
    igstPaise: sum((l) => l.igstPaise),
    totalPaise: sum((l) => l.totalPaise),
  }
}

// ── Days, months, financial years ───────────────────────────────────────────────────────────────────────────────────

const DAY_MS = 24 * 3600 * 1000
const ISO_DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/

export function isBillingDay(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    ISO_DAY.test(value) &&
    new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value
  )
}

const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00.000Z`) / DAY_MS)
const dayOfNumber = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10)

/** The day `by` days after (or before) a day. */
export function addDays(day: string, by: number): string {
  return dayOfNumber(dayNumber(day) + by)
}

/** How many days from `from` to `to`, both included (0 when `to` is before `from`). */
export function daysInclusive(from: string, to: string): number {
  return Math.max(0, dayNumber(to) - dayNumber(from) + 1)
}

/** The last day of the 12 months that start on `day`: 2026-09-01 → 2027-08-31; 2028-02-29 → 2029-02-28. */
export function annualTermEnd(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  // The same day next year (29 February rolls to 1 March), less a day.
  return dayOfNumber(Math.round(Date.UTC(y + 1, m - 1, d) / DAY_MS) - 1)
}

/** The April–March financial year a day falls in: 2026-04-01 → "2026-27", 2027-03-31 → "2026-27". */
export function financialYearOf(day: string): string {
  if (!isBillingDay(day)) throw new RangeError(`not a day (YYYY-MM-DD): ${day}`)
  const year = Number(day.slice(0, 4))
  const start = Number(day.slice(5, 7)) >= 4 ? year : year - 1
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2026-09-01" → "1 Sep 2026" (documents print dates in English in every language). */
export function formatBillingDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  return `${d} ${MONTHS[m - 1]} ${y}`
}

// ── Numbers ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const BILLING_SERIES = ['invoice', 'credit_note'] as const
export type BillingSeries = (typeof BILLING_SERIES)[number]

const SERIES_PREFIX: Record<BillingSeries, string> = { invoice: 'INV', credit_note: 'CRN' }

/**
 * The printed number of a document: INV/26-27/00001. The financial year is in it, so a number never repeats across
 * years; at most 16 characters, letters, digits, '/' and '-' only (Rule 46(b) of the CGST Rules), which holds up to
 * 9,99,999 documents a year.
 */
export function billingDocumentNo(series: BillingSeries, financialYear: string, seq: number): string {
  if (!/^\d{4}-\d{2}$/.test(financialYear)) throw new RangeError(`not a financial year: ${financialYear}`)
  if (!Number.isSafeInteger(seq) || seq < 1 || seq > 999_999) throw new RangeError('a document number is 1 to 9,99,999')
  return `${SERIES_PREFIX[series]}/${financialYear.slice(2)}/${String(seq).padStart(5, '0')}`
}

// ── Amount in words ─────────────────────────────────────────────────────────────────────────────────────────────────

const ONES = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
]
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

function below100(n: number): string {
  if (n < 20) return ONES[n]!
  return TENS[Math.floor(n / 10)]! + (n % 10 ? `-${ONES[n % 10]}` : '')
}

function below1000(n: number): string {
  const hundreds = Math.floor(n / 100)
  const rest = n % 100
  return [hundreds ? `${ONES[hundreds]} hundred` : '', rest ? below100(rest) : ''].filter(Boolean).join(' ')
}

/** Indian system: crore, lakh, thousand, hundred. */
function wholeWords(n: number): string {
  if (n === 0) return 'zero'
  const crore = Math.floor(n / 1_00_00_000)
  const lakh = Math.floor((n % 1_00_00_000) / 1_00_000)
  const thousand = Math.floor((n % 1_00_000) / 1_000)
  const rest = n % 1_000
  return [
    crore ? `${wholeWords(crore)} crore` : '',
    lakh ? `${below100(lakh)} lakh` : '',
    thousand ? `${below100(thousand)} thousand` : '',
    rest ? below1000(rest) : '',
  ]
    .filter(Boolean)
    .join(' ')
}

/**
 * An amount in whole paise, in words: 1180050 → "Rupees eleven thousand eight hundred and paise fifty only" (the
 * paise are named before their number, so the words can't be read as ₹11,850). Worked from the integer, never through
 * a decimal number, so no paisa is lost to floating point.
 */
export function amountInWordsPaise(paise: number): string {
  assertPaise(paise, 'amount')
  const rupees = Math.floor(paise / 100)
  const rest = paise % 100
  return `Rupees ${wholeWords(rupees)}${rest ? ` and paise ${below100(rest)}` : ''} only`
}

// ── What a month's invoice charges ──────────────────────────────────────────────────────────────────────────────────

/** A school, as far as billing a month needs it. */
export interface BillingSchoolFacts {
  isDemo: boolean
  isTraining: boolean
  plan: SchoolPlan | null
  /** The monthly price to bill at: the closed month's recorded price, else the school's price now. */
  monthlyPricePaise: number | null
  annualDiscountPct: number
  /** Set by the handover sign-off (IST day); null until the school has gone live. */
  billingStartsOn: string | null
  /** The IST day the school was offboarded; null while it hasn't been. */
  offboardedOn: string | null
}

export type NotBillableReason =
  'demo' | 'training' | 'no_plan' | 'not_started' | 'offboarded' | 'nothing_to_bill' | 'subscription_conflict'

export const NOT_BILLABLE_LABEL: Record<NotBillableReason, string> = {
  demo: 'Not invoiced: the demo school',
  training: 'Not invoiced: a training sandbox',
  no_plan: 'Not invoiced: no plan or price is set',
  not_started: 'Not invoiced: billing had not started in this month',
  offboarded: 'Not invoiced: offboarded before this month',
  nothing_to_bill: 'Nothing to invoice: the subscription is prepaid and no paid messages were sent',
  subscription_conflict:
    'Can’t be invoiced: an annual term from this month would overlap days a later invoice already covers. Credit that invoice in full, or change the school’s plan',
}

/** The days of a month a school is billed for, or why it is not billed at all. */
export function billableWindow(
  month: string,
  school: BillingSchoolFacts,
): { from: string; to: string } | { reason: NotBillableReason } {
  if (school.isDemo) return { reason: 'demo' }
  if (school.isTraining) return { reason: 'training' }
  const first = monthFirstDay(month)
  const last = monthLastDay(month)
  if (!school.billingStartsOn || school.billingStartsOn > last) return { reason: 'not_started' }
  if (school.offboardedOn && school.offboardedOn < first) return { reason: 'offboarded' }
  if (!school.plan || school.monthlyPricePaise === null) return { reason: 'no_plan' }
  const from = school.billingStartsOn > first ? school.billingStartsOn : first
  const to = school.offboardedOn && school.offboardedOn < last ? school.offboardedOn : last
  // Offboarded before its billing began: nothing was ever owed.
  if (to < from) return { reason: 'offboarded' }
  return { from, to }
}

/** price × billed days ÷ days in the month, rounded half up to the paisa; a full month is exactly the price. */
export function prorateMonthly(monthlyPricePaise: number, billedDays: number, daysInMonth: number): number {
  assertPaise(monthlyPricePaise, 'price')
  if (!Number.isInteger(billedDays) || !Number.isInteger(daysInMonth) || daysInMonth < 28 || daysInMonth > 31) {
    throw new RangeError('prorateMonthly takes whole days and a month of 28 to 31 days')
  }
  if (billedDays < 0 || billedDays > daysInMonth) throw new RangeError('billed days must be within the month')
  return divideHalfUp(BigInt(monthlyPricePaise) * BigInt(billedDays), BigInt(daysInMonth))
}

/** 12 months at the monthly price, and what is left after the annual prepay discount (rounded half up). */
export function annualPrepay(
  monthlyPricePaise: number,
  discountPct: number,
): { grossPaise: number; amountPaise: number } {
  assertPaise(monthlyPricePaise, 'price')
  if (!Number.isInteger(discountPct) || discountPct < 0 || discountPct > 50) {
    throw new RangeError('the annual discount is a whole percentage from 0 to 50')
  }
  const grossPaise = monthlyPricePaise * 12
  return { grossPaise, amountPaise: divideHalfUp(BigInt(grossPaise) * BigInt(100 - discountPct), 100n) }
}

/** Days a standing subscription line (one not credited in full) of any of the school's invoices already paid for. */
export interface CoverPeriod {
  from: string
  to: string
}

export type SubscriptionCharge =
  | { kind: 'covered' }
  /** An annual term from `from` would overlap days a standing invoice already covers. Nothing may be issued. */
  | { kind: 'conflict'; from: string; to: string; coveredFrom: string; coveredTo: string }
  | {
      kind: 'monthly'
      from: string
      to: string
      billedDays: number
      daysInMonth: number
      monthlyPricePaise: number
      amountPaise: number
    }
  | {
      kind: 'annual'
      from: string
      to: string
      monthlyPricePaise: number
      grossPaise: number
      discountPct: number
      amountPaise: number
    }

/**
 * The subscription a month's invoice carries, for a school billable from `window.from` to `window.to`: only for days
 * no standing invoice has covered yet (an annual term invoiced earlier, or this month already invoiced).
 */
export function subscriptionCharge(
  month: string,
  window: { from: string; to: string },
  school: Pick<BillingSchoolFacts, 'plan' | 'monthlyPricePaise' | 'annualDiscountPct'>,
  covered: readonly CoverPeriod[],
): SubscriptionCharge {
  if (!school.plan || school.monthlyPricePaise === null)
    throw new RangeError('subscriptionCharge needs a plan and a price')
  const open: string[] = []
  for (let day = window.from; day <= window.to; day = addDays(day, 1)) {
    if (!covered.some((c) => c.from <= day && day <= c.to)) open.push(day)
  }
  const firstOpen = open[0]
  if (!firstOpen) return { kind: 'covered' }
  if (school.plan === 'annual') {
    const { grossPaise, amountPaise } = annualPrepay(school.monthlyPricePaise, school.annualDiscountPct)
    const termEnd = annualTermEnd(firstOpen)
    // A later invoice already covers part of what would be this term (months issued out of order): never twice.
    const clash = covered.find((c) => c.from <= termEnd && c.to >= firstOpen)
    if (clash) return { kind: 'conflict', from: firstOpen, to: termEnd, coveredFrom: clash.from, coveredTo: clash.to }
    return {
      kind: 'annual',
      from: firstOpen,
      to: termEnd,
      monthlyPricePaise: school.monthlyPricePaise,
      grossPaise,
      discountPct: school.annualDiscountPct,
      amountPaise,
    }
  }
  const daysInMonth = daysInclusive(monthFirstDay(month), monthLastDay(month))
  return {
    kind: 'monthly',
    from: firstOpen,
    to: open[open.length - 1]!,
    billedDays: open.length,
    daysInMonth,
    monthlyPricePaise: school.monthlyPricePaise,
    amountPaise: prorateMonthly(school.monthlyPricePaise, open.length, daysInMonth),
  }
}

/** The channels a school can be billed for. Push is free; email is never billed (shared/uat.ts PAID_CHANNELS). */
export const BILLABLE_CHANNELS = ['sms', 'whatsapp', 'email', 'push'] as const satisfies readonly UsageChannel[]

export type InvoiceLineKind = 'subscription' | 'messaging'

/** A line before tax. */
export interface ChargeLine {
  kind: InvoiceLineKind
  /** Messaging lines: the channel. */
  channel: UsageChannel | null
  description: string
  taxablePaise: number
  /** Subscription lines: the days the line pays for. */
  coverFrom: string | null
  coverTo: string | null
  /** How the amount was worked out, for the document and the trace back to usage. */
  detail: Record<string, string | number | null>
}

const rupees = (paise: number) =>
  `₹${Math.floor(paise / 100).toLocaleString('en-IN')}.${String(paise % 100).padStart(2, '0')}`

/** The subscription's line, in words a school's accountant can check. */
export function subscriptionLine(
  month: string,
  charge: Exclude<SubscriptionCharge, { kind: 'covered' | 'conflict' }>,
): ChargeLine {
  const period = `${formatBillingDay(charge.from)} to ${formatBillingDay(charge.to)}`
  if (charge.kind === 'annual') {
    const discount = charge.discountPct
      ? `, less ${charge.discountPct}% annual prepay discount (${rupees(charge.grossPaise - charge.amountPaise)})`
      : ''
    return {
      kind: 'subscription',
      channel: null,
      description: `Zocampus subscription, annual prepay, ${period}: 12 months at ${rupees(charge.monthlyPricePaise)} a month${discount}`,
      taxablePaise: charge.amountPaise,
      coverFrom: charge.from,
      coverTo: charge.to,
      detail: {
        plan: 'annual',
        monthlyPricePaise: charge.monthlyPricePaise,
        grossPaise: charge.grossPaise,
        discountPct: charge.discountPct,
      },
    }
  }
  const full = charge.billedDays === charge.daysInMonth
  return {
    kind: 'subscription',
    channel: null,
    description: full
      ? `Zocampus subscription, ${formatMonthYear(month, 'en')} (${period})`
      : `Zocampus subscription, ${period}: ${charge.billedDays} of ${charge.daysInMonth} days of ${formatMonthYear(month, 'en')} at ${rupees(charge.monthlyPricePaise)} a month`,
    taxablePaise: charge.amountPaise,
    coverFrom: charge.from,
    coverTo: charge.to,
    detail: {
      plan: 'monthly',
      monthlyPricePaise: charge.monthlyPricePaise,
      billedDays: charge.billedDays,
      daysInMonth: charge.daysInMonth,
    },
  }
}

/** One line per channel the closed month billed the school for (nothing for a channel that billed nothing). */
export function messagingLines(
  month: string,
  channels: Readonly<Record<UsageChannel, { messages: number; billedPaise: number }>>,
  /** The first day billed, when the school's billing began after the month did: the line then says so. */
  from?: string,
): ChargeLine[] {
  const period =
    from && from > monthFirstDay(month)
      ? `from ${formatBillingDay(from)} to ${formatBillingDay(monthLastDay(month))}`
      : `in ${formatMonthYear(month, 'en')}`
  return BILLABLE_CHANNELS.filter((c) => channels[c].billedPaise > 0).map((c) => ({
    kind: 'messaging' as const,
    channel: c,
    description: `${USAGE_CHANNEL_LABEL[c]} messages sent ${period}: ${channels[c].messages.toLocaleString('en-IN')} sent, billed at provider cost plus markup`,
    taxablePaise: channels[c].billedPaise,
    coverFrom: null,
    coverTo: null,
    detail: { messages: channels[c].messages, billedPaise: channels[c].billedPaise },
  }))
}

/** A line with its tax. Without a regime (the supplier's state isn't entered yet) the tax is left at zero. */
export interface TaxedLine extends ChargeLine, MoneyTotals {
  lineNo: number
  sac: string | null
  rateBp: number
}

export function taxLines(
  lines: readonly ChargeLine[],
  regime: TaxRegime | null,
  sac: { subscription: string | null; messaging: string | null },
): TaxedLine[] {
  return lines
    .filter((l) => l.taxablePaise > 0)
    .map((line, index) => {
      const tax = regime ? lineTax(line.taxablePaise, regime) : { cgstPaise: 0, sgstPaise: 0, igstPaise: 0 }
      return {
        ...line,
        lineNo: index + 1,
        sac: line.kind === 'subscription' ? sac.subscription : sac.messaging,
        rateBp: GST_RATE_BP,
        ...tax,
        totalPaise: line.taxablePaise + tax.cgstPaise + tax.sgstPaise + tax.igstPaise,
      }
    })
}

// ── Credit notes ────────────────────────────────────────────────────────────────────────────────────────────────────

/** An invoice line and what earlier credit notes have already credited on it. */
export interface CreditableLine extends MoneyTotals {
  rateBp: number
  credited: MoneyTotals
}

/**
 * What crediting `creditTaxablePaise` of a line's taxable value credits: its tax at the line's rate with the invoice's
 * rounding (never more than is left), or, when it takes everything left on the line, exactly the tax left on it.
 */
export function creditForLine(line: CreditableLine, creditTaxablePaise: number, regime: TaxRegime): MoneyTotals {
  assertPaise(creditTaxablePaise, 'credit')
  const left = {
    taxablePaise: line.taxablePaise - line.credited.taxablePaise,
    cgstPaise: line.cgstPaise - line.credited.cgstPaise,
    sgstPaise: line.sgstPaise - line.credited.sgstPaise,
    igstPaise: line.igstPaise - line.credited.igstPaise,
  }
  if (creditTaxablePaise < 1 || creditTaxablePaise > left.taxablePaise) {
    throw new RangeError('a credit is at least one paisa and at most what is left on the line')
  }
  const tax =
    creditTaxablePaise === left.taxablePaise
      ? { cgstPaise: left.cgstPaise, sgstPaise: left.sgstPaise, igstPaise: left.igstPaise }
      : (() => {
          const fresh = lineTax(creditTaxablePaise, regime)
          return {
            cgstPaise: Math.min(fresh.cgstPaise, left.cgstPaise),
            sgstPaise: Math.min(fresh.sgstPaise, left.sgstPaise),
            igstPaise: Math.min(fresh.igstPaise, left.igstPaise),
          }
        })()
  return {
    taxablePaise: creditTaxablePaise,
    ...tax,
    totalPaise: creditTaxablePaise + tax.cgstPaise + tax.sgstPaise + tax.igstPaise,
  }
}

// ── Where an invoice stands ─────────────────────────────────────────────────────────────────────────────────────────

export type InvoiceStanding = 'unpaid' | 'part_paid' | 'paid' | 'overdue' | 'credited'

/** Always shown as these words; a colour only repeats them. */
export const INVOICE_STANDING_LABEL: Record<InvoiceStanding, string> = {
  unpaid: 'Unpaid',
  part_paid: 'Part paid',
  paid: 'Paid',
  overdue: 'Overdue',
  credited: 'Credited in full',
}

export interface InvoiceBalance {
  standing: InvoiceStanding
  /** total − credit notes. */
  netPaise: number
  /** Payments recorded and not reversed. */
  paidPaise: number
  creditedPaise: number
  /** net − paid, when the school still owes; 0 otherwise. */
  outstandingPaise: number
  /** paid − net, when credit notes took the invoice below what was paid: owed back to the school. */
  creditDuePaise: number
  /** The last day of the grace period (the due date plus the grace days). */
  graceEndsOn: string
  /** Days past the due date, while something is outstanding. */
  daysOverdue: number
  /** Something is outstanding and the grace period is over: the owner may suspend (never automatic). */
  graceOver: boolean
}

/** An invoice's balance and standing on a day: derived from the totals, the credit notes and the payments. */
export function invoiceBalance(input: {
  totalPaise: number
  creditedPaise: number
  paidPaise: number
  dueOn: string
  graceDays: number
  today: string
}): InvoiceBalance {
  const netPaise = input.totalPaise - input.creditedPaise
  const outstandingPaise = Math.max(0, netPaise - input.paidPaise)
  const creditDuePaise = Math.max(0, input.paidPaise - netPaise)
  const graceEndsOn = addDays(input.dueOn, input.graceDays)
  const late = outstandingPaise > 0 && input.today > input.dueOn
  const standing: InvoiceStanding =
    netPaise === 0
      ? 'credited'
      : outstandingPaise === 0
        ? 'paid'
        : late
          ? 'overdue'
          : input.paidPaise > 0
            ? 'part_paid'
            : 'unpaid'
  return {
    standing,
    netPaise,
    paidPaise: input.paidPaise,
    creditedPaise: input.creditedPaise,
    outstandingPaise,
    creditDuePaise,
    graceEndsOn,
    daysOverdue: late ? dayNumber(input.today) - dayNumber(input.dueOn) : 0,
    graceOver: outstandingPaise > 0 && input.today > graceEndsOn,
  }
}

/** "Overdue · part paid" when an overdue invoice has had a payment: both facts in words. */
export function standingText(balance: Pick<InvoiceBalance, 'standing' | 'paidPaise'>): string {
  return balance.standing === 'overdue' && balance.paidPaise > 0
    ? `${INVOICE_STANDING_LABEL.overdue} · part paid`
    : INVOICE_STANDING_LABEL[balance.standing]
}

// ── Revenue, for the usage page ─────────────────────────────────────────────────────────────────────────────────────

/**
 * The part of a subscription line's net taxable value (after credit notes) that belongs to a month: by the days of its
 * cover that fall in the month. Worked cumulatively (the share through the month's end less the share through the day
 * before it began), so the months of an annual line add up to the line exactly.
 */
export function recognisedInMonth(
  line: { netTaxablePaise: number; coverFrom: string; coverTo: string },
  month: string,
): number {
  assertPaise(line.netTaxablePaise, 'net taxable value')
  const total = daysInclusive(line.coverFrom, line.coverTo)
  if (total === 0) return 0
  const through = (day: string) => {
    const days = Math.min(total, daysInclusive(line.coverFrom, day < line.coverTo ? day : line.coverTo))
    return divideHalfUp(BigInt(line.netTaxablePaise) * BigInt(days), BigInt(total))
  }
  const first = monthFirstDay(month)
  const before = first > line.coverFrom ? through(addDays(first, -1)) : 0
  return through(monthLastDay(month)) - before
}

// ── Supplier settings ───────────────────────────────────────────────────────────────────────────────────────────────

/** The platform's own details as they print on an invoice. Entered by a platform owner; every field may be empty. */
export interface SupplierSettings {
  legalName: string | null
  tradeName: string | null
  address: string | null
  city: string | null
  /** A name from INDIAN_STATES. */
  state: string | null
  pincode: string | null
  gstin: string | null
  email: string | null
  phone: string | null
  bankAccountName: string | null
  bankName: string | null
  bankAccountNumber: string | null
  bankIfsc: string | null
  bankBranch: string | null
  /** The SAC codes the lines carry (six digits starting 99). */
  sacSubscription: string | null
  sacMessaging: string | null
  /** Days from the invoice date to the due date, and from the due date to the end of the grace period. */
  paymentTermsDays: number
  graceDays: number
}

export const SUPPLIER_TEXT_FIELDS = [
  'legalName',
  'tradeName',
  'address',
  'city',
  'state',
  'pincode',
  'gstin',
  'email',
  'phone',
  'bankAccountName',
  'bankName',
  'bankAccountNumber',
  'bankIfsc',
  'bankBranch',
  'sacSubscription',
  'sacMessaging',
] as const
export type SupplierTextField = (typeof SUPPLIER_TEXT_FIELDS)[number]

export const SUPPLIER_FIELD_LABEL: Record<SupplierTextField | 'paymentTermsDays' | 'graceDays', string> = {
  legalName: 'Legal name',
  tradeName: 'Trade name',
  address: 'Address',
  city: 'City',
  state: 'State',
  pincode: 'PIN code',
  gstin: 'GSTIN',
  email: 'Billing email',
  phone: 'Phone',
  bankAccountName: 'Account name',
  bankName: 'Bank',
  bankAccountNumber: 'Account number',
  bankIfsc: 'IFSC',
  bankBranch: 'Branch',
  sacSubscription: 'SAC code for the subscription',
  sacMessaging: 'SAC code for messaging',
  paymentTermsDays: 'Payment terms (days)',
  graceDays: 'Grace period (days)',
}

/** Without these an invoice can't be issued (trade name, phone and branch are optional). */
export const SUPPLIER_REQUIRED: readonly SupplierTextField[] = [
  'legalName',
  'address',
  'city',
  'state',
  'pincode',
  'gstin',
  'email',
  'bankAccountName',
  'bankName',
  'bankAccountNumber',
  'bankIfsc',
  'sacSubscription',
  'sacMessaging',
]

export const SUPPLIER_LIMITS = { paymentTermsDays: { min: 0, max: 90 }, graceDays: { min: 0, max: 60 } } as const
export const DEFAULT_PAYMENT_TERMS_DAYS = 15
export const DEFAULT_GRACE_DAYS = 7

const SUPPLIER_MAX_LENGTH: Record<SupplierTextField, number> = {
  legalName: 200,
  tradeName: 200,
  address: 300,
  city: 100,
  state: 60,
  pincode: 6,
  gstin: 15,
  email: 254,
  phone: 20,
  bankAccountName: 200,
  bankName: 100,
  bankAccountNumber: 18,
  bankIfsc: 11,
  bankBranch: 100,
  sacSubscription: 6,
  sacMessaging: 6,
}

export const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
/** A Services Accounting Code: six digits, chapter 99. */
export const SAC_SHAPE = /^99\d{4}$/
const IFSC_SHAPE = /^[A-Z]{4}0[A-Z0-9]{6}$/
const PIN_SHAPE = /^[1-9]\d{5}$/
const ACCOUNT_SHAPE = /^\d{6,18}$/
const PHONE_SHAPE = /^\+?[0-9][0-9 -]{6,18}$/

/** The settings as typed, tidied: trimmed, empty to null, the GSTIN and IFSC in capitals. */
export function tidySupplier(input: SupplierSettings): SupplierSettings {
  const out = { ...input }
  for (const field of SUPPLIER_TEXT_FIELDS) {
    const value = input[field]?.trim() ?? ''
    out[field] = value === '' ? null : value
  }
  if (out.gstin) out.gstin = normalizeGstin(out.gstin)
  if (out.bankIfsc) out.bankIfsc = out.bankIfsc.toUpperCase()
  if (out.bankAccountNumber) out.bankAccountNumber = out.bankAccountNumber.replace(/\s+/g, '')
  if (out.email) out.email = out.email.toLowerCase()
  return out
}

/** What is wrong with what was typed, by field (a field left empty is fine here; issuing checks what is missing). */
export function supplierFieldProblems(s: SupplierSettings): Partial<Record<keyof SupplierSettings, string>> {
  const problems: Partial<Record<keyof SupplierSettings, string>> = {}
  for (const field of SUPPLIER_TEXT_FIELDS) {
    const value = s[field]
    if (value && value.length > SUPPLIER_MAX_LENGTH[field]) {
      problems[field] = `At most ${SUPPLIER_MAX_LENGTH[field]} characters.`
    }
  }
  if (s.state && !gstStateCode(s.state)) problems.state = 'Choose the state from the list.'
  if (s.pincode && !PIN_SHAPE.test(s.pincode)) problems.pincode = 'A PIN code has six digits.'
  if (s.gstin) {
    const problem = gstinProblem(s.gstin, s.state ?? undefined)
    if (problem) problems.gstin = problem
  }
  if (s.email && !EMAIL_SHAPE.test(s.email)) problems.email = 'Enter an email address, like accounts@example.in.'
  if (s.phone && !PHONE_SHAPE.test(s.phone)) problems.phone = 'Enter a phone number.'
  if (s.bankAccountNumber && !ACCOUNT_SHAPE.test(s.bankAccountNumber)) {
    problems.bankAccountNumber = 'An account number has 6 to 18 digits.'
  }
  if (s.bankIfsc && !IFSC_SHAPE.test(s.bankIfsc)) problems.bankIfsc = 'An IFSC has 11 characters, like HDFC0001234.'
  for (const field of ['sacSubscription', 'sacMessaging'] as const) {
    if (s[field] && !SAC_SHAPE.test(s[field])) problems[field] = 'A SAC code has six digits and starts with 99.'
  }
  for (const field of ['paymentTermsDays', 'graceDays'] as const) {
    const { min, max } = SUPPLIER_LIMITS[field]
    if (!Number.isInteger(s[field]) || s[field] < min || s[field] > max) {
      problems[field] = `A whole number of days from ${min} to ${max}.`
    }
  }
  return problems
}

/** What still has to be entered (or corrected) before an invoice can be issued, in words. Empty when ready. */
export function supplierMissing(s: SupplierSettings | null): string[] {
  if (!s) return SUPPLIER_REQUIRED.map((f) => SUPPLIER_FIELD_LABEL[f])
  const missing = SUPPLIER_REQUIRED.filter((f) => !s[f]).map((f) => SUPPLIER_FIELD_LABEL[f])
  const wrong = Object.entries(supplierFieldProblems(s)).map(
    ([field, problem]) => `${SUPPLIER_FIELD_LABEL[field as keyof typeof SUPPLIER_FIELD_LABEL]}: ${problem}`,
  )
  return [...missing, ...wrong]
}

/** The PAN inside a GSTIN (its 3rd to 12th characters). */
export function panOfGstin(gstin: string): string {
  return gstin.slice(2, 12)
}

// ── Payments ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const INVOICE_PAYMENT_MODES = ['bank_transfer', 'upi', 'cheque', 'cash', 'other'] as const
export type InvoicePaymentMode = (typeof INVOICE_PAYMENT_MODES)[number]

export const INVOICE_PAYMENT_MODE_LABEL: Record<InvoicePaymentMode, string> = {
  bank_transfer: 'Bank transfer (NEFT, RTGS, IMPS)',
  upi: 'UPI',
  cheque: 'Cheque',
  cash: 'Cash',
  other: 'Other',
}

/** The most one document may be for: ₹10 crore, in paise (migration 0030's CHECKs). */
export const BILLING_MAX_PAISE = 10_000_000_000

/** "11,800", "₹11,800.50" → paise; null when it isn't an amount in rupees with at most two decimals. */
export function parseBillingRupees(raw: string): number | null {
  const cleaned = raw.trim().replace(/^₹\s*/, '').replace(/[,\s]/g, '')
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(cleaned)) return null
  const [whole, fraction = ''] = cleaned.split('.')
  const paise = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  return paise <= BILLING_MAX_PAISE ? paise : null
}

// ── The API contract ────────────────────────────────────────────────────────────────────────────────────────────────

export interface InvoiceParty {
  name: string | null
  address: string | null
  city: string | null
  state: string | null
  stateCode: string | null
  pincode: string | null
  gstin: string | null
  pan: string | null
  email: string | null
  phone: string | null
}

export interface InvoiceBank {
  accountName: string | null
  bankName: string | null
  accountNumber: string | null
  ifsc: string | null
  branch: string | null
}

export interface InvoiceLineView extends MoneyTotals {
  /** Issued documents only. */
  id: string | null
  lineNo: number
  kind: InvoiceLineKind
  channel: UsageChannel | null
  description: string
  sac: string | null
  rateBp: number
  coverFrom: string | null
  coverTo: string | null
  detail: Record<string, string | number | null>
}

/** Where a document's figures come from: the closed usage month, and the school's plan. */
export interface InvoiceTrace {
  month: string
  /** When the usage month was closed (usage_months.closed_at). */
  usageClosedAt: string
  /** recorded: the price usage_daily recorded for the month. plan: the school's price now (the month recorded none). */
  priceSource: 'recorded' | 'plan' | null
  /** The closed month's billed messaging for the school (usage_daily), which the messaging lines add up to. */
  usageBilledPaise: number
  /** The same month summed straight from message_log now. */
  messageLogBilledPaise: number
}

/** A draft or an issued tax invoice: the same sheet, so what is reviewed is what is issued. */
export interface InvoiceDocument {
  schoolId: string
  month: string
  revision: number
  /** The invoice this one replaces (a later revision is possible only once the earlier is credited in full). */
  replacesInvoiceNo: string | null
  supplier: InvoiceParty
  bank: InvoiceBank
  buyer: InvoiceParty
  placeOfSupply: { state: string | null; code: string | null }
  /** Null while the supplier's or the school's state is unknown: the tax can't be computed yet. */
  regime: TaxRegime | null
  lines: InvoiceLineView[]
  totals: MoneyTotals
  amountInWords: string
  paymentTermsDays: number
  graceDays: number
  /** Printed under the lines: the proration rule, the place of supply, an unregistered recipient. */
  notes: string[]
  trace: InvoiceTrace
}

export interface InvoiceDraftView {
  document: InvoiceDocument
  /** Identifies exactly this draft: POST /billing/invoices sends it back, so what is issued is what was reviewed. */
  contentHash: string
  /** What stops it being issued, in words. Empty when it can be issued. */
  blockers: string[]
  /** When the stored draft was prepared, and by whom (null: the nightly job). */
  preparedAt: string | null
  preparedBy: string | null
}

export interface InvoicePaymentView {
  id: string
  amountPaise: number
  paidOn: string
  mode: InvoicePaymentMode
  reference: string
  note: string | null
  recordedAt: string
  recordedBy: string | null
  reversal: { reason: string; reversedAt: string; reversedBy: string | null } | null
}

export interface CreditNoteLineView extends MoneyTotals {
  invoiceLineId: string
  lineNo: number
  description: string
  sac: string | null
  rateBp: number
}

export interface CreditNoteView {
  id: string
  creditNoteNo: string
  invoiceId: string
  invoiceNo: string
  invoiceIssuedOn: string
  issuedOn: string
  issuedAt: string
  issuedBy: string | null
  reason: string
  regime: TaxRegime
  supplier: InvoiceParty
  buyer: InvoiceParty
  placeOfSupply: { state: string; code: string }
  lines: CreditNoteLineView[]
  totals: MoneyTotals
  amountInWords: string
}

export type InvoiceNoticeKind = 'invoice' | 'reminder'

export interface InvoiceNoticeView {
  id: string
  kind: InvoiceNoticeKind
  /** delivered, or why it didn't go (the gateway's message_log status). */
  status: string
  /** false: no email provider is configured, so the message was only logged and nothing reached the school. */
  live: boolean
  recipientMasked: string
  sentAt: string
  sentBy: string | null
}

/** One issued invoice, in a list. */
export interface InvoiceSummary {
  id: string
  invoiceNo: string
  schoolId: string
  schoolName: string
  month: string
  revision: number
  issuedOn: string
  dueOn: string
  taxablePaise: number
  taxPaise: number
  totalPaise: number
  balance: InvoiceBalance
}

export interface InvoiceView {
  summary: InvoiceSummary
  document: InvoiceDocument
  issuedAt: string
  issuedBy: string | null
  /** Each line's taxable value and tax already credited (by line id), for the credit note form. */
  creditedByLine: Record<string, MoneyTotals>
  payments: InvoicePaymentView[]
  creditNotes: CreditNoteView[]
  notices: InvoiceNoticeView[]
  school: { id: string; name: string; subdomain: string; lifecycleState: string; billingEmail: string | null }
  /** Why the school can't be suspended for this invoice (or empty: the owner may suspend it). */
  suspendBlockers: string[]
  /**
   * No reminder since the due date reached the school by email (none was sent, or only the logging stub took it): to
   * suspend, the owner must confirm they have contacted the school themselves.
   */
  suspendNeedsContactConfirmed: boolean
  /** The earliest day a payment against this invoice may be dated (the date of the month's first invoice). */
  paymentsFrom: string
}

/** Where a school stands in a month, on Billing → Month. */
export type BillingRowState = 'not_billable' | 'awaiting_close' | 'needs_draft' | 'draft' | 'invoiced'

export const BILLING_ROW_STATE_LABEL: Record<BillingRowState, string> = {
  not_billable: 'Not invoiced',
  awaiting_close: 'Waiting for the month to be closed',
  needs_draft: 'Draft not prepared',
  draft: 'Draft: not a tax invoice',
  invoiced: 'Invoiced',
}

/** A school in a month, on Billing → Month. */
export interface BillingMonthRow {
  schoolId: string
  name: string
  subdomain: string
  plan: SchoolPlan | null
  monthlyPricePaise: number | null
  state: BillingRowState
  /** state not_billable: why the school gets no invoice for the month. */
  notBillable: NotBillableReason | null
  /** state draft: the prepared draft that waits for review (blockers stop it being issued). */
  draft: {
    totalPaise: number
    taxablePaise: number
    contentHash: string
    preparedAt: string
    blockers: string[]
  } | null
  /** state needs_draft: a draft was prepared, but the details it was built from have changed since. */
  draftChanged: boolean
  /** The month's invoices, newest revision first. */
  invoices: InvoiceSummary[]
}

export interface BillingMonth {
  month: string
  /** The months that can be picked, newest first. */
  months: string[]
  /** Invoices come from a closed usage month only. */
  usageStatus: 'open' | 'closed'
  usageClosedAt: string | null
  /** What must be entered in Supplier settings before anything can be issued. Empty when ready. */
  supplierMissing: string[]
  rows: BillingMonthRow[]
  totals: { invoices: number; taxablePaise: number; taxPaise: number; totalPaise: number; outstandingPaise: number }
}

export interface InvoiceList {
  invoices: InvoiceSummary[]
  total: number
  page: number
  pageSize: number
  /** Across every invoice (not only this page). */
  totals: { outstandingPaise: number; overdue: number }
}

export interface SupplierSettingsView {
  settings: SupplierSettings
  /** What issuing still needs. */
  missing: string[]
  updatedAt: string | null
  updatedBy: string | null
}

/** A school's billing profile (Billing → a school's plan). */
export interface SchoolBillingProfile {
  schoolId: string
  name: string
  subdomain: string
  state: string | null
  city: string | null
  address: string | null
  gstin: string | null
  plan: SchoolPlan | null
  monthlyPricePaise: number | null
  annualDiscountPct: number
  billingEmail: string | null
  billingStartsOn: string | null
  /** The demo school and training sandboxes are never billed: nothing here can be set for them. */
  billable: boolean
}

export interface SchoolBillingUpdate {
  plan: SchoolPlan
  monthlyPricePaise: number
  annualDiscountPct: number
  billingEmail: string | null
  gstin: string | null
}

export interface IssueInvoiceRequest {
  schoolId: string
  month: string
  /** The draft the owner reviewed (InvoiceDraftView.contentHash). */
  contentHash: string
}

export interface RecordPaymentRequest {
  amountPaise: number
  paidOn: string
  mode: InvoicePaymentMode
  reference: string
  note?: string
}

export interface CreditNoteRequest {
  reason: string
  /** The taxable value to credit on each named line. Omitted: everything left on every line (a full credit). */
  lines?: { lineId: string; taxablePaise: number }[]
}

export const MAX_CREDIT_REASON = 500
export const MIN_CREDIT_REASON = 5
