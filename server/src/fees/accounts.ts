// Fee accounts (Prompt 16; PRD FEE-1, FEE-2): generating an account for every enrolled student from their class's
// structure, and reading an account back from its ledger. Every function takes a SchoolScope.
//
// Generating writes, per student: the fee_accounts row (the structure version, the transport fee for bus users, the
// sibling rule version if it applies) and the ledger entries (shared/fee-ledger.ts instalmentLines): one charge per
// instalment, and each concession's share of each instalment. Nothing about an account is ever updated: its balance is
// the sum of its ledger, read every time.
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import {
  accountHeads,
  allocateLedger,
  instalmentLines,
  MAX_AMOUNT_PAISE,
  percentConcession,
  siblingDiscountees,
  type ConcessionLine,
  type LedgerLine,
} from '@shared/fee-ledger'
import type { ApiAccountPayment, ApiFeeAccount, ApiFeeAccountNote, GenerateAccountsResult } from '@shared/fee-setup'
import type { PaymentMode } from '@shared/types/fees'
import { concessionRules, feeAccountNotes, feeAccounts, feeRefunds, ledgerEntries } from '../db/fees-schema'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'
import { chargeNewBoarders } from '../hostel/charges'
import { lockSeries } from '../people/common'
import { latestRule, latestStructures, type FeeActor, type FeeYear, type StructureRow } from './setup'

/** Rows per insert statement (well under Postgres's 65,535 parameters). */
const CHUNK = 500

export interface GenerateInput {
  year: FeeYear
  /** One class only; every class by default. */
  classId?: string
  /** The day the charges are raised. */
  effectiveOn: string
  actor: FeeActor
  /** Ids for the new rows (the seed's are stable); a fresh UUID v7 each by default. */
  newId?: (kind: 'account' | 'entry', key: string) => string
  /** Concessions approved before the accounts were made (the demo's merit scholarships), by student. */
  approved?: ReadonlyMap<string, readonly ConcessionLine[]>
  /** The clock's now, for the hostel fee charges' audit and IST day (default: the real time). */
  now?: Date
}

interface Enrolled {
  studentId: string
  classId: string
  className: string
  classOrder: number
  dob: string | null
  admissionNo: string
  guardianIds: string[]
}

/** Students enrolled (active) in the year, with their class and guardians. */
async function enrolledStudents({ tx }: SchoolScope, yearId: string): Promise<Enrolled[]> {
  const { rows } = await tx.execute<{
    student_id: string
    class_id: string
    class_name: string
    sort_order: number
    dob: string | null
    admission_no: string
    guardian_ids: string[] | null
  }>(sql`
    SELECT DISTINCT ON (e.student_id) e.student_id, sec.class_id, c.name AS class_name, c.sort_order,
           s.dob::text AS dob, s.admission_no,
           (SELECT array_agg(sg.guardian_id ORDER BY sg.guardian_id) FROM student_guardians sg
             WHERE sg.student_id = e.student_id) AS guardian_ids
      FROM enrolments e
      JOIN students s ON s.id = e.student_id
      JOIN sections sec ON sec.id = e.section_id
      JOIN classes c ON c.id = sec.class_id
     WHERE e.academic_year_id = ${yearId} AND e.status = 'active'
     ORDER BY e.student_id, e.starts_on DESC`)
  return rows.map((r) => ({
    studentId: r.student_id,
    classId: r.class_id,
    className: r.class_name,
    classOrder: r.sort_order,
    dob: r.dob,
    admissionNo: r.admission_no,
    guardianIds: r.guardian_ids ?? [],
  }))
}

/**
 * An account for every enrolled student who has none this year (or only one class's), from the class's current
 * structure. Bus users pay transport at their route's fee; the sibling rule (if the school has it on) applies to every
 * child but the eldest of a family enrolled this year. Serialised per school, and the one-account-per-year key is the
 * last guard: two runs at once never make two accounts for a student.
 */
export async function generateAccounts(
  scope: SchoolScope,
  input: GenerateInput,
): Promise<GenerateAccountsResult & { accountIds: string[] }> {
  const { tx, schoolId } = scope
  await lockSeries(scope, 'fees.accounts')
  const newId = input.newId ?? (() => uuidv7())
  const enrolled = await enrolledStudents(scope, input.year.id)
  const { rows: existingRows } = await tx.execute<{ student_id: string }>(
    sql`SELECT student_id FROM fee_accounts WHERE academic_year_id = ${input.year.id}`,
  )
  const existing = new Set(existingRows.map((r) => r.student_id))
  const structures = await latestStructures(scope, input.year.id)
  const { rows: rides } = await tx.execute<{ student_id: string; route_fee_id: string; amount_paise: string }>(sql`
    SELECT sr.student_id, r.id AS route_fee_id, r.amount_paise
      FROM student_routes sr JOIN route_fees r ON r.id = sr.route_fee_id
     WHERE sr.academic_year_id = ${input.year.id}`)
  const routeOf = new Map(rides.map((r) => [r.student_id, { id: r.route_fee_id, amountPaise: Number(r.amount_paise) }]))
  const rule = await latestRule(scope, input.year.id, 'sibling')
  const sibling = rule?.active && rule.percentBp !== null ? rule : null
  const discounted = siblingDiscountees(
    enrolled.map((s) => ({
      id: s.studentId,
      dob: s.dob,
      classOrder: s.classOrder,
      admissionNo: s.admissionNo,
      guardianIds: s.guardianIds,
    })),
  )

  // An account that holds only a balance (Prompt 34: opened by the year rollover for someone who wasn't coming back,
  // or for a late payment or a bounced cheque of last year) is a placeholder: no charge was ever raised on it. Once
  // its student has a class here it is billed exactly like a new account, in place: its structure, route and sibling
  // rule are set to what a new account would get (the database allows that only while it has no charges), and its
  // charges and concessions are raised. Without this a reinstated student would never be billed. An extra charge (a
  // hostel fee) is not billing here: it has no instalment or structure, so it never blocks this, and it stays as it is.
  const { rows: bareRows } = await tx.execute<{ id: string; student_id: string }>(sql`
    SELECT a.id, a.student_id FROM fee_accounts a
     WHERE a.academic_year_id = ${input.year.id}
       AND NOT EXISTS (SELECT 1 FROM ledger_entries l WHERE l.school_id = a.school_id AND l.account_id = a.id
                          AND l.entry_type IN ('charge', 'concession', 'late_fee'))`)
  const bareOf = new Map(bareRows.map((a) => [a.student_id, a.id]))
  const rebased: {
    id: string
    structureId: string
    routeFeeId: string | null
    transportPaise: number | null
    siblingRuleId: string | null
  }[] = []
  const targets = enrolled.filter((s) => !input.classId || s.classId === input.classId)
  const missing = new Set<string>()
  const accounts: (typeof feeAccounts.$inferInsert)[] = []
  const entries: (typeof ledgerEntries.$inferInsert)[] = []
  let siblingDiscounts = 0
  let alreadyThere = 0
  for (const s of targets) {
    const bareId = bareOf.get(s.studentId)
    if (existing.has(s.studentId) && !bareId) {
      alreadyThere++
      continue
    }
    const structure = structures.get(s.classId)
    if (!structure) {
      missing.add(s.className)
      continue
    }
    const route = routeOf.get(s.studentId) ?? null
    const heads = accountHeads(structure.heads, route?.amountPaise ?? null)
    // With the route's fee in, one instalment can carry the year: keep it within one amount's limit.
    if (heads.reduce((sum, h) => sum + h.amountPaise, 0) > MAX_AMOUNT_PAISE) {
      throw new AppError(
        'bad_request',
        `Class ${s.className}'s fees with transport add up to more than ₹1 crore a year.`,
      )
    }
    const concessions: ConcessionLine[] = []
    if (sibling && discounted.has(s.studentId)) {
      const amount = percentConcession(
        { percentBp: sibling.percentBp!, capPaise: sibling.capPaise, appliesTo: sibling.appliesTo },
        heads,
      )
      if (amount > 0) {
        concessions.push({ ruleId: sibling.id, name: sibling.name, amountPaise: amount })
        siblingDiscounts++
      }
    }
    concessions.push(...(input.approved?.get(s.studentId) ?? []))
    if (bareId) {
      rebased.push({
        id: bareId,
        structureId: structure.id,
        routeFeeId: route?.id ?? null,
        transportPaise: route?.amountPaise ?? null,
        siblingRuleId: concessions.some((c) => c.ruleId === sibling?.id) ? sibling!.id : null,
      })
      entries.push(
        ...accountEntries(schoolId, bareId, structure, heads, concessions, input, (kind, key) =>
          newId(kind, `${key}:billed`),
        ),
      )
      continue
    }
    const accountId = newId('account', `${s.studentId}:${input.year.label}`)
    accounts.push({
      id: accountId,
      schoolId,
      studentId: s.studentId,
      academicYearId: input.year.id,
      structureId: structure.id,
      routeFeeId: route?.id ?? null,
      transportPaise: route?.amountPaise ?? null,
      siblingRuleId: concessions.some((c) => c.ruleId === sibling?.id) ? sibling!.id : null,
      createdBy: input.actor.userId,
      createdByName: input.actor.name,
    })
    entries.push(...accountEntries(schoolId, accountId, structure, heads, concessions, input, newId))
  }
  if (rebased.length) {
    // Under each account's own lock, like every writer to an account's ledger.
    await lockAccounts(
      scope,
      rebased.map((a) => a.id),
    )
    for (const a of rebased) {
      await tx
        .update(feeAccounts)
        .set({
          structureId: a.structureId,
          routeFeeId: a.routeFeeId,
          transportPaise: a.transportPaise,
          siblingRuleId: a.siblingRuleId,
        })
        .where(eq(feeAccounts.id, a.id))
    }
  }
  for (let i = 0; i < accounts.length; i += CHUNK) await tx.insert(feeAccounts).values(accounts.slice(i, i + CHUNK))
  for (let i = 0; i < entries.length; i += CHUNK) await tx.insert(ledgerEntries).values(entries.slice(i, i + CHUNK))
  // Hostel (Task 7): a boarder whose stay was never charged (a rollover's continuing boarder, or one allotted before
  // their account existed) gets the office's waiting terms, else the room's category for this year, once.
  const hostel = await chargeNewBoarders(scope, [...accounts.map((a) => a.id), ...rebased.map((a) => a.id)], {
    effectiveOn: input.effectiveOn,
    now: input.now ?? new Date(),
    actor: input.actor,
    newId: (key) => newId('entry', key),
  })
  return {
    created: accounts.length + rebased.length,
    existing: alreadyThere,
    siblingDiscounts,
    missingStructure: [...missing].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })),
    hostelCharged: hostel.charged,
    hostelUncharged: hostel.uncharged,
    accountIds: accounts.map((a) => a.id),
  }
}

/** One account's charges and concessions, per instalment. */
function accountEntries(
  schoolId: string,
  accountId: string,
  structure: StructureRow,
  heads: ReturnType<typeof accountHeads>,
  concessions: readonly ConcessionLine[],
  input: GenerateInput,
  newId: NonNullable<GenerateInput['newId']>,
): (typeof ledgerEntries.$inferInsert)[] {
  const names = heads.map((h) => h.name).join(', ')
  const plan = structure.instalments.map((p) => ({ id: p.id, seq: p.seq, name: p.name, dueDate: p.dueDate }))
  const base = {
    schoolId,
    accountId,
    effectiveOn: input.effectiveOn,
    createdBy: input.actor.userId,
    createdByName: input.actor.name,
  }
  const out: (typeof ledgerEntries.$inferInsert)[] = []
  for (const line of instalmentLines(heads, plan, concessions)) {
    const inst = plan.find((p) => p.id === line.instalmentId)!
    if (line.chargePaise > 0) {
      out.push({
        ...base,
        id: newId('entry', `${accountId}:charge:${inst.seq}`),
        entryType: 'charge',
        amountPaise: line.chargePaise,
        instalmentId: inst.id,
        structureId: structure.id,
        description: `${inst.name} fee (${names})`.slice(0, 200),
      })
    }
    for (const c of line.concessions) {
      if (c.amountPaise <= 0) continue
      out.push({
        ...base,
        id: newId('entry', `${accountId}:concession:${c.ruleId}:${inst.seq}`),
        entryType: 'concession',
        amountPaise: -c.amountPaise,
        instalmentId: inst.id,
        structureId: structure.id,
        concessionRuleId: c.ruleId,
        description: `${c.name} (${inst.name})`.slice(0, 200),
      })
    }
  }
  return out
}

/**
 * Serialises writes to these accounts' ledgers until the transaction ends: every write that adds entries to an
 * existing account (the opening-balance import and its undo now; the counter, concessions and refunds in Prompts 17–18)
 * takes it first, so a check made on an account ("nothing has happened since the import") still holds when the entries
 * go in. Advisory locks, in id order (no deadlock between two writers): app_user has no UPDATE on fee_accounts, so it
 * can't take row locks there.
 */
export async function lockAccounts({ tx, schoolId }: SchoolScope, accountIds: readonly string[]): Promise<void> {
  const ids = [...new Set(accountIds)].sort()
  if (!ids.length) return
  // One statement for the lot, in id order.
  await tx.execute(sql`
    SELECT pg_advisory_xact_lock(hashtext(${`fees.account:${schoolId}`}), hashtext(a.id::text))
      FROM unnest(${sql.param(ids)}::uuid[]) AS a(id) ORDER BY a.id`)
}

/**
 * The account money for `accountId` goes to now (Prompt 34): the account itself, or, once its year has been rolled
 * over and archived (its ledger closed, its balance carried forward), the same student's account in the current year.
 * A student whose balance was nil at the rollover has none there: one is opened that holds no charges (a placeholder:
 * generateAccounts bills it in place once the student has a class), so the entry has a ledger to go to. Throws 409
 * only when the year has no fee structure at all.
 */
export async function liveAccountId(scope: SchoolScope, accountId: string, actor: FeeActor): Promise<string> {
  const { tx, schoolId } = scope
  const { rows } = await tx.execute<{
    student_id: string
    class_id: string
    year_id: string
    year_label: string
    live_id: string | null
  }>(sql`
    SELECT o.student_id, f.class_id, ny.id AS year_id, ny.label AS year_label,
           (SELECT n.id FROM fee_accounts n
             WHERE n.school_id = o.school_id AND n.student_id = o.student_id AND n.academic_year_id = ny.id) AS live_id
      FROM fee_accounts o
      JOIN academic_years oy ON oy.school_id = o.school_id AND oy.id = o.academic_year_id AND oy.archived_at IS NOT NULL
      JOIN academic_years ny ON ny.school_id = o.school_id AND ny.is_current
      JOIN fee_structures f ON f.school_id = o.school_id AND f.id = o.structure_id
     WHERE o.id = ${accountId}`)
  const old = rows[0]
  if (!old) return accountId
  if (old.live_id) return old.live_id
  await lockSeries(scope, 'fees.accounts')
  const [again] = await tx
    .select({ id: feeAccounts.id })
    .from(feeAccounts)
    .where(and(eq(feeAccounts.studentId, old.student_id), eq(feeAccounts.academicYearId, old.year_id)))
  if (again) return again.id
  const { rows: placed } = await tx.execute<{ class_id: string }>(sql`
    SELECT s.class_id FROM enrolments e JOIN sections s ON s.school_id = e.school_id AND s.id = e.section_id
     WHERE e.student_id = ${old.student_id} AND e.academic_year_id = ${old.year_id} AND e.status = 'active'`)
  // A placeholder until the student is billed (generateAccounts then sets the structure of the class they are in):
  // the class they are in now, else the old account's, else any class of the year.
  const structures = await latestStructures(scope, old.year_id)
  const structure =
    structures.get(placed[0]?.class_id ?? '') ?? structures.get(old.class_id) ?? [...structures.values()][0]
  if (!structure) {
    throw new AppError(
      'conflict',
      `The student has no fee account in ${old.year_label} and the year has no fee structure yet to open one under.`,
    )
  }
  const id = uuidv7()
  await tx.insert(feeAccounts).values({
    id,
    schoolId,
    studentId: old.student_id,
    academicYearId: old.year_id,
    structureId: structure.id,
    createdBy: actor.userId,
    createdByName: actor.name,
  })
  return id
}

/** Charges, concessions and every other entry of an account, oldest first, as the money rules read them. */
export async function accountLedger({ tx }: SchoolScope, accountId: string) {
  return (
    tx
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.accountId, accountId))
      // The order entries went in (entry_no, assigned at insert): same-day credits apply in it.
      .orderBy(asc(ledgerEntries.entryNo))
  )
}

/** The payment each refund hands money back from (through its receipt), for these accounts' refunds. */
export async function paymentsOfRefunds(
  { tx }: SchoolScope,
  accountIds: readonly string[],
): Promise<Map<string, string>> {
  if (!accountIds.length) return new Map()
  const rows = await tx
    .select({ id: feeRefunds.id, paymentId: feeRefunds.paymentId })
    .from(feeRefunds)
    .where(inArray(feeRefunds.accountId, [...accountIds]))
  return new Map(rows.map((r) => [r.id, r.paymentId]))
}

/** A ledger row as the money rules read it. `paymentOfRefund`: paymentsOfRefunds, so a refund names its payment. */
export const ledgerLine =
  (paymentOfRefund: ReadonlyMap<string, string>) =>
  (e: typeof ledgerEntries.$inferSelect): LedgerLine => ({
    id: e.id,
    type: e.entryType,
    amountPaise: e.amountPaise,
    instalmentId: e.instalmentId,
    effectiveOn: e.effectiveOn,
    reversesEntryId: e.reversesEntryId,
    ruleId: e.concessionRuleId,
    paymentId: e.paymentId,
    refundsPaymentId: e.refundId ? (paymentOfRefund.get(e.refundId) ?? null) : null,
    dueOn: e.dueOn,
    chargeName: e.chargeName,
  })

/** An account's plan, ledger and reading (what is paid and due, oldest dues first) as of a day. */
export async function accountReading(
  scope: SchoolScope,
  account: Pick<typeof feeAccounts.$inferSelect, 'id' | 'structureId'>,
  yearId: string,
  today: string,
) {
  const { tx } = scope
  const { rows } = await tx.execute<{ class_id: string; class_name: string; version: number }>(sql`
    SELECT f.class_id, c.name AS class_name, f.version
      FROM fee_structures f JOIN classes c ON c.id = f.class_id WHERE f.id = ${account.structureId}`)
  const info = rows[0]!
  const structure = await structureById(scope, account.structureId, info.class_id, yearId)
  const plan = structure.instalments.map((p) => ({ id: p.id, seq: p.seq, name: p.name, dueDate: p.dueDate }))
  const entries = await accountLedger(scope, account.id)
  const line = ledgerLine(
    entries.some((e) => e.refundId) ? await paymentsOfRefunds(scope, [account.id]) : new Map<string, string>(),
  )
  const reading = allocateLedger(plan, entries.map(line), today)
  return { info, structure, plan, entries, reading }
}

/** A student's account for a year, read from its ledger; null when they have none. */
export async function readAccount(
  scope: SchoolScope,
  studentId: string,
  year: FeeYear,
  today: string,
): Promise<ApiFeeAccount | null> {
  const { tx } = scope
  const [account] = await tx
    .select()
    .from(feeAccounts)
    .where(and(eq(feeAccounts.studentId, studentId), eq(feeAccounts.academicYearId, year.id)))
  if (!account) return null
  const { info, structure, plan, entries, reading } = await accountReading(scope, account, year.id, today)
  const ruleIds = reading.concessions.flatMap((c) => (c.ruleId ? [c.ruleId] : []))
  const rules = ruleIds.length
    ? await tx
        .select({ id: concessionRules.id, name: concessionRules.name })
        .from(concessionRules)
        .where(inArray(concessionRules.id, ruleIds))
    : []
  const seqOf = new Map(plan.map((p) => [p.id, p.seq]))
  const { payments, payerOfPayment, receiptOfPayment, receiptOfAnyPayment, receiptOfRefund } = await accountPayments(
    scope,
    account.id,
    entries,
  )
  const paymentOfEntry = new Map(entries.flatMap((e) => (e.paymentId ? [[e.id, e.paymentId] as const] : [])))
  // Who paid each due, as the ledger reads (oldest dues first): ZoCampus payments by their payer.
  const paidBy = (from: { entryId: string; amountPaise: number }[]) => {
    const out = new Map<string, number>()
    for (const f of from) {
      const paymentId = paymentOfEntry.get(f.entryId)
      if (!paymentId) continue
      const name = payerOfPayment.get(paymentId) ?? NOT_NAMED
      out.set(name, (out.get(name) ?? 0) + f.amountPaise)
    }
    return [...out].map(([name, amountPaise]) => ({ name, amountPaise }))
  }
  const notes = await accountNotes(scope, account.id)
  const { rows: guardians } = await tx.execute<{ id: string; name: string; relation: string | null }>(sql`
    SELECT g.id, g.name, sg.relation FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
     WHERE sg.student_id = ${studentId} ORDER BY sg.is_primary DESC, g.name, g.id`)
  const payers = new Map<string, { guardianId: string | null; name: string; paidPaise: number }>()
  for (const p of payments) {
    if (p.kind !== 'receipt' || p.status !== 'issued') continue
    const key = p.payerGuardianId ?? ''
    const was = payers.get(key) ?? { guardianId: p.payerGuardianId, name: p.payerName ?? NOT_NAMED, paidPaise: 0 }
    was.paidPaise += p.amountPaise - p.refundedPaise
    payers.set(key, was)
  }
  return {
    id: account.id,
    studentId,
    year: { id: year.id, label: year.label },
    className: info.class_name,
    structureVersion: info.version,
    heads: accountHeads(structure.heads, account.transportPaise),
    concessions: reading.concessions.map((c) => ({
      name: rules.find((r) => r.id === c.ruleId)?.name ?? 'Concession',
      amountPaise: c.amountPaise,
    })),
    annualFeePaise: reading.annualFeePaise,
    openingBalancePaise: reading.openingBalancePaise,
    paidPaise: reading.paidPaise,
    advancePaise: reading.advancePaise,
    lateFeePaise: reading.lateFeePaise,
    refundedPaise: reading.refundedPaise,
    balancePaise: reading.balancePaise,
    instalments: reading.instalments.map(({ id: _id, entryId: _entryId, paidFrom, ...i }) => ({
      ...i,
      receiptNo:
        // The latest receipt among the payments that paid it, as the ledger reads (oldest dues first).
        [...paidFrom]
          .reverse()
          .map((f) => receiptOfPayment.get(paymentOfEntry.get(f.entryId) ?? ''))
          .find(Boolean) ?? null,
      paidBy: paidBy(paidFrom),
    })),
    ledger: entries.map((e) => ({
      id: e.id,
      type: e.entryType,
      amountPaise: e.amountPaise,
      instalmentSeq: e.instalmentId ? (seqOf.get(e.instalmentId) ?? null) : null,
      effectiveOn: e.effectiveOn,
      description: e.description,
      note: e.note,
      reason: e.reason,
      reversesEntryId: e.reversesEntryId,
      receiptNo: e.paymentId
        ? (receiptOfAnyPayment.get(e.paymentId) ?? null)
        : e.refundId
          ? (receiptOfRefund.get(e.refundId) ?? null)
          : null,
      payerName: e.paymentId ? (payerOfPayment.get(e.paymentId) ?? null) : null,
      createdAt: e.createdAt.toISOString(),
      createdByName: e.createdByName,
    })),
    payments: payments.map(({ payerGuardianId: _, ...p }) => p),
    guardians: guardians.map((g) => ({ id: g.id, name: g.name, relation: g.relation })),
    payers: [...payers.values()].sort((a, b) => b.paidPaise - a.paidPaise || a.name.localeCompare(b.name)),
    ...(notes.length ? { notes } : {}),
  }
}

/** The office's notes on an account, oldest first (Hostel, Task 7). */
async function accountNotes({ tx }: SchoolScope, accountId: string): Promise<ApiFeeAccountNote[]> {
  const rows = await tx
    .select()
    .from(feeAccountNotes)
    .where(eq(feeAccountNotes.accountId, accountId))
    .orderBy(asc(feeAccountNotes.createdAt), asc(feeAccountNotes.id))
  return rows.map((n) => ({ body: n.body, createdAt: n.createdAt.toISOString(), createdByName: n.createdByName }))
}

/** A payment whose payer the counter didn't name. */
const NOT_NAMED = 'Not named'

/**
 * An account's payments, newest first: its ZoCampus receipts (cancelled ones included, marked) and the payments made
 * before ZoCampus (imported entries not reversed). Also the latest live receipt that paid towards each due, by
 * instalment id ('' for the brought-forward balance), from the payment entries' instalments.
 */
async function accountPayments(
  { tx }: SchoolScope,
  accountId: string,
  entries: readonly (typeof ledgerEntries.$inferSelect)[],
): Promise<{
  payments: (ApiAccountPayment & { payerGuardianId: string | null })[]
  payerOfPayment: Map<string, string>
  /** Receipts that stand (not cancelled), by payment. */
  receiptOfPayment: Map<string, string>
  /** Every receipt (cancelled ones too), by payment: what a ledger entry names. */
  receiptOfAnyPayment: Map<string, string>
  receiptOfRefund: Map<string, string>
}> {
  const { rows } = await tx.execute<{
    receipt_id: string
    receipt_no: string
    payment_id: string
    issued_on: string
    collected_at: Date | string
    amount_paise: string
    mode: PaymentMode
    head: string
    collected_by_name: string
    reference: string | null
    remarks: string | null
    payer_guardian_id: string | null
    payer_name: string | null
    refunded_paise: string
    cancelled: boolean
  }>(sql`
    SELECT r.id AS receipt_id, r.receipt_no, p.id AS payment_id, r.issued_on::text AS issued_on, p.collected_at,
           p.amount_paise, p.mode, r.head, p.collected_by_name, p.reference, p.remarks, p.payer_guardian_id,
           p.payer_name,
           (SELECT coalesce(sum(f.amount_paise), 0) FROM fee_refunds f
              JOIN fee_refund_decisions d ON d.refund_id = f.id AND d.decision = 'approved'
             WHERE f.receipt_id = r.id) AS refunded_paise,
           EXISTS (SELECT 1 FROM fee_receipt_cancellations x WHERE x.receipt_id = r.id) AS cancelled
      FROM fee_payments p JOIN fee_receipts r ON r.payment_id = p.id
     WHERE p.account_id = ${accountId}`)
  const { rows: refundRows } = await tx.execute<{ id: string; receipt_no: string }>(sql`
    SELECT f.id, r.receipt_no FROM fee_refunds f JOIN fee_receipts r ON r.id = f.receipt_id
     WHERE f.account_id = ${accountId}`)
  const reversed = new Set(entries.flatMap((e) => (e.reversesEntryId ? [e.reversesEntryId] : [])))
  const receiptOfPayment = new Map(rows.filter((r) => !r.cancelled).map((r) => [r.payment_id, r.receipt_no]))
  const payments: (ApiAccountPayment & { payerGuardianId: string | null })[] = [
    ...rows.map((r): ApiAccountPayment & { payerGuardianId: string | null } => ({
      id: r.receipt_id,
      kind: 'receipt',
      receiptNo: r.receipt_no,
      date: r.issued_on,
      time: istTimeOf(new Date(r.collected_at)),
      amountPaise: Number(r.amount_paise),
      mode: r.mode,
      head: r.head,
      status: r.cancelled ? 'cancelled' : 'issued',
      collectedByName: r.collected_by_name,
      reference: r.reference,
      remarks: r.remarks,
      payerName: r.payer_name,
      payerGuardianId: r.payer_guardian_id,
      refundedPaise: Number(r.refunded_paise),
    })),
    ...entries
      .filter((e) => e.entryType === 'imported_payment' && !reversed.has(e.id))
      .map((e): ApiAccountPayment & { payerGuardianId: string | null } => ({
        id: e.id,
        kind: 'imported',
        receiptNo: null,
        date: e.effectiveOn,
        time: null,
        amountPaise: -e.amountPaise,
        mode: e.paymentMode,
        head: e.description,
        status: 'issued',
        collectedByName: null,
        reference: null,
        remarks: null,
        payerName: null,
        payerGuardianId: null,
        refundedPaise: 0,
      })),
  ]
  payments.sort(
    (a, b) => `${b.date}${b.time ?? ''}`.localeCompare(`${a.date}${a.time ?? ''}`) || b.id.localeCompare(a.id),
  )
  return {
    payments,
    payerOfPayment: new Map(rows.flatMap((r) => (r.payer_name ? [[r.payment_id, r.payer_name] as const] : []))),
    receiptOfPayment,
    receiptOfAnyPayment: new Map(rows.map((r) => [r.payment_id, r.receipt_no])),
    receiptOfRefund: new Map(refundRows.map((r) => [r.id, r.receipt_no])),
  }
}

/** "11:05": the time of an instant in India. */
export function istTimeOf(instant: Date): string {
  return new Date(instant.getTime() + 330 * 60_000).toISOString().slice(11, 16)
}

/** A structure version by id (an account's, which may no longer be the latest). */
export async function structureById(
  scope: SchoolScope,
  id: string,
  classId: string,
  yearId: string,
): Promise<StructureRow> {
  const latest = (await latestStructures(scope, yearId, classId)).get(classId)
  if (latest?.id === id) return latest
  const { tx } = scope
  const { rows: heads } = await tx.execute<{
    id: string
    name: string
    category: 'tuition' | 'transport' | 'other'
    amount_paise: string
    frequency: 'termly' | 'annual' | 'monthly' | 'one_time'
  }>(
    sql`SELECT id, name, category, amount_paise, frequency FROM fee_heads WHERE structure_id = ${id} ORDER BY position`,
  )
  const { rows: plan } = await tx.execute<{ id: string; seq: number; name: string; due_date: string }>(
    sql`SELECT id, seq, name, due_date::text AS due_date FROM instalments WHERE structure_id = ${id} ORDER BY seq`,
  )
  const { rows } = await tx.execute<{
    version: number
    source: 'seed' | 'edit' | 'copy_previous_year'
    created_at: Date | string
    created_by_name: string
  }>(sql`SELECT version, source, created_at, created_by_name FROM fee_structures WHERE id = ${id}`)
  const s = rows[0]!
  return {
    id,
    classId,
    version: s.version,
    source: s.source,
    createdAt: new Date(s.created_at).toISOString(),
    createdByName: s.created_by_name,
    heads: heads.map((h) => ({
      id: h.id,
      name: h.name,
      category: h.category,
      amountPaise: Number(h.amount_paise),
      frequency: h.frequency,
    })),
    instalments: plan.map((p) => ({ id: p.id, seq: p.seq, name: p.name, dueDate: p.due_date })),
  }
}
