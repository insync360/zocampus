// Usage, cost and margin per school (Prompt 31; PRD BILL-1, BILL-2), for the platform console only. Everything runs as
// platform_app inside withPlatform: it reads across schools through its SELECT policies (message_log, students, the
// file tables) and counts sessions through school_activity (0006: counts only). No school session reaches any of it.
// The rules and the contract are in shared/usage.ts; the tables are migration 0028's.
//
//   recordUsage       rebuilds usage_daily's message figures from message_log for a range of IST days (open months
//                     only), and records each school's facts for today when today is in the range.
//   usageReport       a month: every school's usage, revenue, cost and margin, the platform totals (the sums of the
//                     rows), the month's shared costs, and the live message_log sums next to the recorded ones.
//   usageSchoolDetail one school's month, day by day.
//   setInfraCost      the owner enters a month's shared cost (audited in platform_audit).
//   closeUsageMonth   the owner closes a month that has ended: a last rebuild, then its figures are immutable.
//
// For Prompt 32 (invoices): bill a month from usageReport(tx, month, now) once report.status is 'closed'. Each row's
// subscriptionPaise and its channels' billedPaise are then frozen (the triggers in 0028 refuse every later write).
import { sql } from 'drizzle-orm'
import { recognisedInMonth } from '@shared/billing'
import { isLifecycleState, type LifecycleState } from '@shared/lifecycle'
import {
  buildUsageMonth,
  COST_ENTRY_MONTHS_BACK,
  emptyChannels,
  INFRA_COST_CATEGORIES,
  INFRA_COST_LABEL,
  INFRA_COST_MAX_PAISE,
  isUsageMonth,
  istDayOf,
  istDayStart,
  MARGIN_TARGET_BP,
  formatPaise,
  monthCanClose,
  monthFirstDay,
  monthHasEnded,
  monthLastDay,
  monthsBetween,
  shiftDay,
  shiftMonth,
  USAGE_CHANNELS,
  type ChannelTotals,
  type InfraCostCategory,
  type InfraCostLine,
  type InfraCostRequest,
  type UsageDay,
  type UsageFacts,
  type UsageReport,
  type UsageSchoolDetail,
  type UsageSchoolInput,
} from '@shared/usage'
import type { PlatformDatabase, PlatformTx } from '../db/school-scope'
import { withPlatform } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError, pgCodeOf } from '../lib/errors'
import type { Logger } from '../lib/logger'
import { requireOwner } from './onboarding'

/** The longest range one recordUsage call rebuilds (two months and a week). */
const MAX_RECORD_DAYS = 70

const invalid = (path: string, message: string) =>
  new AppError('validation_failed', message, { details: [{ path, message, code: 'custom' }] })

const closedError = (month: string) =>
  new AppError('conflict', `${month} is closed: its usage and costs no longer change.`)

/** Checks a month the console asked for: a real month, not after the current one. */
function checkMonth(month: string, now: Date): void {
  if (!isUsageMonth(month)) throw invalid('month', 'Give the month as YYYY-MM.')
  if (month > istDayOf(now).slice(0, 7)) throw invalid('month', 'That month has not started yet.')
}

async function isClosed(tx: PlatformTx, month: string): Promise<boolean> {
  const { rows } = await tx.execute(sql`SELECT 1 FROM usage_months WHERE month = ${monthFirstDay(month)}::date`)
  return rows.length > 0
}

/** The month's lock (0028 usage_month_lock): writers and the close of one month never interleave. */
async function lockMonth(tx: PlatformTx, month: string): Promise<void> {
  await tx.execute(sql`SELECT usage_month_lock(${monthFirstDay(month)}::date)`)
}

// ── Recording ───────────────────────────────────────────────────────────────────────────────────────────────────────

const MESSAGE_COLUMNS = USAGE_CHANNELS.flatMap((c) => [`${c}_messages`, `${c}_cost_paise`, `${c}_billed_paise`])
const FACT_COLUMNS = [
  'snapshot_at',
  'students',
  'active_users_day',
  'active_users_month',
  'storage_bytes',
  'storage_files',
  'lifecycle_state',
  'monthly_price_paise',
  'billable',
] as const

/**
 * Records usage for the IST days `from`..`to` (both YYYY-MM-DD, at most 70 days): each school's message figures are
 * rebuilt from message_log (a day whose messages are gone goes back to zero), and when today (IST, at `now`) is in the
 * range every school that isn't offboarded gets today's facts. Days in a closed month are left alone. Returns how
 * many rows were written or changed.
 */
export async function recordUsage(
  tx: PlatformTx,
  { from, to, now }: { from: string; to: string; now: Date },
): Promise<{ rows: number }> {
  if (from > to) return { rows: 0 }
  if (shiftDay(from, MAX_RECORD_DAYS) < to) throw new RangeError('recordUsage: at most 70 days at a time')
  const today = istDayOf(now)
  // The months' locks, oldest first, so two recorders (the job and "Record usage now") can't deadlock on them.
  for (const month of monthsBetween(from.slice(0, 7), to.slice(0, 7)).reverse()) await lockMonth(tx, month)
  const monthStart = istDayStart(monthFirstDay(today.slice(0, 7))).toISOString()
  const dayStart = istDayStart(today).toISOString()
  const at = now.toISOString()
  const channelSums = sql.join(
    USAGE_CHANNELS.map(
      (c) => sql`
        (count(*) FILTER (WHERE m.channel = ${c} AND m.status = 'delivered'))::int AS ${sql.identifier(`${c}_messages`)},
        coalesce(sum(m.provider_cost_paise) FILTER (WHERE m.channel = ${c}), 0)::bigint
          AS ${sql.identifier(`${c}_cost_paise`)},
        coalesce(sum(m.billed_paise) FILTER (WHERE m.channel = ${c}), 0)::bigint
          AS ${sql.identifier(`${c}_billed_paise`)}`,
    ),
    sql`, `,
  )
  const columns = [...MESSAGE_COLUMNS, ...FACT_COLUMNS]
  const insertColumns = sql.join(
    columns.map((c) => sql.identifier(c)),
    sql`, `,
  )
  const selectColumns = sql.join(
    [
      ...MESSAGE_COLUMNS.map((c) => sql`coalesce(msg.${sql.identifier(c)}, 0)`),
      ...FACT_COLUMNS.map((c) => sql`facts.${sql.identifier(c)}`),
    ],
    sql`, `,
  )
  // A day's messages are always replaced; its facts only when this run recorded some (today's row).
  const updates = sql.join(
    [
      ...MESSAGE_COLUMNS.map((c) => sql`${sql.identifier(c)} = excluded.${sql.identifier(c)}`),
      ...FACT_COLUMNS.map(
        (c) =>
          sql`${sql.identifier(c)} = CASE WHEN excluded.snapshot_at IS NOT NULL THEN excluded.${sql.identifier(c)}
                                          ELSE usage_daily.${sql.identifier(c)} END`,
      ),
    ],
    sql`, `,
  )
  const messagesDiffer = sql.join(
    MESSAGE_COLUMNS.map((c) => sql`usage_daily.${sql.identifier(c)} IS DISTINCT FROM excluded.${sql.identifier(c)}`),
    sql` OR `,
  )
  const result = await tx.execute(sql`
    WITH span AS (
      SELECT d::date AS day
        FROM generate_series(${from}::date, ${to}::date, interval '1 day') AS d
       WHERE NOT EXISTS (SELECT 1 FROM usage_months c WHERE c.month = date_trunc('month', d)::date)
    ),
    msg AS (
      SELECT m.school_id, (m.created_at AT TIME ZONE 'Asia/Kolkata')::date AS day, ${channelSums}
        FROM message_log m
       WHERE m.created_at >= (${from}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'
         AND m.created_at < ((${to}::date) + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'
       GROUP BY 1, 2
    ),
    facts AS (
      SELECT s.id AS school_id, ${today}::date AS day, ${at}::timestamptz AS snapshot_at,
             (SELECT count(*) FROM students st WHERE st.school_id = s.id AND st.status = 'active')::int AS students,
             coalesce(ad.active_users, 0)::int AS active_users_day,
             coalesce(am.active_users, 0)::int AS active_users_month,
             files.bytes AS storage_bytes, files.n AS storage_files,
             s.lifecycle_state, s.monthly_price_paise,
             (NOT s.is_demo AND NOT s.is_training AND s.monthly_price_paise IS NOT NULL
              AND s.billing_starts_on IS NOT NULL AND s.billing_starts_on <= ${today}::date
              AND s.lifecycle_state IN ('live', 'suspended')) AS billable
        FROM schools s
        LEFT JOIN school_activity(${dayStart}::timestamptz) ad ON ad.school_id = s.id
        LEFT JOIN school_activity(${monthStart}::timestamptz) am ON am.school_id = s.id
        CROSS JOIN LATERAL (
          SELECT coalesce(sum(f.bytes), 0)::bigint AS bytes, count(*)::int AS n
            FROM (
              SELECT size_bytes AS bytes FROM student_documents WHERE school_id = s.id AND file_key IS NOT NULL
              UNION ALL
              SELECT size_bytes FROM staff_documents WHERE school_id = s.id AND file_key IS NOT NULL
              UNION ALL
              SELECT size_bytes FROM import_batches WHERE school_id = s.id
              UNION ALL
              SELECT attachment_size FROM circulars WHERE school_id = s.id AND attachment_key IS NOT NULL
              UNION ALL
              SELECT attachment_size FROM homework WHERE school_id = s.id AND attachment_key IS NOT NULL
              UNION ALL
              SELECT receipt_size FROM staff_claims WHERE school_id = s.id AND receipt_key IS NOT NULL
            ) f
        ) files
       WHERE s.lifecycle_state <> 'offboarded' AND ${today}::date BETWEEN ${from}::date AND ${to}::date
    ),
    targets AS (
      SELECT school_id, day FROM msg
      UNION
      SELECT school_id, day FROM usage_daily WHERE day BETWEEN ${from}::date AND ${to}::date
      UNION
      SELECT school_id, day FROM facts
    )
    INSERT INTO usage_daily (school_id, day, ${insertColumns}, computed_at)
    SELECT t.school_id, t.day, ${selectColumns}, ${at}::timestamptz
      FROM targets t
      JOIN span USING (day)
      LEFT JOIN msg USING (school_id, day)
      LEFT JOIN facts USING (school_id, day)
    ON CONFLICT (school_id, day) DO UPDATE SET ${updates}, computed_at = excluded.computed_at
     WHERE excluded.snapshot_at IS NOT NULL OR ${messagesDiffer}`)
  return { rows: result.rowCount ?? 0 }
}

/**
 * The daily usage job (src/jobs/index.ts, 23:55 IST): today's facts at the close of the day, and the message figures
 * of the last week's months (so a message logged in the last minutes of a month is picked up the next night).
 */
export async function runUsageJob(deps: {
  platformDb: PlatformDatabase | undefined
  clock: Clock
  log: Logger
}): Promise<Record<string, number>> {
  if (!deps.platformDb) {
    // An error, not a warning: without it no school facts are recorded, and a month can't be billed properly.
    deps.log.error('usage-daily: skipped (no platform database configured: PLATFORM_DATABASE_URL or DB_PLATFORM_USER)')
    return { skipped: 1 }
  }
  const now = usageJobInstant(deps.clock.now())
  const today = istDayOf(now)
  const from = monthFirstDay(shiftDay(today, -7).slice(0, 7))
  const { rows } = await withPlatform(deps.platformDb, (tx) => recordUsage(tx, { from, to: today, now }))
  return { rows }
}

const LATE_RUN_MS = 6 * 60 * 60 * 1000

/**
 * The instant the nightly run records for. The job is due at 23:55 IST; a run that starts late (a restart, a retry)
 * in the small hours still belongs to the day that has just ended, so it records that day's last second: otherwise
 * the facts would land on the new day and the day (or the month) that ended would have none.
 */
export function usageJobInstant(now: Date): Date {
  const startOfDay = istDayStart(istDayOf(now))
  return now.getTime() - startOfDay.getTime() < LATE_RUN_MS ? new Date(startOfDay.getTime() - 1000) : now
}

// ── The month's report ──────────────────────────────────────────────────────────────────────────────────────────────

/** The instants an IST month starts at and ends at (exclusive), as ISO strings. */
function monthBounds(month: string): { start: string; end: string } {
  return {
    start: istDayStart(monthFirstDay(month)).toISOString(),
    end: istDayStart(monthFirstDay(shiftMonth(month, 1))).toISOString(),
  }
}

type ChannelRow = Record<string, string | number | null>

function channelsOf(row: ChannelRow): ChannelTotals {
  const channels = emptyChannels()
  for (const c of USAGE_CHANNELS) {
    channels[c] = {
      messages: Number(row[`${c}_messages`] ?? 0),
      costPaise: Number(row[`${c}_cost_paise`] ?? 0),
      billedPaise: Number(row[`${c}_billed_paise`] ?? 0),
    }
  }
  return channels
}

function stateOf(value: string): LifecycleState {
  if (!isLifecycleState(value)) throw new Error(`unknown lifecycle state ${value}`)
  return value
}

interface FactsRow {
  facts_day: string | null
  students: number | null
  storage_bytes: string | number | null
  storage_files: number | null
  facts_state: string | null
  monthly_price_paise: number | null
  billable: boolean | null
}

function factsOf(row: FactsRow): UsageFacts | null {
  if (row.facts_day === null || row.facts_state === null) return null
  return {
    day: row.facts_day,
    students: Number(row.students ?? 0),
    storageBytes: Number(row.storage_bytes ?? 0),
    storageFiles: Number(row.storage_files ?? 0),
    lifecycleState: stateOf(row.facts_state),
    monthlyPricePaise: row.monthly_price_paise,
    billable: row.billable === true,
  }
}

const channelTotals = sql.join(
  MESSAGE_COLUMNS.map((c) => sql`coalesce(sum(u.${sql.identifier(c)}), 0) AS ${sql.identifier(c)}`),
  sql`, `,
)

/**
 * The month's shared costs. An open month: what was entered for it, else the latest earlier month's amount, else
 * nothing. A closed month: only its own rows (the close wrote one for every category), so a later entry for an
 * earlier month can never reach into it.
 */
async function costLines(tx: PlatformTx, month: string, closed: boolean): Promise<InfraCostLine[]> {
  const first = monthFirstDay(month)
  const { rows } = await tx.execute<{
    category: string
    month: string
    amount_paise: string | number
    note: string | null
    carried_from: string | null
    updated_at: Date
    updated_by: string | null
  }>(sql`
    SELECT DISTINCT ON (c.category) c.category, c.month::text AS month, c.amount_paise, c.note,
           c.carried_from::text AS carried_from, c.updated_at, pu.name AS updated_by
      FROM platform_costs c LEFT JOIN platform_users pu ON pu.id = c.updated_by
     WHERE ${closed ? sql`c.month = ${first}::date` : sql`c.month <= ${first}::date`}
     ORDER BY c.category, c.month DESC`)
  return INFRA_COST_CATEGORIES.map((category): InfraCostLine => {
    const row = rows.find((r) => r.category === category)
    if (!row) {
      return {
        category,
        amountPaise: 0,
        source: 'none',
        enteredFor: null,
        note: null,
        updatedAt: null,
        updatedBy: null,
      }
    }
    const own = row.month === first && row.carried_from === null
    return {
      category,
      amountPaise: Number(row.amount_paise),
      source: own ? 'entered' : 'carried',
      enteredFor: (row.carried_from ?? row.month).slice(0, 7),
      // A carried amount's note belongs to the month it was entered for.
      note: row.note,
      updatedAt: new Date(row.updated_at).toISOString(),
      updatedBy: row.updated_by,
    }
  })
}

type InvoicedRevenue = NonNullable<UsageSchoolInput['invoiced']>

/**
 * Prompt 32: what issued invoices charged each school for the month, before GST and net of credit notes. A
 * subscription line counts for the days of its cover that fall in the month (an annual line is spread over its
 * term); the messaging lines are those of the month's own invoices. Schools with no invoice touching the month are
 * absent.
 */
async function invoicedRevenue(tx: PlatformTx, month: string): Promise<Map<string, InvoicedRevenue>> {
  const first = monthFirstDay(month)
  const last = monthLastDay(month)
  const { rows } = await tx.execute<{
    school_id: string
    invoice_no: string
    own_month: boolean
    kind: string
    cover_from: string | null
    cover_to: string | null
    net: string | number
  }>(sql`
    SELECT i.school_id, i.invoice_no, (i.period_month = ${first}::date) AS own_month, l.kind,
           l.cover_from::text AS cover_from, l.cover_to::text AS cover_to,
           l.taxable_paise - coalesce((SELECT sum(cl.taxable_paise) FROM billing_credit_note_lines cl
                                        WHERE cl.invoice_line_id = l.id), 0) AS net
      FROM billing_invoice_lines l JOIN billing_invoices i ON i.id = l.invoice_id
     WHERE i.period_month = ${first}::date
        OR (l.kind = 'subscription' AND l.cover_from <= ${last}::date AND l.cover_to >= ${first}::date)
     ORDER BY i.financial_year, i.seq, l.line_no`)
  const out = new Map<string, InvoicedRevenue>()
  for (const r of rows) {
    const entry = out.get(r.school_id) ?? { subscriptionPaise: null, messagingPaise: null, invoiceNos: [] }
    out.set(r.school_id, entry)
    // The month's own invoice settles both parts, even one with no line of a kind (nothing was charged for it).
    if (r.own_month) {
      entry.subscriptionPaise ??= 0
      entry.messagingPaise ??= 0
    }
    if (r.kind === 'subscription' && r.cover_from && r.cover_to) {
      if (r.cover_from > last || r.cover_to < first) continue
      entry.subscriptionPaise =
        (entry.subscriptionPaise ?? 0) +
        recognisedInMonth({ netTaxablePaise: Number(r.net), coverFrom: r.cover_from, coverTo: r.cover_to }, month)
    } else if (r.kind === 'messaging' && r.own_month) {
      entry.messagingPaise = (entry.messagingPaise ?? 0) + Number(r.net)
    } else {
      continue
    }
    if (!entry.invoiceNos.includes(r.invoice_no)) entry.invoiceNos.push(r.invoice_no)
  }
  return out
}

/**
 * The month's schools, as buildUsageMonth takes them: every school with recorded usage, and, while the month is open,
 * any with message_log rows not recorded yet. A closed month lists only what it was closed with, so a late
 * message_log row can't add a school (and re-split the shares).
 */
async function schoolInputs(tx: PlatformTx, month: string, closed: boolean) {
  const first = monthFirstDay(month)
  const last = monthLastDay(month)
  const { start, end } = monthBounds(month)
  const { rows } = await tx.execute<
    ChannelRow &
      FactsRow & {
        id: string
        name: string
        subdomain: string
        lifecycle_state: string
        is_demo: boolean
        is_training: boolean
        active_users: number | null
        through: string | null
        computed_at: Date | null
        log_messages: number
        log_cost: string | number
        log_billed: string | number
      }
  >(sql`
    WITH u AS (
      SELECT u.school_id, ${channelTotals}, max(u.active_users_month) AS active_users, max(u.day)::text AS through,
             max(u.computed_at) AS computed_at
        FROM usage_daily u
       WHERE u.day BETWEEN ${first}::date AND ${last}::date
       GROUP BY u.school_id
    ),
    f AS (
      SELECT DISTINCT ON (d.school_id) d.school_id, d.day::text AS facts_day, d.students, d.storage_bytes,
             d.storage_files, d.lifecycle_state AS facts_state, d.monthly_price_paise, d.billable
        FROM usage_daily d
       WHERE d.day BETWEEN ${first}::date AND ${last}::date AND d.snapshot_at IS NOT NULL
       ORDER BY d.school_id, d.day DESC
    ),
    l AS (
      SELECT m.school_id, (count(*) FILTER (WHERE m.status = 'delivered'))::int AS log_messages,
             coalesce(sum(m.provider_cost_paise), 0) AS log_cost, coalesce(sum(m.billed_paise), 0) AS log_billed
        FROM message_log m
       WHERE m.created_at >= ${start}::timestamptz AND m.created_at < ${end}::timestamptz
       GROUP BY m.school_id
    )
    SELECT s.id, s.name, s.subdomain, s.lifecycle_state, s.is_demo, s.is_training, u.*, f.*,
           coalesce(l.log_messages, 0) AS log_messages, coalesce(l.log_cost, 0) AS log_cost,
           coalesce(l.log_billed, 0) AS log_billed
      FROM schools s
      LEFT JOIN u ON u.school_id = s.id
      LEFT JOIN f ON f.school_id = s.id
      LEFT JOIN l ON l.school_id = s.id
     WHERE u.school_id IS NOT NULL OR (NOT ${closed}::boolean AND l.school_id IS NOT NULL)
     ORDER BY s.name, s.id`)
  const invoiced = await invoicedRevenue(tx, month)
  const inputs = rows.map((r): UsageSchoolInput => ({
    invoiced: invoiced.get(r.id) ?? null,
    schoolId: r.id,
    name: r.name,
    subdomain: r.subdomain,
    lifecycleState: stateOf(r.lifecycle_state),
    isDemo: r.is_demo,
    isTraining: r.is_training,
    channels: channelsOf(r),
    activeUsers: r.active_users === null ? null : Number(r.active_users),
    facts: factsOf(r),
    messageLog: {
      messages: Number(r.log_messages),
      costPaise: Number(r.log_cost),
      billedPaise: Number(r.log_billed),
    },
  }))
  const through = rows.reduce<string | null>(
    (max, r) => (r.through && (!max || r.through > max) ? r.through : max),
    null,
  )
  const recordedAt = rows.reduce<Date | null>(
    (max, r) => (r.computed_at && (!max || new Date(r.computed_at) > max) ? new Date(r.computed_at) : max),
    null,
  )
  return { inputs, through, recordedAt }
}

/** GET /api/platform/usage: the month's usage, cost and margin per school, and the platform totals. */
export async function usageReport(tx: PlatformTx, month: string, now: Date): Promise<UsageReport> {
  checkMonth(month, now)
  const current = istDayOf(now).slice(0, 7)
  const { rows: closed } = await tx.execute<{ closed_at: Date; closed_by: string | null }>(sql`
    SELECT c.closed_at, pu.name AS closed_by
      FROM usage_months c LEFT JOIN platform_users pu ON pu.id = c.closed_by
     WHERE c.month = ${monthFirstDay(month)}::date`)
  const isClosedMonth = closed.length > 0
  const { inputs, through, recordedAt } = await schoolInputs(tx, month, isClosedMonth)
  const costs = await costLines(tx, month, isClosedMonth)
  const figures = buildUsageMonth(
    inputs,
    costs.reduce((sum, c) => sum + c.amountPaise, 0),
  )
  const { rows: earliest } = await tx.execute<{ month: string | null }>(sql`
    SELECT to_char(least((SELECT min(day) FROM usage_daily), (SELECT min(month) FROM platform_costs)), 'YYYY-MM')
           AS month`)
  const firstMonth = earliest[0]?.month && earliest[0].month < month ? earliest[0].month : month
  const monthEnded = monthHasEnded(month, now)
  const status = closed[0] ? 'closed' : 'open'
  const closeBlockers: string[] = []
  const closeWarnings: string[] = []
  if (status === 'open') {
    if (!monthEnded) closeBlockers.push('The month has not ended yet.')
    else if (!monthCanClose(month, now)) {
      closeBlockers.push('A month can be closed six hours after it ends, once its last messages are in the log.')
    }
    if (costs.find((c) => c.category === 'aws')?.source === 'none') {
      closeBlockers.push(`Enter the ${INFRA_COST_LABEL.aws} for the month first.`)
    }
    for (const line of costs) {
      if (line.source === 'carried') {
        closeWarnings.push(
          `${INFRA_COST_LABEL[line.category]}: nothing was entered for this month. The ${formatPaise(line.amountPaise)} carried forward from ${line.enteredFor} will be fixed as this month’s.`,
        )
      } else if (line.source === 'none' && line.category !== 'aws') {
        closeWarnings.push(`${INFRA_COST_LABEL[line.category]}: never entered. It will be fixed at ₹0 for this month.`)
      }
    }
    // Facts can't be recorded for a past day. A school whose billing has started by the month's end (as the schools
    // table says now) but which the month's figures don't bill, because the nightly job never recorded it, or last
    // recorded it before its billing began, or it has no row at all, would be closed without its subscription.
    const { rows: billable } = await tx.execute<{ id: string; name: string }>(sql`
      SELECT s.id, s.name FROM schools s
       WHERE NOT s.is_demo AND NOT s.is_training AND s.lifecycle_state IN ('live', 'suspended')
         AND s.monthly_price_paise IS NOT NULL AND s.billing_starts_on <= ${monthLastDay(month)}::date
       ORDER BY s.name, s.id`)
    const billed = new Set(figures.schools.filter((s) => s.billing === 'billed').map((s) => s.schoolId))
    const unbilled = billable.filter((s) => !billed.has(s.id))
    if (unbilled.length) {
      closeWarnings.push(
        `Billing has started for ${unbilled.map((s) => s.name).join(', ')}, but this month’s recorded figures do not bill ${unbilled.length === 1 ? 'it' : 'them'} (the nightly recording did not run for ${unbilled.length === 1 ? 'it' : 'them'} after billing began). The subscription will be fixed at ₹0 here. Invoice from the plan, not from this page.`,
      )
    }
    const unbilledIds = new Set(unbilled.map((s) => s.id))
    const withoutFacts = figures.schools
      .filter((s) => s.billing === 'no_facts' && !unbilledIds.has(s.schoolId))
      .map((s) => s.name)
    if (withoutFacts.length) {
      closeWarnings.push(
        `No students or price were recorded in this month for: ${withoutFacts.join(', ')}. They will take no share of the infrastructure cost by students.`,
      )
    }
  }
  // A closed month: what message_log holds for schools outside the closed figures.
  let loggedAfterClose = { schools: 0, messages: 0, costPaise: 0, billedPaise: 0 }
  if (isClosedMonth) {
    const { start, end } = monthBounds(month)
    const { rows: late } = await tx.execute<{
      schools: number
      messages: number
      cost: string | number
      billed: string | number
    }>(sql`
      SELECT count(DISTINCT m.school_id)::int AS schools, (count(*) FILTER (WHERE m.status = 'delivered'))::int AS messages,
             coalesce(sum(m.provider_cost_paise), 0) AS cost, coalesce(sum(m.billed_paise), 0) AS billed
        FROM message_log m
       WHERE m.created_at >= ${start}::timestamptz AND m.created_at < ${end}::timestamptz
         AND NOT EXISTS (SELECT 1 FROM usage_daily u
                          WHERE u.school_id = m.school_id
                            AND u.day BETWEEN ${monthFirstDay(month)}::date AND ${monthLastDay(month)}::date)`)
    loggedAfterClose = {
      schools: Number(late[0]?.schools ?? 0),
      messages: Number(late[0]?.messages ?? 0),
      costPaise: Number(late[0]?.cost ?? 0),
      billedPaise: Number(late[0]?.billed ?? 0),
    }
  }
  const months = monthsBetween(firstMonth, current)
  return {
    ...figures,
    reconciled: figures.reconciled && loggedAfterClose.schools === 0,
    loggedAfterClose,
    month,
    status,
    closedAt: closed[0] ? new Date(closed[0].closed_at).toISOString() : null,
    closedBy: closed[0]?.closed_by ?? null,
    // Always offers the month being shown, however old.
    months: months.includes(month) ? months : [...months, month],
    recordedThrough: through,
    recordedAt: recordedAt ? recordedAt.toISOString() : null,
    costs,
    monthEnded,
    closeBlockers,
    closeWarnings,
    marginTargetBp: MARGIN_TARGET_BP,
  }
}

/** GET /api/platform/usage/schools/:id: one school's month, day by day, next to message_log's sums. */
export async function usageSchoolDetail(
  tx: PlatformTx,
  schoolId: string,
  month: string,
  now: Date,
): Promise<UsageSchoolDetail> {
  checkMonth(month, now)
  const { rows: schools } = await tx.execute<{ id: string; name: string; subdomain: string }>(
    sql`SELECT id, name, subdomain FROM schools WHERE id = ${schoolId}`,
  )
  const school = schools[0]
  if (!school) throw new AppError('not_found', 'There is no such school.')
  const { rows } = await tx.execute<
    ChannelRow & FactsRow & { day: string; active_users_day: number | null; active_users_month: number | null }
  >(sql`
    SELECT u.*, u.day::text AS day, CASE WHEN u.snapshot_at IS NOT NULL THEN u.day::text END AS facts_day,
           u.lifecycle_state AS facts_state
      FROM usage_daily u
     WHERE u.school_id = ${schoolId} AND u.day BETWEEN ${monthFirstDay(month)}::date AND ${monthLastDay(month)}::date
     ORDER BY u.day`)
  const days = rows.map((r): UsageDay => {
    const channels = channelsOf(r)
    return {
      day: r.day,
      channels,
      messagingCostPaise: USAGE_CHANNELS.reduce((sum, c) => sum + channels[c].costPaise, 0),
      messagingBilledPaise: USAGE_CHANNELS.reduce((sum, c) => sum + channels[c].billedPaise, 0),
      facts: factsOf(r),
      activeUsersDay: r.active_users_day,
      activeUsersMonth: r.active_users_month,
    }
  })
  const channels = emptyChannels()
  for (const day of days) {
    for (const c of USAGE_CHANNELS) {
      channels[c].messages += day.channels[c].messages
      channels[c].costPaise += day.channels[c].costPaise
      channels[c].billedPaise += day.channels[c].billedPaise
    }
  }
  const { start, end } = monthBounds(month)
  const { rows: log } = await tx.execute<{ messages: number; cost: string | number; billed: string | number }>(sql`
    SELECT (count(*) FILTER (WHERE status = 'delivered'))::int AS messages,
           coalesce(sum(provider_cost_paise), 0) AS cost, coalesce(sum(billed_paise), 0) AS billed
      FROM message_log
     WHERE school_id = ${schoolId} AND created_at >= ${start}::timestamptz AND created_at < ${end}::timestamptz`)
  const totals = {
    channels,
    messagingCostPaise: days.reduce((sum, d) => sum + d.messagingCostPaise, 0),
    messagingBilledPaise: days.reduce((sum, d) => sum + d.messagingBilledPaise, 0),
  }
  const messageLog = {
    messages: Number(log[0]?.messages ?? 0),
    costPaise: Number(log[0]?.cost ?? 0),
    billedPaise: Number(log[0]?.billed ?? 0),
  }
  const recordedMessages = USAGE_CHANNELS.reduce((sum, c) => sum + channels[c].messages, 0)
  return {
    month,
    status: (await isClosed(tx, month)) ? 'closed' : 'open',
    school,
    days,
    totals,
    messageLog,
    reconciled:
      recordedMessages === messageLog.messages &&
      totals.messagingCostPaise === messageLog.costPaise &&
      totals.messagingBilledPaise === messageLog.billedPaise,
  }
}

// ── Writes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** POST /api/platform/usage/refresh: record the month again now (its messages; today's facts if it is this month). */
export async function refreshUsage(tx: PlatformTx, month: string, now: Date): Promise<UsageReport> {
  checkMonth(month, now)
  await lockMonth(tx, month)
  if (await isClosed(tx, month)) throw closedError(month)
  const today = istDayOf(now)
  const last = monthLastDay(month)
  await recordUsage(tx, { from: monthFirstDay(month), to: last < today ? last : today, now })
  return usageReport(tx, month, now)
}

interface WriteContext {
  platformUserId: string
  requestId: string
  now: Date
}

async function auditUsage(
  tx: PlatformTx,
  ctx: WriteContext,
  action: 'usage.cost_changed' | 'usage.month_closed',
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO platform_audit (id, realm, actor_type, actor_id, action, entity_type, before, after, request_id)
    VALUES (gen_random_uuid(), 'platform', 'platform', ${ctx.platformUserId}, ${action}, 'usage_month',
            ${before ? JSON.stringify(before) : null}::jsonb, ${JSON.stringify(after)}::jsonb,
            ${ctx.requestId.slice(0, 128)})`)
}

/** PUT /api/platform/usage/costs: the owner enters (or corrects) one shared cost of an open month. Audited. */
export async function setInfraCost(
  tx: PlatformTx,
  input: WriteContext & { request: InfraCostRequest },
): Promise<UsageReport> {
  const { request, now } = input
  await requireOwner(tx, input.platformUserId, 'enter the platform’s costs')
  checkMonth(request.month, now)
  // A mistyped year can't be deleted again, and would be carried forward into every later month.
  if (request.month < shiftMonth(istDayOf(now).slice(0, 7), -COST_ENTRY_MONTHS_BACK)) {
    throw invalid('month', `Costs can be entered for the last ${COST_ENTRY_MONTHS_BACK} months only.`)
  }
  if (!Number.isSafeInteger(request.amountPaise) || request.amountPaise < 0) {
    throw invalid('amountPaise', 'Give the amount in whole paise, zero or more.')
  }
  if (request.amountPaise > INFRA_COST_MAX_PAISE) throw invalid('amountPaise', 'That is more than ₹1 crore a month.')
  const category: InfraCostCategory = request.category
  const note = request.note?.trim() || null
  const first = monthFirstDay(request.month)
  await lockMonth(tx, request.month)
  if (await isClosed(tx, request.month)) throw closedError(request.month)
  const { rows } = await tx.execute<{
    amount_paise: string | number
    note: string | null
    carried_from: string | null
  }>(
    sql`SELECT amount_paise, note, carried_from::text FROM platform_costs
         WHERE month = ${first}::date AND category = ${category} FOR UPDATE`,
  )
  const before = rows[0] ? { amountPaise: Number(rows[0].amount_paise), note: rows[0].note } : null
  const changed =
    !before || before.amountPaise !== request.amountPaise || before.note !== note || rows[0]?.carried_from != null
  if (changed) {
    try {
      await tx.execute(sql`
        INSERT INTO platform_costs (month, category, amount_paise, note, carried_from, updated_by, updated_at)
        VALUES (${first}::date, ${category}, ${request.amountPaise}, ${note}, NULL, ${input.platformUserId},
                ${now.toISOString()}::timestamptz)
        ON CONFLICT (month, category) DO UPDATE
          SET amount_paise = excluded.amount_paise, note = excluded.note, carried_from = NULL,
              updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    } catch (error) {
      if (pgCodeOf(error) === 'UM001') throw closedError(request.month)
      throw error
    }
    // The note is the owner's own words about a bill (no personal data), so the audit keeps it.
    await auditUsage(tx, input, 'usage.cost_changed', before ? { month: request.month, category, ...before } : null, {
      month: request.month,
      category,
      amountPaise: request.amountPaise,
      note,
    })
  }
  return usageReport(tx, request.month, now)
}

/**
 * POST /api/platform/usage/close: the owner closes a month that ended at least six hours ago. Under the month's lock:
 * its message figures are rebuilt one last time, every cost category gets its own row for the month (the amount
 * carried from the latest earlier month, or ₹0 if never entered), and the month goes into usage_months, after which
 * 0028's triggers refuse every write to its rows. Anything the close would fix for good that the owner may not
 * intend (report.closeWarnings) must be accepted as the owner saw it: if the list has changed, the close is refused. Closing a closed
 * month again changes nothing.
 */
export async function closeUsageMonth(
  tx: PlatformTx,
  input: WriteContext & { month: string; confirm: string | undefined; acceptedWarnings?: string[] },
): Promise<UsageReport> {
  const { month, now } = input
  await requireOwner(tx, input.platformUserId, 'close a month')
  checkMonth(month, now)
  if (input.confirm !== month) throw invalid('confirm', `Type ${month} to confirm.`)
  await lockMonth(tx, month)
  if (await isClosed(tx, month)) return usageReport(tx, month, now)
  if (!monthHasEnded(month, now)) throw new AppError('conflict', `${month} has not ended yet.`)
  if (!monthCanClose(month, now)) {
    throw new AppError('conflict', `${month} can be closed six hours after it ends, once its last messages are logged.`)
  }
  const first = monthFirstDay(month)
  await recordUsage(tx, { from: first, to: monthLastDay(month), now })
  const open = await usageReport(tx, month, now)
  if (open.closeBlockers.length) throw new AppError('conflict', open.closeBlockers.join(' '))
  // The owner accepts exactly what they were shown: a list that has changed since (another owner's entry, a page left
  // open) is sent back to be read again, never accepted unseen.
  const accepted = input.acceptedWarnings ?? []
  if (accepted.length !== open.closeWarnings.length || accepted.some((w, i) => w !== open.closeWarnings[i])) {
    throw new AppError('conflict', `Closing ${month} needs your confirmation of what it will fix for good.`, {
      details: { warnings: open.closeWarnings },
    })
  }
  // Every category gets the month's own row, so the closed month never looks at another month again.
  for (const line of open.costs) {
    if (line.source === 'entered') continue
    const carriedFrom = line.enteredFor ? monthFirstDay(line.enteredFor) : null
    const note = line.source === 'none' ? 'Never entered: fixed at ₹0 when the month was closed' : line.note
    await tx.execute(sql`
      INSERT INTO platform_costs (month, category, amount_paise, note, carried_from, updated_by, updated_at)
      VALUES (${first}::date, ${line.category}, ${line.amountPaise}, ${note}, ${carriedFrom}::date,
              ${input.platformUserId}, ${now.toISOString()}::timestamptz)
      ON CONFLICT (month, category) DO NOTHING`)
  }
  await tx.execute(sql`
    INSERT INTO usage_months (month, closed_at, closed_by)
    VALUES (${first}::date, ${now.toISOString()}::timestamptz, ${input.platformUserId})`)
  // Read once, as closed: the figures audited are exactly the figures returned and frozen.
  const report = await usageReport(tx, month, now)
  await auditUsage(tx, input, 'usage.month_closed', null, {
    month,
    schools: report.totals.schools,
    revenuePaise: report.totals.revenuePaise,
    costPaise: report.totals.costPaise,
    marginPaise: report.totals.marginPaise,
    infraPaise: report.infraTotalPaise,
    schoolsWithoutFacts: report.schools.filter((s) => s.billing === 'no_facts').length,
    acceptedWarnings: open.closeWarnings.length,
  })
  return report
}
