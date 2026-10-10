// Concessions (Prompt 18; PRD FEE-6): requests and their approval, the rule switches, and the register. Every function
// takes a SchoolScope (one transaction, one school); the routes audit in the same transaction.
//
// - A request names a student's account this year, the rule (its latest version) and why. Percentage and fixed rules
//   work the amount out from the account (shared/fee-ledger.ts percentConcession); a discretionary rule takes the amount
//   asked for. The sibling rule is applied when accounts are generated and is never requested; a paused rule can't be
//   requested. The request's Idempotency-Key is kept on the row, so a retry after the key store forgot it still finds it.
// - Deciding is Finance approve, once per request (a unique key; checked again under the account's lock). Approving
//   takes the amount off the unpaid instalments, latest first (shared/fee-adjustments.ts allocateConcession), as one
//   concession entry per instalment naming the rule and the request, under lockAccounts: never more than is unpaid when
//   the entries go in (what came off is the decision's applied amount).
// - A rule's switch writes the rule's next version (concession_rules is versioned per year; accounts keep the version
//   they got). Pausing stops new requests; pending ones can still be decided. The sibling rule's switch decides whether
//   accounts generated from now on get it.
import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { allocateConcession } from '@shared/fee-adjustments'
import type {
  ApiFeeStudent,
  ApiConcessionRegisterRow,
  ApiConcessionRequest,
  ApiConcessionRule,
  ApiConcessions,
} from '@shared/fee-concessions'
import { accountHeads, FeeRuleError, percentConcession } from '@shared/fee-ledger'
import { concessionDecisions, concessionRequests, concessionRules, feeAccounts, ledgerEntries } from '../db/fees-schema'
import type { SchoolScope } from '../db/school-scope'
import { istDateOf } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { lockSeries } from '../people/common'
import { accountReading, lockAccounts, structureById } from './accounts'
import { feeYear, type FeeActor, type FeeYear } from './setup'
import { feeStudents, unknownStudent } from './students'

type RuleRow = typeof concessionRules.$inferSelect

export async function yearOrThrow(scope: SchoolScope): Promise<FeeYear> {
  const year = await feeYear(scope)
  if (!year) throw new AppError('not_found', 'Set up the current year first.')
  return year
}

/** Every rule's latest version this year, by key, in the order the rules were first made (a switch never moves one). */
async function latestRules({ tx }: SchoolScope, yearId: string): Promise<Map<string, RuleRow>> {
  const rows = await tx
    .select()
    .from(concessionRules)
    .where(eq(concessionRules.academicYearId, yearId))
    .orderBy(asc(concessionRules.ruleKey), desc(concessionRules.version))
  const latest = new Map<string, RuleRow>()
  const first = new Map<string, RuleRow>()
  for (const r of rows) {
    if (!latest.has(r.ruleKey)) latest.set(r.ruleKey, r)
    first.set(r.ruleKey, r)
  }
  const order = [...first.values()].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  )
  return new Map(order.map((r) => [r.ruleKey, latest.get(r.ruleKey)!]))
}

const ruleView = (r: RuleRow, students: number): ApiConcessionRule => ({
  key: r.ruleKey,
  versionId: r.id,
  version: r.version,
  name: r.name,
  kind: r.kind,
  percentBp: r.percentBp,
  amountPaise: r.amountPaise,
  capPaise: r.capPaise,
  appliesTo: r.appliesTo,
  automatic: r.automatic,
  eligibility: r.eligibility,
  approverRole: r.approverRole,
  active: r.active,
  students,
})

type RequestRow = {
  id: string
  account_id: string
  year_id: string
  student_id: string
  rule_key: string
  rule_name: string
  amount_paise: string
  reason: string
  requested_by_name: string
  requested_on: string
  decision: 'approved' | 'rejected' | null
  applied_paise: string | null
  note: string | null
  decided_on: string | null
  decided_at: Date | string | null
  decided_by_name: string | null
}

/** Requests of a year (null: any year, for one request by id). */
async function requestRows(
  { tx }: SchoolScope,
  yearId: string | null,
  where: ReturnType<typeof sql>,
): Promise<RequestRow[]> {
  const { rows } = await tx.execute<RequestRow>(sql`
    SELECT q.id, q.account_id, a.academic_year_id AS year_id, a.student_id, r.rule_key, r.name AS rule_name, q.amount_paise, q.reason,
           q.requested_by_name, q.requested_on::text AS requested_on,
           d.decision, d.applied_paise, d.note, d.decided_on::text AS decided_on, d.decided_at, d.decided_by_name
      FROM concession_requests q
      JOIN fee_accounts a ON a.id = q.account_id
      JOIN concession_rules r ON r.id = q.rule_id
      LEFT JOIN concession_decisions d ON d.request_id = q.id
     WHERE (${yearId}::uuid IS NULL OR a.academic_year_id = ${yearId}::uuid) AND ${where}
     ORDER BY (d.id IS NULL) DESC, coalesce(d.decided_at, q.requested_at) DESC, q.id`)
  return rows
}

async function toRequests(scope: SchoolScope, rows: RequestRow[]): Promise<ApiConcessionRequest[]> {
  // Each student as they were in the request's year.
  const students = new Map<string, ApiFeeStudent>()
  for (const yearId of new Set(rows.map((r) => r.year_id))) {
    const ids = rows.filter((r) => r.year_id === yearId).map((r) => r.student_id)
    for (const [id, student] of await feeStudents(scope, ids, yearId)) students.set(id, student)
  }
  const view = rows.map((r): ApiConcessionRequest => ({
    id: r.id,
    student: students.get(r.student_id) ?? unknownStudent(r.student_id),
    ruleKey: r.rule_key,
    ruleName: r.rule_name,
    amountPaise: Number(r.amount_paise),
    reason: r.reason,
    requestedByName: r.requested_by_name,
    requestedOn: r.requested_on,
    status: r.decision ?? 'pending',
    decision: r.decision
      ? {
          byName: r.decided_by_name ?? '',
          on: r.decided_on ?? '',
          at: new Date(r.decided_at!).toISOString(),
          note: r.note,
          appliedPaise: r.applied_paise === null ? null : Number(r.applied_paise),
        }
      : null,
  }))
  // Pending first, the oldest first (a queue); then the decided ones, the newest first.
  const pending = view.filter((r) => r.status === 'pending').reverse()
  return [...pending, ...view.filter((r) => r.status !== 'pending')]
}

/** One request (of any year: one asked for last year can still be decided), as the queue shows it; null when none. */
export async function readRequest(scope: SchoolScope, id: string): Promise<ApiConcessionRequest | null> {
  const [row] = await toRequests(scope, await requestRows(scope, null, sql`q.id = ${id}`))
  return row ?? null
}

/**
 * The register: every concession standing on an account this year, one row per student and rule (concession entries
 * that aren't reversed, net), with who approved it: the request's decision, or, for one made with the account (the
 * sibling rule, the concessions approved when the year opened), whoever generated the account.
 */
async function register(scope: SchoolScope, yearId: string): Promise<ApiConcessionRegisterRow[]> {
  const { rows } = await scope.tx.execute<{
    account_id: string
    student_id: string
    rule_key: string
    name: string
    amount_paise: string
    approved_by_name: string
    approved_on: string
  }>(sql`
    SELECT e.account_id, a.student_id, r.rule_key, max(r.name) AS name, -sum(e.amount_paise) AS amount_paise,
           coalesce(max(d.decided_by_name), max(e.created_by_name)) AS approved_by_name,
           coalesce(max(d.decided_on), min(e.effective_on))::text AS approved_on
      FROM ledger_entries e
      JOIN fee_accounts a ON a.id = e.account_id
      JOIN concession_rules r ON r.id = e.concession_rule_id
      LEFT JOIN concession_decisions d ON d.request_id = e.concession_request_id
     WHERE a.academic_year_id = ${yearId} AND e.entry_type = 'concession'
       AND NOT EXISTS (SELECT 1 FROM ledger_entries x WHERE x.reverses_entry_id = e.id)
     GROUP BY e.account_id, a.student_id, r.rule_key
    HAVING sum(e.amount_paise) < 0`)
  const students = await feeStudents(
    scope,
    rows.map((r) => r.student_id),
    yearId,
  )
  return rows
    .map((r): ApiConcessionRegisterRow => ({
      id: `${r.account_id}:${r.rule_key}`,
      student: students.get(r.student_id) ?? unknownStudent(r.student_id),
      ruleKey: r.rule_key,
      name: r.name,
      amountPaise: Number(r.amount_paise),
      approvedByName: r.approved_by_name,
      approvedOn: r.approved_on,
    }))
    .sort((a, b) => b.approvedOn.localeCompare(a.approvedOn) || a.student.name.localeCompare(b.student.name))
}

/** The Concessions tab: the rules, the queue and the register, this year. */
export async function readConcessions(scope: SchoolScope): Promise<ApiConcessions> {
  const year = await yearOrThrow(scope)
  const rules = await latestRules(scope, year.id)
  const reg = await register(scope, year.id)
  const count = new Map<string, number>()
  for (const row of reg) count.set(row.ruleKey, (count.get(row.ruleKey) ?? 0) + 1)
  return {
    year: { id: year.id, label: year.label },
    rules: [...rules.values()].map((r) => ruleView(r, count.get(r.ruleKey) ?? 0)),
    requests: await toRequests(scope, await requestRows(scope, year.id, sql`true`)),
    register: reg,
  }
}

export interface RequestInput {
  studentId: string
  ruleKey: string
  amountPaise?: number
  reason: string
  actor: FeeActor
  idempotencyKey: string | null
  now: Date
}

/** The account of a student this year, or 404. */
async function accountOf(scope: SchoolScope, studentId: string, yearId: string) {
  const [account] = await scope.tx
    .select()
    .from(feeAccounts)
    .where(and(eq(feeAccounts.studentId, studentId), eq(feeAccounts.academicYearId, yearId)))
  if (!account) throw new AppError('not_found', 'This student has no fee account this year.')
  return account
}

/** Asks for a concession (see the file header). Returns the request and whether it was already made under this key. */
export async function requestConcession(
  scope: SchoolScope,
  input: RequestInput,
): Promise<{ request: ApiConcessionRequest; replayed: boolean }> {
  const { tx, schoolId } = scope
  const year = await yearOrThrow(scope)
  const reason = input.reason.trim()
  if (input.idempotencyKey) {
    const [earlier] = await tx
      .select()
      .from(concessionRequests)
      .where(eq(concessionRequests.idempotencyKey, input.idempotencyKey))
    if (earlier) {
      const view = await readRequest(scope, earlier.id)
      if (
        !view ||
        view.student.id !== input.studentId ||
        view.ruleKey !== input.ruleKey ||
        earlier.reason !== reason ||
        (input.amountPaise !== undefined && earlier.amountPaise !== input.amountPaise)
      ) {
        throw new AppError('idempotency_key_reused', 'This Idempotency-Key was already used for a different request.')
      }
      return { request: view, replayed: true }
    }
  }
  if (reason.length < 5) throw new AppError('bad_request', 'Say why the concession is asked for.')
  const account = await accountOf(scope, input.studentId, year.id)
  const rule = (await latestRules(scope, year.id)).get(input.ruleKey)
  if (!rule) throw new AppError('not_found', 'No such concession rule this year.')
  if (rule.automatic) {
    throw new AppError('conflict', `${rule.name} is applied when fee accounts are generated; it isn't requested.`)
  }
  if (!rule.active) throw new AppError('conflict', `${rule.name} is paused: no new requests can be raised.`)
  let amount: number
  if (rule.kind === 'discretionary') {
    if (!input.amountPaise) throw new AppError('bad_request', `Enter the amount asked for under ${rule.name}.`)
    amount = input.amountPaise
  } else {
    if (input.amountPaise !== undefined) {
      throw new AppError('bad_request', `${rule.name} works out its own amount; don't send one.`)
    }
    if (rule.kind === 'fixed') amount = rule.amountPaise!
    else {
      const { rows } = await tx.execute<{ class_id: string }>(
        sql`SELECT class_id FROM fee_structures WHERE id = ${account.structureId}`,
      )
      const structure = await structureById(scope, account.structureId, rows[0]!.class_id, year.id)
      amount = percentConcession(
        { percentBp: rule.percentBp!, capPaise: rule.capPaise, appliesTo: rule.appliesTo },
        accountHeads(structure.heads, account.transportPaise),
      )
    }
    if (amount <= 0) throw new AppError('conflict', `${rule.name} comes to nothing on this account.`)
  }
  // Under the account's lock: no second request for the same rule slips in beside this one.
  await lockAccounts(scope, [account.id])
  const { rows: clash } = await tx.execute<{ pending: boolean }>(sql`
    SELECT (d.id IS NULL) AS pending
      FROM concession_requests q JOIN concession_rules r ON r.id = q.rule_id
      LEFT JOIN concession_decisions d ON d.request_id = q.id
     WHERE q.account_id = ${account.id} AND r.rule_key = ${rule.ruleKey}
       AND (d.id IS NULL OR d.decision = 'approved')
     LIMIT 1`)
  // Or one standing on the account without a request (made with the account: the concessions approved when the year
  // opened).
  const { rows: standing } = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM ledger_entries e JOIN concession_rules r ON r.id = e.concession_rule_id
     WHERE e.account_id = ${account.id} AND e.entry_type = 'concession' AND r.rule_key = ${rule.ruleKey}
       AND NOT EXISTS (SELECT 1 FROM ledger_entries x WHERE x.reverses_entry_id = e.id)`)
  if (clash[0] || standing[0]!.n > 0) {
    throw new AppError(
      'conflict',
      clash[0]?.pending
        ? `A ${rule.name} request for this student is already waiting for approval.`
        : `This student already has ${rule.name} this year.`,
    )
  }
  const id = uuidv7(input.now.getTime())
  await tx.insert(concessionRequests).values({
    id,
    schoolId,
    accountId: account.id,
    ruleId: rule.id,
    amountPaise: amount,
    reason,
    requestedOn: istDateOf(input.now),
    requestedAt: input.now,
    requestedBy: input.actor.userId,
    requestedByName: input.actor.name,
    idempotencyKey: input.idempotencyKey,
  })
  return { request: (await readRequest(scope, id))!, replayed: false }
}

export interface DecideInput {
  requestId: string
  decision: 'approved' | 'rejected'
  note?: string | null
  actor: FeeActor
  now: Date
}

/** Approves or rejects a request (see the file header). 404 for no such request, 409 when it is already decided. */
export async function decideConcession(
  scope: SchoolScope,
  input: DecideInput,
): Promise<{ before: ApiConcessionRequest; after: ApiConcessionRequest }> {
  const { tx, schoolId } = scope
  const [request] = await tx.select().from(concessionRequests).where(eq(concessionRequests.id, input.requestId))
  const before = request ? await readRequest(scope, request.id) : null
  if (!request || !before) throw new AppError('not_found', 'No such concession request.')
  await lockAccounts(scope, [request.accountId])
  // Under the account's lock: a decision that committed meanwhile is seen here (the unique key is the last guard).
  const [done] = await tx
    .select({ decision: concessionDecisions.decision, by: concessionDecisions.decidedByName })
    .from(concessionDecisions)
    .where(eq(concessionDecisions.requestId, request.id))
  if (done) throw new AppError('conflict', `This request was already ${done.decision} by ${done.by}.`)
  const today = istDateOf(input.now)
  const note = input.note?.trim() || null
  const decision = {
    id: uuidv7(input.now.getTime()),
    schoolId,
    requestId: request.id,
    decision: input.decision,
    note,
    decidedOn: today,
    decidedAt: input.now,
    decidedBy: input.actor.userId,
    decidedByName: input.actor.name,
  }
  if (input.decision === 'rejected') {
    await tx.insert(concessionDecisions).values({ ...decision, appliedPaise: null })
    return { before, after: (await readRequest(scope, request.id))! }
  }
  const [account] = await tx.select().from(feeAccounts).where(eq(feeAccounts.id, request.accountId))
  const [rule] = await tx.select().from(concessionRules).where(eq(concessionRules.id, request.ruleId))
  const { reading, structure } = await accountReading(scope, account!, account!.academicYearId, today)
  let parts
  try {
    parts = allocateConcession(reading, request.amountPaise)
  } catch (error) {
    if (error instanceof FeeRuleError) throw new AppError('conflict', error.message)
    throw error
  }
  const applied = parts.reduce((s, p) => s + p.amountPaise, 0)
  await tx.insert(concessionDecisions).values({ ...decision, appliedPaise: applied })
  await tx.insert(ledgerEntries).values(
    parts.map((p) => ({
      id: uuidv7(input.now.getTime()),
      schoolId,
      accountId: request.accountId,
      entryType: 'concession' as const,
      amountPaise: -p.amountPaise,
      instalmentId: p.instalmentId,
      structureId: structure.id,
      concessionRuleId: request.ruleId,
      concessionRequestId: request.id,
      effectiveOn: today,
      description: `${rule!.name} (${p.name})`.slice(0, 200),
      note: request.reason.slice(0, 500),
      createdBy: input.actor.userId,
      createdByName: input.actor.name,
    })),
  )
  return { before, after: (await readRequest(scope, request.id))! }
}

/** Switches a rule on or off: its next version (see the file header). Unchanged when it already is. */
export async function setRuleActive(
  scope: SchoolScope,
  input: { ruleKey: string; active: boolean; actor: FeeActor; now: Date },
): Promise<{ before: ApiConcessionRule; after: ApiConcessionRule; changed: boolean }> {
  const { tx, schoolId } = scope
  const year = await yearOrThrow(scope)
  // One switch at a time per rule: two at once never make the same version.
  await lockSeries(scope, `fees.concession-rule:${input.ruleKey}`)
  const rule = (await latestRules(scope, year.id)).get(input.ruleKey)
  if (!rule) throw new AppError('not_found', 'No such concession rule this year.')
  const { rows } = await tx.execute<{ n: number }>(sql`
    SELECT count(DISTINCT e.account_id)::int AS n
      FROM ledger_entries e JOIN concession_rules r ON r.id = e.concession_rule_id
      JOIN fee_accounts a ON a.id = e.account_id
     WHERE a.academic_year_id = ${year.id} AND r.rule_key = ${input.ruleKey} AND e.entry_type = 'concession'`)
  const students = rows[0]?.n ?? 0
  const before = ruleView(rule, students)
  if (rule.active === input.active) return { before, after: before, changed: false }
  const next = {
    ...rule,
    id: uuidv7(input.now.getTime()),
    schoolId,
    version: rule.version + 1,
    active: input.active,
    createdBy: input.actor.userId,
    createdByName: input.actor.name,
    createdAt: input.now,
  }
  await tx.insert(concessionRules).values(next)
  return { before, after: ruleView(next, students), changed: true }
}
