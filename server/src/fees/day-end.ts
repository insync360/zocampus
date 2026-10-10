// Day-end at the fee counter (Prompt 17; PRD FEE-5): the day's receipts and totals by mode, closing the day (the
// counter takes no more collections that day; the totals are frozen in the closing row), the deposit slip, and bank
// deposits matched to closings. Every function takes a SchoolScope.
//
// Closing takes the counter day's lock exclusively (collections hold it shared), so it waits for collections in
// flight to commit and counts them; any collection after it sees the closing and is refused. The closing's totals are
// the receipts issued that day that aren't cancelled (shared/fee-counter.ts dayTotals, the same sum the app shows).
import { sql } from 'drizzle-orm'
import {
  dayTotals,
  DAY_END_MODES,
  slipNoOf,
  type ApiBankDeposit,
  type ApiClosingsPage,
  type ApiDayClosing,
  type ApiDayEnd,
  type ApiDayTotals,
  type DepositBody,
} from '@shared/fee-counter'
import { rupeesOfPaise } from '@shared/fee-ledger'
import { bankDeposits, dayClosings, type ModeTotalRow } from '../db/fees-schema'
import type { SchoolScope } from '../db/school-scope'
import { istDateOf } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { lockCounterDay, receiptsOn } from './counter'
import type { FeeActor } from './setup'

type ClosingRow = {
  id: string
  closed_on: string
  closed_at: Date | string
  closed_by_name: string
  slip_no: string
  receipt_count: number
  total_paise: string
  cash_paise: string
  cash_count: number
  instruments_paise: string
  instrument_count: number
  digital_paise: string
  online_paise: string
  online_count: number
  by_mode: ModeTotalRow[]
}

const CLOSING_COLUMNS = sql`id, closed_on::text AS closed_on, closed_at, closed_by_name, slip_no, receipt_count,
  total_paise, cash_paise, cash_count, instruments_paise, instrument_count, digital_paise, online_paise, online_count,
  by_mode`

function totalsOf(c: ClosingRow): ApiDayTotals {
  return {
    count: c.receipt_count,
    totalPaise: Number(c.total_paise),
    // Every mode, in order, whatever the row recorded.
    byMode: DAY_END_MODES.map((mode) => {
      const m = c.by_mode.find((x) => x.mode === mode)
      return { mode, count: m?.count ?? 0, amountPaise: Number(m?.amountPaise ?? 0) }
    }),
    cashPaise: Number(c.cash_paise),
    cashCount: c.cash_count,
    instrumentsPaise: Number(c.instruments_paise),
    instrumentCount: c.instrument_count,
    digitalPaise: Number(c.digital_paise),
    onlinePaise: Number(c.online_paise),
    onlineCount: c.online_count,
  }
}

/** Closings with their deposits, as the API answers them. */
async function withDeposits({ tx }: SchoolScope, rows: readonly ClosingRow[]): Promise<ApiDayClosing[]> {
  if (!rows.length) return []
  const { rows: deposits } = await tx.execute<{
    id: string
    closing_id: string
    deposited_on: string
    amount_paise: string
    reference: string
    note: string | null
    recorded_by_name: string
    created_at: Date | string
  }>(sql`
    SELECT id, closing_id, deposited_on::text AS deposited_on, amount_paise, reference, note, recorded_by_name,
           created_at
      FROM bank_deposits WHERE closing_id = ANY(${sql.param(rows.map((r) => r.id))}::uuid[])
     ORDER BY deposited_on, created_at`)
  return rows.map((c): ApiDayClosing => {
    const totals = totalsOf(c)
    const mine = deposits
      .filter((d) => d.closing_id === c.id)
      .map((d): ApiBankDeposit => ({
        id: d.id,
        depositedOn: d.deposited_on,
        amountPaise: Number(d.amount_paise),
        reference: d.reference,
        note: d.note,
        recordedByName: d.recorded_by_name,
        recordedAt: new Date(d.created_at).toISOString(),
      }))
    return {
      id: c.id,
      date: c.closed_on,
      closedAt: new Date(c.closed_at).toISOString(),
      closedByName: c.closed_by_name,
      slipNo: c.slip_no,
      totals,
      toDepositPaise: totals.cashPaise + totals.instrumentsPaise,
      depositedPaise: mine.reduce((s, d) => s + d.amountPaise, 0),
      deposits: mine,
    }
  })
}

async function closingRowOn({ tx, schoolId }: SchoolScope, day: string): Promise<ClosingRow | null> {
  const { rows } = await tx.execute<ClosingRow>(
    sql`SELECT ${CLOSING_COLUMNS} FROM day_closings WHERE school_id = ${schoolId} AND closed_on = ${day}`,
  )
  return rows[0] ?? null
}

/** A day at the counter: its receipts, and its totals (the closing's, frozen, once closed). */
export async function readDayEnd(scope: SchoolScope, day: string, today: string): Promise<ApiDayEnd> {
  const receipts = await receiptsOn(scope, day)
  const row = await closingRowOn(scope, day)
  const [closing] = row ? await withDeposits(scope, [row]) : []
  return {
    date: day,
    open: day === today && !closing,
    closing: closing ?? null,
    totals: closing ? closing.totals : dayTotals(receipts),
    receipts,
  }
}

/**
 * Closes a counter day: today, or an earlier day nobody closed (its collections are over, so its totals can still be
 * frozen and its cash matched to a deposit). 409 when the day is already closed. Returns the day as closed.
 */
export async function closeDay(
  scope: SchoolScope,
  input: { actor: FeeActor; now: Date; date?: string },
): Promise<ApiDayEnd> {
  const { tx, schoolId } = scope
  const today = istDateOf(input.now)
  const day = input.date ?? today
  if (day > today) throw new AppError('bad_request', 'A day can’t be closed before it has started.')
  await lockCounterDay(scope, day, true)
  if (await closingRowOn(scope, day)) {
    throw new AppError('conflict', day === today ? 'Today’s counter is already closed.' : 'That day is already closed.')
  }
  const receipts = await receiptsOn(scope, day)
  // An earlier day is closed only when it took money: a mistyped date never leaves a permanent empty closing.
  if (day < today && !receipts.length) {
    throw new AppError('bad_request', 'No receipts were issued that day, so there is nothing to close.')
  }
  const totals = dayTotals(receipts)
  await tx.insert(dayClosings).values({
    id: uuidv7(input.now.getTime()),
    schoolId,
    closedOn: day,
    closedAt: input.now,
    closedBy: input.actor.userId,
    closedByName: input.actor.name,
    slipNo: slipNoOf(day),
    receiptCount: totals.count,
    totalPaise: totals.totalPaise,
    cashPaise: totals.cashPaise,
    cashCount: totals.cashCount,
    instrumentsPaise: totals.instrumentsPaise,
    instrumentCount: totals.instrumentCount,
    digitalPaise: totals.digitalPaise,
    onlinePaise: totals.onlinePaise,
    onlineCount: totals.onlineCount,
    byMode: totals.byMode.map((m) => ({ mode: m.mode, count: m.count, amountPaise: m.amountPaise })),
  })
  return readDayEnd(scope, day, today)
}

/** Closings newest first, before a day (exclusive), a page at a time. */
export async function listClosings(
  scope: SchoolScope,
  input: { before?: string; limit: number },
): Promise<ApiClosingsPage> {
  const { tx, schoolId } = scope
  const { rows } = await tx.execute<ClosingRow>(sql`
    SELECT ${CLOSING_COLUMNS} FROM day_closings
     WHERE school_id = ${schoolId} ${input.before ? sql`AND closed_on < ${input.before}` : sql``}
     ORDER BY closed_on DESC LIMIT ${input.limit + 1}`)
  const page = rows.slice(0, input.limit)
  return {
    closings: await withDeposits(scope, page),
    nextBefore: rows.length > input.limit ? page[page.length - 1]!.closed_on : null,
  }
}

/**
 * Records a bank deposit against a closing. The deposits of a closing never add up to more than it had to deposit
 * (cash and cheques/DDs), and a deposit can't be dated before the closing or after today. Serialised per closing.
 */
export async function recordDeposit(
  scope: SchoolScope,
  closingId: string,
  input: DepositBody & { actor: FeeActor; now: Date },
): Promise<{ before: ApiDayClosing; after: ApiDayClosing }> {
  const { tx, schoolId } = scope
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`fees.deposit:${schoolId}`}), hashtext(${closingId}))`)
  const { rows } = await tx.execute<ClosingRow>(
    sql`SELECT ${CLOSING_COLUMNS} FROM day_closings WHERE school_id = ${schoolId} AND id = ${closingId}`,
  )
  if (!rows[0]) throw new AppError('not_found', 'No such day closing.')
  const [before] = await withDeposits(scope, rows)
  const today = istDateOf(input.now)
  if (input.depositedOn < before!.date) {
    throw new AppError('bad_request', 'A deposit can’t be dated before the day it deposits.')
  }
  if (input.depositedOn > today) throw new AppError('bad_request', 'A deposit can’t be dated in the future.')
  const left = before!.toDepositPaise - before!.depositedPaise
  if (input.amountPaise > left) {
    throw new AppError(
      'bad_request',
      left > 0
        ? `Only ${rupeesOfPaise(left)} of this day is still to deposit.`
        : 'Everything this day collected in cash, cheques and DDs is already deposited.',
    )
  }
  await tx.insert(bankDeposits).values({
    id: uuidv7(input.now.getTime()),
    schoolId,
    closingId,
    depositedOn: input.depositedOn,
    amountPaise: input.amountPaise,
    reference: input.reference.trim(),
    note: input.note?.trim() || null,
    recordedBy: input.actor.userId,
    recordedByName: input.actor.name,
  })
  const [after] = await withDeposits(scope, rows)
  return { before: before!, after: after! }
}
