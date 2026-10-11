// Opening fee balances (Prompt 16; PRD CORE-4) as an import kind on Prompt 10's tooling: one ledger entry of type
// opening_balance per student, on their fee account for the current year. The rules are shared/opening-balance-rules.ts.
//
// The ledger is append-only, so this kind's undo never deletes: it writes a reversal for each entry the batch wrote
// (reason "Opening balance import undone"), and the batch is marked undone. Undo is allowed only while nothing depends
// on the batch: no other entry has been made on any of its accounts since the commit (a payment, a concession, a
// charge), and none of its entries has already been reversed. The accounts are locked (lockAccounts, the lock every
// ledger writer takes) before the check, so no entry can be added to them between the check and the reversals. Undone, the students have no live opening balance, so the same file can be checked and committed again.
import { sql } from 'drizzle-orm'
import type { ImportRowResult } from '@shared/import-rules'
import type { OpeningBalanceContext, OpeningBalanceRecord } from '@shared/opening-balance-rules'
import { ledgerEntries } from '../db/fees-schema'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { lockAccounts } from '../fees/accounts'
import { feeActor } from '../fees/setup'
import type { CreatedRecord } from './batches'
import { chunked } from './util'

/** The reason every reversal of an undone opening-balance import carries. */
export const UNDO_REASON = 'Opening balance import undone'

/** Every student with their fee account this year (if generated) and its live opening balance. */
export async function openingBalanceContext(scope: SchoolScope, today: string): Promise<OpeningBalanceContext> {
  const { tx } = scope
  const { rows: years } = await tx.execute<{ id: string; label: string }>(
    sql`SELECT id, label FROM academic_years WHERE id = (SELECT app_year_id()) ORDER BY starts_on DESC LIMIT 1`,
  )
  const year = years[0]
  if (!year) throw new AppError('conflict', 'Set up the current academic year before importing balances.')
  const { rows } = await tx.execute<{
    id: string
    admission_no: string
    name: string
    account_id: string | null
    amount_paise: string | null
    as_of: string | null
  }>(sql`
    SELECT s.id, s.admission_no, btrim(s.first_name || ' ' || coalesce(s.last_name, '')) AS name,
           a.id AS account_id, ob.amount_paise, ob.as_of
      FROM students s
      LEFT JOIN fee_accounts a ON a.student_id = s.id AND a.academic_year_id = ${year.id}
      LEFT JOIN LATERAL (
        SELECT e.amount_paise, e.effective_on::text AS as_of FROM ledger_entries e
         WHERE e.account_id = a.id AND e.entry_type = 'opening_balance'
           AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = e.id)
         ORDER BY e.created_at DESC LIMIT 1
      ) ob ON true`)
  return {
    today,
    yearLabel: year.label,
    students: rows.map((r) => ({
      id: r.id,
      admissionNo: r.admission_no,
      name: r.name,
      accountId: r.account_id,
      opening: r.amount_paise === null ? null : { amountPaise: Number(r.amount_paise), asOf: r.as_of! },
    })),
  }
}

/**
 * Writes one opening_balance entry per row, tagged with the batch. The caller holds the series lock and has re-checked
 * the rows in this transaction; a second live balance for a student can't slip in between.
 */
export async function commitOpeningBalances(
  scope: SchoolScope,
  rows: readonly ImportRowResult<OpeningBalanceRecord>[],
  options: {
    batchId: string
    committedBy: string
    committedByName: string | null
    nowMs: number
    onProgress?: (done: number, total: number) => Promise<void>
  },
): Promise<{ created: Record<string, number>; records: CreatedRecord[] }> {
  const { tx, schoolId } = scope
  const actor = await feeActor(scope, options.committedBy, options.committedByName)
  // The accounts, locked: a concurrent write to one of them waits for this commit.
  await lockAccounts(
    scope,
    rows.map((r) => r.record!.accountId),
  )
  const records: CreatedRecord[] = []
  const values = rows.map((row) => {
    const r = row.record!
    const id = uuidv7(options.nowMs)
    records.push({ rowNo: row.rowNo, table: 'ledger_entries', id })
    return {
      id,
      schoolId,
      accountId: r.accountId,
      entryType: 'opening_balance' as const,
      amountPaise: r.amountPaise,
      effectiveOn: r.asOf,
      description: r.amountPaise > 0 ? 'Opening balance brought forward' : 'Advance brought forward',
      note: r.note,
      importBatchId: options.batchId,
      createdBy: actor.userId,
      createdByName: actor.name,
    }
  })
  let done = 0
  for (const chunk of chunked(values, 1_000)) {
    await tx.insert(ledgerEntries).values(chunk)
    done += chunk.length
    await options.onProgress?.(done, values.length)
  }
  return { created: { opening_balances: values.length }, records }
}

interface BatchEntry {
  id: string
  accountId: string
  amountPaise: number
  description: string
  reversed: boolean
}

async function batchEntries({ tx }: SchoolScope, entryIds: readonly string[]): Promise<BatchEntry[]> {
  if (!entryIds.length) return []
  const { rows } = await tx.execute<{
    id: string
    account_id: string
    amount_paise: string
    description: string
    reversed: boolean
  }>(sql`
    SELECT e.id, e.account_id, e.amount_paise, e.description,
           EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reverses_entry_id = e.id) AS reversed
      FROM ledger_entries e WHERE e.id = ANY(${sql.param([...entryIds])}::uuid[])`)
  return rows.map((r) => ({
    id: r.id,
    accountId: r.account_id,
    amountPaise: Number(r.amount_paise),
    description: r.description,
    reversed: r.reversed,
  }))
}

/**
 * Why the batch can't be undone (empty when it can). "Since the import" is by entry_no, the order entries went in
 * (assigned at insert), not by timestamps: a writer whose transaction began before the commit but waited for the
 * account lock still counts as after it.
 */
export async function openingUndoBlockers(scope: SchoolScope, entryIds: readonly string[]): Promise<string[]> {
  const { tx } = scope
  const entries = await batchEntries(scope, entryIds)
  const reasons: string[] = []
  if (entries.length !== entryIds.length) reasons.push('Some of this import’s ledger entries are missing.')
  const reversed = entries.filter((e) => e.reversed).length
  if (reversed) {
    reasons.push(`${reversed} ${reversed === 1 ? 'balance has' : 'balances have'} already been reversed.`)
  }
  const accounts = [...new Set(entries.map((e) => e.accountId))]
  if (accounts.length) {
    const { rows } = await tx.execute<{ n: number }>(sql`
      SELECT count(DISTINCT e.account_id)::int AS n FROM ledger_entries e
       WHERE e.account_id = ANY(${sql.param(accounts)}::uuid[])
         AND NOT (e.id = ANY(${sql.param([...entryIds])}::uuid[]))
         AND e.entry_no > (SELECT max(b.entry_no) FROM ledger_entries b WHERE b.id = ANY(${sql.param([...entryIds])}::uuid[]))`)
    const n = rows[0]?.n ?? 0
    if (n) {
      reasons.push(
        `${n} ${n === 1 ? 'student’s fee account has' : 'students’ fee accounts have'} had entries since the import (a payment, a concession or a charge).`,
      )
    }
  }
  return reasons
}

/**
 * Reverses every entry the batch wrote (the ledger keeps both), after locking the accounts and checking nothing
 * depends on the batch. Throws 409 with the reasons otherwise.
 */
export async function undoOpeningBalances(
  scope: SchoolScope,
  input: {
    batchId: string
    entryIds: readonly string[]
    undoneBy: string
    undoneByName: string | null
    today: string
    nowMs: number
  },
): Promise<{ reversed: number }> {
  const { tx, schoolId } = scope
  const first = await batchEntries(scope, input.entryIds)
  const accounts = [...new Set(first.map((e) => e.accountId))]
  await lockAccounts(scope, accounts)
  const reasons = await openingUndoBlockers(scope, input.entryIds)
  if (reasons.length) {
    throw new AppError('conflict', `This import can’t be undone: ${reasons.join(' ')}`, { details: { reasons } })
  }
  const actor = await feeActor(scope, input.undoneBy, input.undoneByName)
  const entries = await batchEntries(scope, input.entryIds)
  for (const chunk of chunked(entries, 1_000)) {
    await tx.insert(ledgerEntries).values(
      chunk.map((e) => ({
        id: uuidv7(input.nowMs),
        schoolId,
        accountId: e.accountId,
        entryType: 'reversal' as const,
        amountPaise: -e.amountPaise,
        effectiveOn: input.today,
        description: `Reversal: ${e.description}`.slice(0, 200),
        reversesEntryId: e.id,
        reversedAmountPaise: e.amountPaise,
        reversedEntryType: 'opening_balance' as const,
        reason: UNDO_REASON,
        importBatchId: input.batchId,
        createdBy: actor.userId,
        createdByName: actor.name,
      })),
    )
  }
  return { reversed: entries.length }
}
