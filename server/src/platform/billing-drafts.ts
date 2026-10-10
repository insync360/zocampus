// Billing (Prompt 32; PRD BILL-3): what a school's invoice for a month says, worked out from the CLOSED usage month
// (0028: usage_months, usage_daily), the school's plan and the supplier's details; and the drafts prepared from it for
// the owner's review. Platform console only, as platform_app inside withPlatform. The rules are shared/billing.ts.
//
//   buildInvoice     one school's month: the document (lines, GST, totals, both parties), what stops it being issued,
//                    or why the school gets no invoice at all. Nothing is written.
//   prepareDrafts    stores each billable school's document as a draft (billing_invoice_drafts) for review. A draft is
//                    not a financial record: it has no number, and it is rebuilt or removed freely.
//   billingMonth     Billing → Month: every school, where it stands in the month, and the month's invoices.
//
// Every figure can be traced: the subscription's price is the one usage_daily recorded for the month (or, when the
// month recorded none, the school's price now, and the document says so); a messaging line is the sum of the closed
// month's usage_daily billed amounts on that channel, which is message_log's own sum when the month was closed (the
// database checks the line against usage_daily again when the invoice is issued, 0030 BL005).
import { createHash } from 'node:crypto'
import { sql } from 'drizzle-orm'
import {
  amountInWordsPaise,
  billableWindow,
  formatBillingDay,
  gstStateCode,
  messagingLines,
  panOfGstin,
  subscriptionCharge,
  subscriptionLine,
  sumLines,
  supplierMissing,
  taxLines,
  taxRegimeOf,
  type BillingMonth,
  type BillingMonthRow,
  type ChargeLine,
  type InvoiceDocument,
  type InvoiceDraftView,
  type NotBillableReason,
  type SupplierSettings,
} from '@shared/billing'
import { gstinProblem } from '@shared/onboarding'
import type { SchoolPlan } from '@shared/platform'
import {
  emptyChannels,
  isUsageMonth,
  istDayOf,
  istDayStart,
  monthFirstDay,
  monthLastDay,
  monthsBetween,
  shiftMonth,
  USAGE_CHANNELS,
} from '@shared/usage'
import { withPlatform, type PlatformDatabase, type PlatformTx } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import type { Logger } from '../lib/logger'
import { invoiceSummaries } from './billing-read'
import { invalidBilling, supplierSettings } from './billing-settings'
import { requireOwner } from './onboarding'

export function checkBillingMonth(month: string, now: Date): void {
  if (!isUsageMonth(month)) throw invalidBilling('month', 'Give the month as YYYY-MM.')
  if (month > istDayOf(now).slice(0, 7)) throw invalidBilling('month', 'That month has not started yet.')
}

/** When a usage month was closed, or null while it is open. */
export async function usageClosedAt(tx: PlatformTx, month: string): Promise<Date | null> {
  const { rows } = await tx.execute<{ closed_at: Date }>(
    sql`SELECT closed_at FROM usage_months WHERE month = ${monthFirstDay(month)}::date`,
  )
  return rows[0] ? new Date(rows[0].closed_at) : null
}

type SchoolRow = {
  id: string
  name: string
  subdomain: string
  address: string | null
  city: string | null
  state: string | null
  gstin: string | null
  plan: SchoolPlan | null
  monthly_price_paise: number | null
  annual_discount_pct: number
  billing_starts_on: string | null
  billing_email: string | null
  is_demo: boolean
  is_training: boolean
  lifecycle_state: string
  offboarded_on: string | null
}

const SCHOOL_COLUMNS = sql`
  s.id, s.name, s.subdomain, s.address, s.city, s.state, s.gstin, s.plan, s.monthly_price_paise,
  s.annual_discount_pct, s.billing_starts_on::text AS billing_starts_on, s.billing_email, s.is_demo, s.is_training,
  s.lifecycle_state,
  CASE WHEN s.lifecycle_state = 'offboarded'
       THEN (s.lifecycle_changed_at AT TIME ZONE 'Asia/Kolkata')::date::text END AS offboarded_on`

/** What building one school's month gives. */
export type BuiltInvoice =
  | { kind: 'not_billable'; reason: NotBillableReason }
  /** A standing invoice already bills the month (it is not credited in full). */
  | { kind: 'invoiced' }
  | { kind: 'document'; document: InvoiceDocument; contentHash: string; blockers: string[] }

/** The hash that identifies a document: everything in it but the live message_log figure, which may move. */
export function documentHash(document: InvoiceDocument): string {
  const fixed: InvoiceDocument = { ...document, trace: { ...document.trace, messageLogBilledPaise: 0 } }
  return createHash('sha256').update(JSON.stringify(fixed)).digest('hex')
}

function supplierParty(s: SupplierSettings): InvoiceDocument['supplier'] {
  return {
    name: s.legalName,
    address: s.address,
    city: s.city,
    state: s.state,
    stateCode: gstStateCode(s.state),
    pincode: s.pincode,
    gstin: s.gstin,
    pan: s.gstin ? panOfGstin(s.gstin) : null,
    email: s.email,
    phone: s.phone,
  }
}

/**
 * One school's invoice for a closed month, as it would be issued now. `closedAt` is the usage month's close (the
 * caller has checked the month is closed).
 */
export async function buildInvoice(
  tx: PlatformTx,
  input: {
    school: SchoolRow
    month: string
    closedAt: Date
    supplier: SupplierSettings
    /** Don't look at earlier months (the look at an earlier month itself). */
    shallow?: boolean
  },
): Promise<BuiltInvoice> {
  const { school, month, supplier } = input
  const first = monthFirstDay(month)
  const last = monthLastDay(month)

  // The month's standing invoice, if any: the latest revision, unless it has been credited in full.
  const { rows: existing } = await tx.execute<{
    id: string
    invoice_no: string
    revision: number
    total_paise: string
    credited: string
  }>(sql`
    SELECT i.id, i.invoice_no, i.revision, i.total_paise,
           (SELECT coalesce(sum(c.total_paise), 0) FROM billing_credit_notes c WHERE c.invoice_id = i.id) AS credited
      FROM billing_invoices i
     WHERE i.school_id = ${school.id} AND i.period_month = ${first}::date
     ORDER BY i.revision DESC LIMIT 1`)
  const latest = existing[0]
  if (latest && Number(latest.credited) < Number(latest.total_paise)) return { kind: 'invoiced' }

  // The price recorded for the school on the month's latest day with facts (usage_daily, frozen by the close).
  const { rows: facts } = await tx.execute<{ monthly_price_paise: number | null; billable: boolean | null }>(sql`
    SELECT d.monthly_price_paise, d.billable
      FROM usage_daily d
     WHERE d.school_id = ${school.id} AND d.day BETWEEN ${first}::date AND ${last}::date AND d.snapshot_at IS NOT NULL
     ORDER BY d.day DESC LIMIT 1`)
  const recorded = facts[0]?.billable === true ? (facts[0].monthly_price_paise ?? null) : null
  const priceSource: 'recorded' | 'plan' = recorded !== null ? 'recorded' : 'plan'
  const monthlyPricePaise = recorded ?? school.monthly_price_paise

  const billing = {
    isDemo: school.is_demo,
    isTraining: school.is_training,
    plan: school.plan,
    monthlyPricePaise,
    annualDiscountPct: school.annual_discount_pct,
    billingStartsOn: school.billing_starts_on,
    offboardedOn: school.offboarded_on,
  }
  const window = billableWindow(month, billing)
  if ('reason' in window) return { kind: 'not_billable', reason: window.reason }

  // The closed month's messages by channel, from the day the school's billing started: what was sent before (UAT,
  // handover) is never invoiced. 0030's BL005 checks each messaging line against the same sum.
  const { rows: usage } = await tx.execute<Record<string, string | number | null>>(sql`
    SELECT ${sql.join(
      USAGE_CHANNELS.flatMap((c) => [
        sql`coalesce(sum(u.${sql.identifier(`${c}_messages`)}), 0) AS ${sql.identifier(`${c}_messages`)}`,
        sql`coalesce(sum(u.${sql.identifier(`${c}_billed_paise`)}), 0) AS ${sql.identifier(`${c}_billed`)}`,
      ]),
      sql`, `,
    )}
      FROM usage_daily u
     WHERE u.school_id = ${school.id}
       AND u.day BETWEEN greatest(${first}::date, ${school.billing_starts_on}::date) AND ${last}::date`)
  const channels = emptyChannels()
  for (const c of USAGE_CHANNELS) {
    channels[c].messages = Number(usage[0]?.[`${c}_messages`] ?? 0)
    channels[c].billedPaise = Number(usage[0]?.[`${c}_billed`] ?? 0)
  }

  // Days a standing subscription line already covers, in ANY of the school's invoices from this month's first billed
  // day on (an annual term invoiced earlier, or, when months are issued out of order, later). A line stands until it
  // is credited in full; a partly credited line still covers its days.
  const { rows: cover } = await tx.execute<{ from: string; to: string }>(sql`
    SELECT l.cover_from::text AS "from", l.cover_to::text AS "to"
      FROM billing_invoice_lines l JOIN billing_invoices i ON i.id = l.invoice_id
     WHERE i.school_id = ${school.id} AND l.kind = 'subscription' AND l.cover_to >= ${window.from}::date
       AND l.taxable_paise > (SELECT coalesce(sum(x.taxable_paise), 0) FROM billing_credit_note_lines x
                               WHERE x.invoice_line_id = l.id)`)
  const charge = subscriptionCharge(month, window, billing, cover)
  const chargeLines: ChargeLine[] = [
    ...(charge.kind === 'covered' || charge.kind === 'conflict' ? [] : [subscriptionLine(month, charge)]),
    ...messagingLines(month, channels),
  ].filter((l) => l.taxablePaise > 0)
  if (!chargeLines.length && charge.kind !== 'conflict') return { kind: 'not_billable', reason: 'nothing_to_bill' }

  // Months are invoiced in order: an earlier month that still has something to invoice comes first, so an annual
  // term always starts where the last one ended and no day is ever invoiced twice.
  const orderBlockers: string[] = []
  if (charge.kind === 'conflict') {
    orderBlockers.push(
      `An annual term from ${formatBillingDay(charge.from)} would overlap the subscription already invoiced for ${formatBillingDay(charge.coveredFrom)} to ${formatBillingDay(charge.coveredTo)}. Credit that invoice in full first, or change the school’s plan.`,
    )
  }
  if (!input.shallow && school.billing_starts_on) {
    const { rows: gaps } = await tx.execute<{ month: string; closed_at: Date | null }>(sql`
      SELECT to_char(m, 'YYYY-MM') AS month, c.closed_at
        FROM generate_series(date_trunc('month', ${school.billing_starts_on}::date), ${first}::date - interval '1 month',
                             interval '1 month') AS m
        LEFT JOIN usage_months c ON c.month = m::date
       WHERE NOT EXISTS (
               SELECT 1 FROM billing_invoices i
                WHERE i.school_id = ${school.id} AND i.period_month = m::date
                  AND i.total_paise > (SELECT coalesce(sum(n.total_paise), 0) FROM billing_credit_notes n
                                        WHERE n.invoice_id = i.id))
       ORDER BY m DESC LIMIT 36`)
    for (const gap of gaps) {
      if (!gap.closed_at) {
        orderBlockers.push(`${gap.month} comes first: it is still open in Usage & cost and has not been invoiced.`)
        continue
      }
      const earlier = await buildInvoice(tx, {
        school,
        month: gap.month,
        closedAt: new Date(gap.closed_at),
        supplier,
        shallow: true,
      })
      if (earlier.kind === 'document')
        orderBlockers.push(`${gap.month} comes first: issue its invoice before this one.`)
    }
  }
  if (!chargeLines.length) return { kind: 'not_billable', reason: 'nothing_to_bill' }

  const buyerStateCode = gstStateCode(school.state)
  const supplierStateCode = gstStateCode(supplier.state)
  const regime = supplierStateCode && buyerStateCode ? taxRegimeOf(supplierStateCode, buyerStateCode) : null
  const lines = taxLines(chargeLines, regime, {
    subscription: supplier.sacSubscription,
    messaging: supplier.sacMessaging,
  })
  const totals = sumLines(lines)

  const blockers: string[] = [
    ...orderBlockers,
    ...supplierMissing(supplier).map((m) => `Supplier settings: ${m.includes(':') ? m : `${m} is missing`}`),
  ]
  if (!school.address?.trim()) blockers.push('The school has no address on record (School profile).')
  if (!buyerStateCode) blockers.push('The school’s state is not set, so the place of supply is unknown.')
  if (school.gstin) {
    const problem = gstinProblem(school.gstin, school.state ?? undefined)
    if (problem) blockers.push(`The school’s GSTIN: ${problem}`)
  }

  const usageBilledPaise = USAGE_CHANNELS.reduce((n, c) => n + channels[c].billedPaise, 0)
  const { rows: log } = await tx.execute<{ billed: string }>(sql`
    SELECT coalesce(sum(m.billed_paise), 0) AS billed FROM message_log m
     WHERE m.school_id = ${school.id}
       AND m.created_at >= ${istDayStart(window.from > first ? window.from : first).toISOString()}::timestamptz
       AND m.created_at < ${istDayStart(monthFirstDay(shiftMonth(month, 1))).toISOString()}::timestamptz`)

  const notes: string[] = []
  if (buyerStateCode) notes.push(`Place of supply: ${school.state} (${buyerStateCode}).`)
  if (!school.gstin) notes.push('The recipient has no GSTIN on record: issued to an unregistered recipient.')
  if (charge.kind === 'monthly' && charge.billedDays < charge.daysInMonth) {
    notes.push(
      'A part month is charged by the day: the monthly price × days on the service ÷ days in the month, rounded to the nearest paisa.',
    )
  }
  if (lines.some((l) => l.kind === 'messaging')) {
    notes.push(
      'Messaging is billed from the month’s closed usage record: each message at its provider cost plus the agreed markup.',
    )
  }
  notes.push('GST is computed on each line and rounded to the nearest paisa; the totals are the sums of the lines.')
  if (priceSource === 'plan' && (charge.kind === 'monthly' || charge.kind === 'annual')) {
    notes.push('The subscription uses the school’s current plan price: the month’s usage record holds no price for it.')
  }
  if (latest) notes.push(`This invoice replaces ${latest.invoice_no}, which was credited in full.`)

  const document: InvoiceDocument = {
    schoolId: school.id,
    month,
    revision: latest ? latest.revision + 1 : 1,
    replacesInvoiceNo: latest?.invoice_no ?? null,
    supplier: supplierParty(supplier),
    bank: {
      accountName: supplier.bankAccountName,
      bankName: supplier.bankName,
      accountNumber: supplier.bankAccountNumber,
      ifsc: supplier.bankIfsc,
      branch: supplier.bankBranch,
    },
    buyer: {
      name: school.name,
      address: school.address,
      city: school.city,
      state: school.state,
      stateCode: buyerStateCode,
      pincode: null,
      gstin: school.gstin,
      pan: school.gstin ? panOfGstin(school.gstin) : null,
      email: school.billing_email,
      phone: null,
    },
    placeOfSupply: { state: school.state, code: buyerStateCode },
    regime,
    lines: lines.map((l) => ({
      id: null,
      lineNo: l.lineNo,
      kind: l.kind,
      channel: l.channel,
      description: l.description,
      sac: l.sac,
      rateBp: l.rateBp,
      coverFrom: l.coverFrom,
      coverTo: l.coverTo,
      detail: l.detail,
      taxablePaise: l.taxablePaise,
      cgstPaise: l.cgstPaise,
      sgstPaise: l.sgstPaise,
      igstPaise: l.igstPaise,
      totalPaise: l.totalPaise,
    })),
    totals,
    amountInWords: amountInWordsPaise(totals.totalPaise),
    paymentTermsDays: supplier.paymentTermsDays,
    graceDays: supplier.graceDays,
    notes,
    trace: {
      month,
      usageClosedAt: input.closedAt.toISOString(),
      priceSource: charge.kind === 'covered' || charge.kind === 'conflict' ? null : priceSource,
      usageBilledPaise,
      messageLogBilledPaise: Number(log[0]?.billed ?? 0),
    },
  }
  return { kind: 'document', document, contentHash: documentHash(document), blockers }
}

export async function loadBillingSchool(tx: PlatformTx, schoolId: string): Promise<SchoolRow> {
  const { rows } = await tx.execute<SchoolRow>(sql`SELECT ${SCHOOL_COLUMNS} FROM schools s WHERE s.id = ${schoolId}`)
  if (!rows[0]) throw new AppError('not_found', 'There is no such school.')
  return rows[0]
}

type StoredDraft = {
  school_id: string
  content_hash: string
  taxable_paise: string
  total_paise: string
  blockers: string[]
  prepared_at: Date
  prepared_by_name: string | null
}

async function storedDrafts(tx: PlatformTx, month: string, schoolId?: string): Promise<Map<string, StoredDraft>> {
  const { rows } = await tx.execute<StoredDraft>(sql`
    SELECT d.school_id, d.content_hash, d.taxable_paise, d.total_paise, d.blockers, d.prepared_at,
           (SELECT pu.name FROM platform_users pu WHERE pu.id = d.prepared_by) AS prepared_by_name
      FROM billing_invoice_drafts d
     WHERE d.period_month = ${monthFirstDay(month)}::date
       ${schoolId ? sql`AND d.school_id = ${schoolId}` : sql``}`)
  return new Map(rows.map((r) => [r.school_id, r]))
}

/**
 * POST /api/platform/billing/drafts (an owner) and the nightly job (preparedBy null): prepares, for a CLOSED month,
 * the draft of every school that is to be invoiced, and removes a draft that no longer applies. A draft whose
 * document has not changed keeps its row (and when it was prepared). Returns how many were written and removed.
 */
export async function prepareDrafts(
  tx: PlatformTx,
  input: { month: string; now: Date; preparedBy: string | null },
): Promise<{ prepared: number; removed: number }> {
  const { month, now } = input
  checkBillingMonth(month, now)
  if (input.preparedBy) await requireOwner(tx, input.preparedBy, 'prepare invoice drafts')
  const closedAt = await usageClosedAt(tx, month)
  if (!closedAt) {
    throw new AppError(
      'conflict',
      `${month} is still open in Usage & cost. Close the month first: invoices bill a closed month.`,
    )
  }
  // One preparer of a month at a time (the job and an owner's button).
  await tx.execute(sql`SELECT billing_lock(${`drafts:${month}`})`)
  const supplier = await supplierSettings(tx)
  const { rows: schools } = await tx.execute<SchoolRow>(sql`
    SELECT ${SCHOOL_COLUMNS} FROM schools s
     WHERE NOT s.is_demo AND NOT s.is_training AND s.billing_starts_on IS NOT NULL
     ORDER BY s.name, s.id`)
  const before = await storedDrafts(tx, month)
  let prepared = 0
  const keep = new Set<string>()
  for (const school of schools) {
    const built = await buildInvoice(tx, { school, month, closedAt, supplier })
    if (built.kind !== 'document') continue
    keep.add(school.id)
    const stored = before.get(school.id)
    if (
      stored?.content_hash === built.contentHash &&
      JSON.stringify(stored.blockers) === JSON.stringify(built.blockers)
    ) {
      continue
    }
    await tx.execute(sql`
      INSERT INTO billing_invoice_drafts (school_id, period_month, document, content_hash, taxable_paise, total_paise,
                                          blockers, prepared_at, prepared_by)
      VALUES (${school.id}, ${monthFirstDay(month)}::date, ${JSON.stringify(built.document)}::jsonb,
              ${built.contentHash}, ${built.document.totals.taxablePaise}, ${built.document.totals.totalPaise},
              ${JSON.stringify(built.blockers)}::jsonb, ${now.toISOString()}::timestamptz, ${input.preparedBy})
      ON CONFLICT (school_id, period_month) DO UPDATE
        SET document = excluded.document, content_hash = excluded.content_hash,
            taxable_paise = excluded.taxable_paise, total_paise = excluded.total_paise,
            blockers = excluded.blockers, prepared_at = excluded.prepared_at, prepared_by = excluded.prepared_by`)
    prepared++
  }
  const stale = [...before.keys()].filter((id) => !keep.has(id))
  for (const id of stale) {
    await tx.execute(
      sql`DELETE FROM billing_invoice_drafts WHERE school_id = ${id} AND period_month = ${monthFirstDay(month)}::date`,
    )
  }
  return { prepared, removed: stale.length }
}

/** GET /api/platform/billing/drafts/:schoolId/:month: the school's month as it would be issued now. */
export async function invoiceDraft(
  tx: PlatformTx,
  input: { schoolId: string; month: string; now: Date },
): Promise<InvoiceDraftView> {
  checkBillingMonth(input.month, input.now)
  const closedAt = await usageClosedAt(tx, input.month)
  if (!closedAt)
    throw new AppError('conflict', `${input.month} is still open in Usage & cost: there is nothing to draft yet.`)
  const school = await loadBillingSchool(tx, input.schoolId)
  const built = await buildInvoice(tx, { school, month: input.month, closedAt, supplier: await supplierSettings(tx) })
  if (built.kind === 'invoiced') {
    throw new AppError('conflict', `${school.name} already has an invoice for ${input.month}.`)
  }
  if (built.kind === 'not_billable') {
    throw new AppError('conflict', `${school.name} is not invoiced for ${input.month}.`, {
      details: { reason: built.reason },
    })
  }
  const stored = (await storedDrafts(tx, input.month, input.schoolId)).get(input.schoolId)
  const current = stored?.content_hash === built.contentHash ? stored : undefined
  return {
    document: built.document,
    contentHash: built.contentHash,
    blockers: built.blockers,
    preparedAt: current ? new Date(current.prepared_at).toISOString() : null,
    preparedBy: current?.prepared_by_name ?? null,
  }
}

/** GET /api/platform/billing/months/:month: every school in the month, and the month's invoices. */
export async function billingMonth(tx: PlatformTx, month: string, now: Date): Promise<BillingMonth> {
  checkBillingMonth(month, now)
  const closedAt = await usageClosedAt(tx, month)
  const supplier = await supplierSettings(tx)
  const { rows: schools } = await tx.execute<SchoolRow>(sql`
    SELECT ${SCHOOL_COLUMNS} FROM schools s
     WHERE s.lifecycle_state <> 'draft' OR s.billing_starts_on IS NOT NULL
     ORDER BY s.name, s.id`)
  const invoices = await invoiceSummaries(tx, { month, now })
  const drafts = closedAt ? await storedDrafts(tx, month) : new Map<string, StoredDraft>()
  const rows: BillingMonthRow[] = []
  for (const school of schools) {
    const own = invoices.filter((i) => i.schoolId === school.id)
    const row: BillingMonthRow = {
      schoolId: school.id,
      name: school.name,
      subdomain: school.subdomain,
      plan: school.plan,
      monthlyPricePaise: school.monthly_price_paise,
      state: 'not_billable',
      notBillable: null,
      draft: null,
      draftChanged: false,
      invoices: own,
    }
    if (!closedAt) {
      // Before the close nothing is built: only whether the school is in line for an invoice at all.
      const window = billableWindow(month, {
        isDemo: school.is_demo,
        isTraining: school.is_training,
        plan: school.plan,
        monthlyPricePaise: school.monthly_price_paise,
        annualDiscountPct: school.annual_discount_pct,
        billingStartsOn: school.billing_starts_on,
        offboardedOn: school.offboarded_on,
      })
      if ('reason' in window) row.notBillable = window.reason
      else row.state = 'awaiting_close'
      rows.push(row)
      continue
    }
    const built = await buildInvoice(tx, { school, month, closedAt, supplier })
    if (built.kind === 'invoiced') row.state = 'invoiced'
    else if (built.kind === 'not_billable') {
      // A month whose invoice was credited in full and which has nothing more to bill still shows its documents.
      row.state = own.length ? 'invoiced' : 'not_billable'
      row.notBillable = own.length ? null : built.reason
    } else {
      const stored = drafts.get(school.id)
      if (stored && stored.content_hash === built.contentHash) {
        row.state = 'draft'
        row.draft = {
          totalPaise: built.document.totals.totalPaise,
          taxablePaise: built.document.totals.taxablePaise,
          contentHash: built.contentHash,
          preparedAt: new Date(stored.prepared_at).toISOString(),
          blockers: built.blockers,
        }
      } else {
        row.state = 'needs_draft'
        row.draftChanged = Boolean(stored)
      }
    }
    rows.push(row)
  }
  const { rows: earliest } = await tx.execute<{ month: string | null }>(
    sql`SELECT to_char(min(day), 'YYYY-MM') AS month FROM usage_daily`,
  )
  const current = istDayOf(now).slice(0, 7)
  const firstMonth = earliest[0]?.month && earliest[0].month < month ? earliest[0].month : month
  const months = monthsBetween(firstMonth, current)
  return {
    month,
    months: months.includes(month) ? months : [...months, month],
    usageStatus: closedAt ? 'closed' : 'open',
    usageClosedAt: closedAt ? closedAt.toISOString() : null,
    supplierMissing: supplierMissing(supplier),
    rows,
    totals: {
      invoices: invoices.length,
      taxablePaise: invoices.reduce((n, i) => n + i.taxablePaise, 0),
      taxPaise: invoices.reduce((n, i) => n + i.taxPaise, 0),
      totalPaise: invoices.reduce((n, i) => n + i.totalPaise, 0),
      outstandingPaise: invoices.reduce((n, i) => n + i.balance.outstandingPaise, 0),
    },
  }
}

/** The nightly job: drafts for every closed month of the last three that still has a school to invoice. */
export async function prepareRecentDrafts(tx: PlatformTx, now: Date): Promise<Record<string, number>> {
  const current = istDayOf(now).slice(0, 7)
  let prepared = 0
  let removed = 0
  let months = 0
  for (const month of [shiftMonth(current, -3), shiftMonth(current, -2), shiftMonth(current, -1)]) {
    if (!(await usageClosedAt(tx, month))) continue
    const result = await prepareDrafts(tx, { month, now, preparedBy: null })
    prepared += result.prepared
    removed += result.removed
    months++
  }
  return { months, prepared, removed }
}

/** The daily drafts job (src/jobs/index.ts, 06:30 IST). It prepares drafts for review and issues nothing. */
export async function runBillingDraftsJob(deps: {
  platformDb: PlatformDatabase | undefined
  clock: Clock
  log: Logger
}): Promise<Record<string, number>> {
  if (!deps.platformDb) {
    deps.log.error(
      'billing-drafts: skipped (no platform database configured: PLATFORM_DATABASE_URL or DB_PLATFORM_USER)',
    )
    return { skipped: 1 }
  }
  const now = deps.clock.now()
  return withPlatform(deps.platformDb, (tx) => prepareRecentDrafts(tx, now))
}
