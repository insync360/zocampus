// Reading many accounts' ledgers at once (Prompt 20; PRD FEE-9): the defaulters list, the dues reports, the dashboards'
// tiles and the reminders all need "what does every account owe today", and the only answer there is comes from each
// account's ledger (shared/fee-ledger.ts allocateLedger, exactly what the counter shows for one account). Nothing is
// stored: the figures are worked out again every time.
//
// Accounts are read a chunk at a time (their ledger entries in one query per chunk), each chunk's entries dropped once
// its accounts are read, so a school of any size never has every ledger in memory: what is kept per account is its
// dues (shared/fee-reports.ts accountDues), a few numbers.
import { sql } from 'drizzle-orm'
import {
  allocateLedger,
  FeeRuleError,
  type LedgerEntryType,
  type LedgerLine,
  type PlanInstalment,
} from '@shared/fee-ledger'
import { accountDues, type AccountDues } from '@shared/fee-reports'
import type { SchoolScope } from '../db/school-scope'
import { paymentsOfRefunds } from './accounts'

/** Accounts whose ledgers are read in one query. */
export const READ_CHUNK = 500

export interface AccountRef {
  id: string
  studentId: string
  structureId: string
  transportPaise: number | null
}

export interface AccountDuesRow {
  account: AccountRef
  dues: AccountDues
}

/** Every structure's instalments that an account of the year uses, by structure. */
export async function yearPlans({ tx }: SchoolScope, yearId: string): Promise<Map<string, PlanInstalment[]>> {
  const { rows } = await tx.execute<{ id: string; structure_id: string; seq: number; name: string; due_date: string }>(
    sql`
    SELECT i.id, i.structure_id, i.seq, i.name, i.due_date::text AS due_date FROM instalments i
     WHERE i.structure_id IN (SELECT DISTINCT structure_id FROM fee_accounts WHERE academic_year_id = ${yearId})
     ORDER BY i.structure_id, i.seq`,
  )
  const plans = new Map<string, PlanInstalment[]>()
  for (const p of rows) {
    const plan = plans.get(p.structure_id) ?? []
    plan.push({ id: p.id, seq: p.seq, name: p.name, dueDate: p.due_date })
    plans.set(p.structure_id, plan)
  }
  return plans
}

/** The year's accounts (only these students', when given), in id order. */
export async function yearAccounts(
  { tx }: SchoolScope,
  yearId: string,
  only?: { studentIds?: readonly string[]; accountIds?: readonly string[] },
): Promise<AccountRef[]> {
  const { rows } = await tx.execute<{
    id: string
    student_id: string
    structure_id: string
    transport_paise: string | null
  }>(sql`
    SELECT id, student_id, structure_id, transport_paise FROM fee_accounts
     WHERE academic_year_id = ${yearId}
       ${only?.studentIds ? sql`AND student_id = ANY(${sql.param([...only.studentIds])}::uuid[])` : sql``}
       ${only?.accountIds ? sql`AND id = ANY(${sql.param([...only.accountIds])}::uuid[])` : sql``}
     ORDER BY id`)
  return rows.map((r) => ({
    id: r.id,
    studentId: r.student_id,
    structureId: r.structure_id,
    transportPaise: r.transport_paise === null ? null : Number(r.transport_paise),
  }))
}

/**
 * What each of these accounts owes on `today`, from its ledger. An account whose ledger can't be read (it never
 * happens through the API) is left out and counted, so no total is quietly short without saying so.
 */
export async function readDues(
  scope: SchoolScope,
  accounts: readonly AccountRef[],
  plans: ReadonlyMap<string, PlanInstalment[]>,
  today: string,
): Promise<{ rows: AccountDuesRow[]; unreadable: number }> {
  const rows: AccountDuesRow[] = []
  let unreadable = 0
  for (let i = 0; i < accounts.length; i += READ_CHUNK) {
    const chunk = accounts.slice(i, i + READ_CHUNK)
    const ids = chunk.map((a) => a.id)
    const { rows: entries } = await scope.tx.execute<{
      id: string
      account_id: string
      entry_type: LedgerEntryType
      amount_paise: string
      instalment_id: string | null
      effective_on: string
      reverses_entry_id: string | null
      concession_rule_id: string | null
      payment_id: string | null
      refund_id: string | null
      due_on: string | null
      charge_name: string | null
    }>(sql`
      SELECT id, account_id, entry_type, amount_paise, instalment_id, effective_on::text AS effective_on,
             reverses_entry_id, concession_rule_id, payment_id, refund_id, due_on::text AS due_on, charge_name
        FROM ledger_entries
       WHERE account_id = ANY(${sql.param(ids)}::uuid[])
       ORDER BY account_id, entry_no`)
    // A refund names the payment it hands money back from (through its receipt).
    const refunds = entries.some((e) => e.refund_id) ? await paymentsOfRefunds(scope, ids) : new Map<string, string>()
    const byAccount = new Map<string, LedgerLine[]>()
    for (const e of entries) {
      const list = byAccount.get(e.account_id) ?? []
      // The same columns src/fees/accounts.ts ledgerLine reads for one account.
      list.push({
        id: e.id,
        type: e.entry_type,
        amountPaise: Number(e.amount_paise),
        instalmentId: e.instalment_id,
        effectiveOn: e.effective_on,
        reversesEntryId: e.reverses_entry_id,
        ruleId: e.concession_rule_id,
        paymentId: e.payment_id,
        refundsPaymentId: e.refund_id ? (refunds.get(e.refund_id) ?? null) : null,
        dueOn: e.due_on,
        chargeName: e.charge_name,
      })
      byAccount.set(e.account_id, list)
    }
    for (const account of chunk) {
      try {
        const reading = allocateLedger(plans.get(account.structureId) ?? [], byAccount.get(account.id) ?? [], today)
        rows.push({ account, dues: accountDues(reading, today) })
      } catch (error) {
        if (!(error instanceof FeeRuleError)) throw error
        unreadable++
      }
    }
  }
  return { rows, unreadable }
}

/** What every account of the year owes today (see readDues). */
export async function schoolDues(
  scope: SchoolScope,
  yearId: string,
  today: string,
  only?: { studentIds?: readonly string[]; accountIds?: readonly string[] },
): Promise<{ rows: AccountDuesRow[]; unreadable: number }> {
  const [accounts, plans] = [await yearAccounts(scope, yearId, only), await yearPlans(scope, yearId)]
  return readDues(scope, accounts, plans, today)
}

export interface DirectoryStudent {
  id: string
  name: string
  firstName: string
  admissionNo: string
  status: string
  sectionId: string | null
  /** "10-A" */
  sectionLabel: string | null
  classId: string | null
  className: string | null
  rollNo: number | null
}

/**
 * The students who have an account this year, with the section they are in this year (their active enrolment, else
 * their latest), in one query.
 */
export async function accountStudents({ tx }: SchoolScope, yearId: string): Promise<Map<string, DirectoryStudent>> {
  const { rows } = await tx.execute<{
    id: string
    first_name: string
    last_name: string | null
    admission_no: string
    status: string
    section_id: string | null
    section_name: string | null
    class_id: string | null
    class_name: string | null
    roll_no: number | null
  }>(sql`
    SELECT s.id, s.first_name, s.last_name, s.admission_no, s.status, e.section_id, e.section_name, e.class_id,
           e.class_name, e.roll_no
      FROM fee_accounts a
      JOIN students s ON s.id = a.student_id
      LEFT JOIN LATERAL (
        SELECT sec.id AS section_id, sec.name AS section_name, c.id AS class_id, c.name AS class_name, en.roll_no
          FROM enrolments en JOIN sections sec ON sec.id = en.section_id JOIN classes c ON c.id = sec.class_id
         WHERE en.student_id = s.id AND en.academic_year_id = ${yearId}
         ORDER BY (en.status = 'active') DESC, en.starts_on DESC LIMIT 1
      ) e ON true
     WHERE a.academic_year_id = ${yearId}`)
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        name: [r.first_name, r.last_name].filter(Boolean).join(' '),
        firstName: r.first_name,
        admissionNo: r.admission_no,
        status: r.status,
        sectionId: r.section_id,
        sectionLabel: r.class_name && r.section_name ? `${r.class_name}-${r.section_name}` : null,
        classId: r.class_id,
        className: r.class_name,
        rollNo: r.roll_no,
      },
    ]),
  )
}
