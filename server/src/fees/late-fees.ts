// Late fees (Prompt 18; PRD FEE-6): the school's rule (a versioned setting) and the daily job that applies it.
//
// The rule (late_fee_rules, versioned per year): a fixed amount or a percentage of what is still owed on the
// instalment, per day or per week, after grace days, up to a cap per instalment, on or off. A change is the next
// version (409 when it was made on an older one), effective from the day it was made.
//
// runLateFees, for one school, in the caller's one transaction (the daily job runs it for every school with an active
// rule, src/fees/late-fee-job.ts; finance staff can run it for their school now, the same thing):
//   1. one run per school at a time (an advisory lock);
//   2. the rule's latest version this year (none, or off: nothing to do);
//   3. the school's closed days: its holidays (the one holiday list, 0008: attendance and the calendar read it too) and
//      Sundays;
//   4. the account of every student still at the school, its ledger read back as of today (allocateLedger), and the late fees it asks for
//      (shared/fee-adjustments.ts lateFeeCharges): only what is still owed today, never a holiday, never a period
//      already charged (waived ones included), never past the cap, never for days before money was last taken back from
//      the account (a refund, a cancelled receipt: an instalment that stood paid is late from the day after);
//   5. the accounts that get one are locked (lockAccounts) and read again, so a payment taken meanwhile is counted, at
//      most MAX_ACCOUNTS_PER_RUN of them per transaction (each holds an advisory lock until commit): the caller runs it
//      again for the rest it found, a slice at a time, each in a new transaction (runLateFeesInChunks);
//   6. one 'late_fee' entry per instalment and period. The ledger's unique key on (account, instalment, period) is the
//      last guard: a second run the same day, at the same moment or later, charges nothing. A change of rule (per day
//      ↔ per week, other grace days) never charges days an earlier charge already covers.
// The day is always the school's IST date from the injected clock.
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { addDays, lateFeeCharges, type ChargedLateFee, type LateFeeRuleTerms } from '@shared/fee-adjustments'
import type { ApiLateFeeRule, ApiLateFeeRun, LateFeeRuleBody } from '@shared/fee-concessions'
import { allocateLedger, FeeRuleError, rupeesOfPaise, type PlanInstalment } from '@shared/fee-ledger'
import { auditLog, students } from '../db/core-schema'
import { feeAccounts, lateFeeRules, ledgerEntries } from '../db/fees-schema'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { lockSeries } from '../people/common'
import { ledgerLine, lockAccounts, paymentsOfRefunds } from './accounts'
import type { FeeActor } from './setup'
import { yearOrThrow } from './concessions'

type RuleRow = typeof lateFeeRules.$inferSelect

export const ruleView = (r: RuleRow): ApiLateFeeRule => ({
  id: r.id,
  version: r.version,
  kind: r.kind,
  amountPaise: r.amountPaise,
  percentBp: r.percentBp,
  per: r.per,
  graceDays: r.graceDays,
  capPaise: r.capPaise,
  active: r.active,
  effectiveFrom: r.effectiveFrom,
  createdByName: r.createdByName,
  createdAt: r.createdAt.toISOString(),
})

async function latestRule({ tx }: SchoolScope, yearId: string): Promise<RuleRow | null> {
  const [row] = await tx
    .select()
    .from(lateFeeRules)
    .where(eq(lateFeeRules.academicYearId, yearId))
    .orderBy(desc(lateFeeRules.version))
    .limit(1)
  return row ?? null
}

/** The school's late-fee rule this year (its latest version); null when it has none. */
export async function readLateFeeRule(scope: SchoolScope): Promise<ApiLateFeeRule | null> {
  const year = await yearOrThrow(scope)
  const rule = await latestRule(scope, year.id)
  return rule ? ruleView(rule) : null
}

/** Writes the rule's next version (see the file header). */
export async function writeLateFeeRule(
  scope: SchoolScope,
  input: { body: LateFeeRuleBody; actor: FeeActor; today: string; now: Date },
): Promise<{ before: ApiLateFeeRule | null; after: ApiLateFeeRule }> {
  const { tx, schoolId } = scope
  const { body } = input
  const year = await yearOrThrow(scope)
  if (body.kind === 'fixed' && (!body.amountPaise || body.percentBp !== undefined)) {
    throw new AppError('bad_request', 'A fixed late fee needs its amount (and no percentage).')
  }
  if (body.kind === 'percent' && (!body.percentBp || body.amountPaise !== undefined)) {
    throw new AppError('bad_request', 'A percentage late fee needs its percentage (and no fixed amount).')
  }
  await lockSeries(scope, 'fees.late-fee-rule')
  const current = await latestRule(scope, year.id)
  if ((current?.version ?? null) !== body.baseVersion) {
    throw new AppError(
      'conflict',
      current
        ? `The late-fee rule was changed by ${current.createdByName} (version ${current.version}). Reload and try again.`
        : 'There is no late-fee rule yet: send baseVersion null.',
    )
  }
  const row: RuleRow = {
    id: uuidv7(input.now.getTime()),
    schoolId,
    academicYearId: year.id,
    version: (current?.version ?? 0) + 1,
    kind: body.kind,
    amountPaise: body.kind === 'fixed' ? body.amountPaise! : null,
    percentBp: body.kind === 'percent' ? body.percentBp! : null,
    per: body.per,
    graceDays: body.graceDays,
    capPaise: body.capPaise ?? null,
    active: body.active,
    effectiveFrom: input.today,
    createdBy: input.actor.userId,
    createdByName: input.actor.name,
    createdAt: input.now,
  }
  await tx.insert(lateFeeRules).values(row)
  return { before: current ? ruleView(current) : null, after: ruleView(row) }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** "23 Sep" */
const dayMonth = (iso: string) => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}`

const isSunday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay() === 0

/**
 * The days the school is closed, as a lookup: its holidays (the one holiday list: holidays, 0008) and Sundays (closed
 * everywhere else too: messaging hours, PTMs, the timetable), when nobody could have paid at the counter.
 */
async function holidayLookup({ tx }: SchoolScope): Promise<(iso: string) => boolean> {
  const { rows } = await tx.execute<{ starts_on: string; ends_on: string }>(
    sql`SELECT starts_on::text AS starts_on, ends_on::text AS ends_on FROM holidays`,
  )
  return (iso) => isSunday(iso) || rows.some((h) => h.starts_on <= iso && iso <= h.ends_on)
}

type AccountRow = { id: string; structureId: string }

/** Accounts locked and charged per transaction (each lock is held until commit). */
export const MAX_ACCOUNTS_PER_RUN = 200

/** The late fees each account asks for today, from its ledger as it stands. */
async function chargesFor(
  scope: SchoolScope,
  accounts: readonly AccountRow[],
  plans: ReadonlyMap<string, PlanInstalment[]>,
  terms: LateFeeRuleTerms,
  today: string,
  isHoliday: (iso: string) => boolean,
  daysOfRule: ReadonlyMap<string, number>,
) {
  if (!accounts.length) return []
  const { tx } = scope
  const entries = await tx
    .select()
    .from(ledgerEntries)
    .where(
      inArray(
        ledgerEntries.accountId,
        accounts.map((a) => a.id),
      ),
    )
    // The order entries went in: same-day credits apply in it.
    .orderBy(asc(ledgerEntries.entryNo))
  const byAccount = new Map<string, (typeof ledgerEntries.$inferSelect)[]>()
  for (const e of entries) {
    const list = byAccount.get(e.accountId)
    if (list) list.push(e)
    else byAccount.set(e.accountId, [e])
  }
  const line = ledgerLine(
    entries.some((e) => e.refundId)
      ? await paymentsOfRefunds(
          scope,
          accounts.map((a) => a.id),
        )
      : new Map<string, string>(),
  )
  return accounts.flatMap((account) => {
    const mine = byAccount.get(account.id) ?? []
    const plan = plans.get(account.structureId) ?? []
    let reading
    try {
      reading = allocateLedger(plan, mine.map(line), today)
    } catch (error) {
      // An account that can't be read is left alone (and reported) rather than stopping the school's run.
      if (error instanceof FeeRuleError) return [{ account, charges: [], unreadable: true }]
      throw error
    }
    const reversed = new Set(mine.flatMap((e) => (e.reversesEntryId ? [e.reversesEntryId] : [])))
    const charged: ChargedLateFee[] = mine
      .filter((e) => e.entryType === 'late_fee')
      .map((e) => ({
        instalmentId: e.instalmentId!,
        period: e.lateFeePeriod!,
        amountPaise: e.amountPaise,
        reversed: reversed.has(e.id),
        days: daysOfRule.get(e.lateFeeRuleId ?? '') ?? 1,
      }))
    // Money taken back (a refund given, a receipt cancelled) may have opened again an instalment that stood paid: it is
    // late from the day after, never for the days before (no backlog of back-dated late fees in one night).
    let takenBackOn = ''
    for (const e of mine) {
      const takesBack =
        (e.entryType === 'refund' && !reversed.has(e.id)) ||
        (e.entryType === 'reversal' &&
          (e.reversedEntryType === 'payment' ||
            e.reversedEntryType === 'imported_payment' ||
            // An advance brought forward that was undone (the import's undo): a credit taken back too.
            (e.reversedEntryType === 'opening_balance' && e.amountPaise > 0)))
      if (takesBack && e.effectiveOn > takenBackOn) takenBackOn = e.effectiveOn
    }
    const notBefore = takenBackOn ? addDays(takenBackOn, 1) : null
    const owed = reading.instalments
      .filter((i) => i.kind === 'instalment' && i.id !== null)
      .map((i) => ({ id: i.id!, name: i.name, dueDate: i.dueDate, remainingPaise: i.remainingPaise, notBefore }))
    return [{ account, charges: lateFeeCharges(terms, owed, charged, today, isHoliday), unreadable: false }]
  })
}

/** Today's late fees for the scope's school (see the file header). */
export async function runLateFees(
  scope: SchoolScope,
  input: {
    today: string
    actor: FeeActor
    now: Date
    maxAccounts?: number
    /** Only these accounts (a later chunk of a run that already found them): no school-wide look first. */
    accountIds?: readonly string[]
  },
): Promise<ApiLateFeeRun & { unreadable: number; more: boolean; rest: string[] }> {
  const { tx, schoolId } = scope
  const maxAccounts = input.maxAccounts ?? MAX_ACCOUNTS_PER_RUN
  const nothing = (skipped: ApiLateFeeRun['skipped']) => ({
    date: input.today,
    charged: 0,
    amountPaise: 0,
    accounts: 0,
    skipped,
    unreadable: 0,
    more: false,
    rest: [] as string[],
  })
  await lockSeries(scope, 'fees.late-fees')
  const year = await yearOrThrow(scope)
  const rule = await latestRule(scope, year.id)
  if (!rule) return nothing('no_rule')
  if (!rule.active) return nothing('inactive')
  const terms: LateFeeRuleTerms = {
    kind: rule.kind,
    amountPaise: rule.amountPaise,
    percentBp: rule.percentBp,
    per: rule.per,
    graceDays: rule.graceDays,
    capPaise: rule.capPaise,
    effectiveFrom: rule.effectiveFrom,
  }
  const isHoliday = await holidayLookup(scope)
  // Every version's period length, so a period charged under an earlier version is known for the days it covered.
  const versions = await tx
    .select({ id: lateFeeRules.id, per: lateFeeRules.per })
    .from(lateFeeRules)
    .where(eq(lateFeeRules.academicYearId, year.id))
  const daysOfRule = new Map(versions.map((v) => [v.id, v.per === 'week' ? 7 : 1]))
  // Students still at the school: one who has left (withdrawn, graduated) gets no more late fees on what they owe.
  const accounts: AccountRow[] = await tx
    .select({ id: feeAccounts.id, structureId: feeAccounts.structureId })
    .from(feeAccounts)
    .innerJoin(students, eq(students.id, feeAccounts.studentId))
    .where(and(eq(feeAccounts.academicYearId, year.id), eq(students.status, 'active')))
  const { rows: planRows } = await tx.execute<{
    id: string
    structure_id: string
    seq: number
    name: string
    due_date: string
  }>(sql`
    SELECT i.id, i.structure_id, i.seq, i.name, i.due_date::text AS due_date FROM instalments i
     WHERE i.structure_id IN (SELECT DISTINCT structure_id FROM fee_accounts WHERE academic_year_id = ${year.id})
     ORDER BY i.structure_id, i.seq`)
  const plans = new Map<string, PlanInstalment[]>()
  for (const p of planRows) {
    plans.set(p.structure_id, [
      ...(plans.get(p.structure_id) ?? []),
      { id: p.id, seq: p.seq, name: p.name, dueDate: p.due_date },
    ])
  }
  // A first look without locks; then only the accounts that get a fee are locked and read again.
  const wanted = input.accountIds ? new Set(input.accountIds) : null
  let all: AccountRow[]
  let unreadable = 0
  if (wanted) {
    all = accounts.filter((a) => wanted.has(a.id))
  } else {
    const first = await chargesFor(scope, accounts, plans, terms, input.today, isHoliday, daysOfRule)
    unreadable = first.filter((x) => x.unreadable).length
    all = first.filter((x) => x.charges.length).map((x) => x.account)
  }
  if (!all.length) return { ...nothing(null), unreadable }
  const candidates = all.slice(0, maxAccounts)
  await lockAccounts(
    scope,
    candidates.map((a) => a.id),
  )
  const settled = await chargesFor(scope, candidates, plans, terms, input.today, isHoliday, daysOfRule)
  const nameOf = new Map(planRows.map((p) => [p.id, p.name]))
  const rows = settled.flatMap(({ account, charges }) =>
    charges.map((c) => ({
      id: uuidv7(input.now.getTime()),
      schoolId,
      accountId: account.id,
      entryType: 'late_fee' as const,
      amountPaise: c.amountPaise,
      instalmentId: c.instalmentId,
      structureId: account.structureId,
      lateFeeRuleId: rule.id,
      lateFeePeriod: c.period,
      effectiveOn: c.effectiveOn,
      description:
        `Late fee · ${nameOf.get(c.instalmentId) ?? 'Instalment'} (${rule.per === 'day' ? dayMonth(c.period) : `week from ${dayMonth(c.period)}`})`.slice(
          0,
          200,
        ),
      createdBy: input.actor.userId,
      createdByName: input.actor.name,
    })),
  )
  let inserted: { accountId: string; amountPaise: number }[] = []
  for (let i = 0; i < rows.length; i += 500) {
    // The unique key (account, instalment, period) is the last guard against a second charge.
    inserted = inserted.concat(
      await tx
        .insert(ledgerEntries)
        .values(rows.slice(i, i + 500))
        .onConflictDoNothing()
        .returning({ accountId: ledgerEntries.accountId, amountPaise: ledgerEntries.amountPaise }),
    )
  }
  return {
    date: input.today,
    charged: inserted.length,
    amountPaise: inserted.reduce((s, e) => s + e.amountPaise, 0),
    accounts: new Set(inserted.map((e) => e.accountId)).size,
    skipped: null,
    unreadable,
    more: all.length > candidates.length,
    // The accounts left for later chunks (found by this run's school-wide look; never read again for that).
    rest: all.slice(maxAccounts).map((a) => a.id),
  }
}

/**
 * Runs runLateFees for one school until no account is left to charge, each chunk of accounts in its own transaction
 * (`each` runs in it after the chunk: the caller's audit entry). Returns the run's totals. Bounded: a chunk that
 * charged nothing (everything it found was paid meanwhile) ends the run; the next run picks up anything left.
 */
export async function runLateFeesInChunks(
  transaction: <T>(fn: (scope: SchoolScope) => Promise<T>) => Promise<T>,
  input: { today: string; actor: FeeActor; now: Date; maxAccounts?: number },
  each: (scope: SchoolScope, run: ApiLateFeeRun) => Promise<void> = async () => {},
): Promise<ApiLateFeeRun & { unreadable: number }> {
  const total = {
    date: input.today,
    charged: 0,
    amountPaise: 0,
    accounts: 0,
    skipped: null,
    unreadable: 0,
  } as ApiLateFeeRun & {
    unreadable: number
  }
  const size = input.maxAccounts ?? MAX_ACCOUNTS_PER_RUN
  const chunk = (accountIds?: string[]) =>
    transaction(async (scope) => {
      const result = await runLateFees(scope, { ...input, ...(accountIds ? { accountIds } : {}) })
      if (result.charged) await each(scope, result)
      return result
    })
  // The first chunk looks across the school once; the rest work through the accounts it found, a slice each.
  const first = await chunk()
  const runs = [first]
  for (let i = 0; i < first.rest.length; i += size) runs.push(await chunk(first.rest.slice(i, i + size)))
  for (const run of runs) {
    total.charged += run.charged
    total.amountPaise += run.amountPaise
    total.accounts += run.accounts
  }
  total.unreadable = first.unreadable
  total.skipped = first.skipped
  return total
}

/** The audit entry of a run nobody signed in for (the daily job): actor 'system'. */
export async function auditJobRun(scope: SchoolScope, run: ApiLateFeeRun): Promise<void> {
  await scope.tx.insert(auditLog).values({
    id: uuidv7(),
    schoolId: scope.schoolId,
    actorType: 'system',
    actorId: null,
    action: 'late_fees.charge',
    entityType: 'ledger_entries',
    entityKey: `late-fees:${run.date}`,
    before: null,
    after: { date: run.date, charged: run.charged, students: run.accounts, amount: rupeesOfPaise(run.amountPaise) },
  })
}
