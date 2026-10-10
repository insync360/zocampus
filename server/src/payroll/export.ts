// The bank transfer sheet of a locked run (Prompt 29), on Prompt 20's export pattern: planned first (how many rows;
// refused over the cap, never cut short), audited by the route, then written a page at a time, each page read in its
// own short transaction. CSV as the fee exports write it: UTF-8 with a byte-order mark, CRLF, plain rupees with two
// decimals, text cells guarded against spreadsheet formulas (shared/fee-reports.ts csvCell).
//
// This is the one file that carries full account numbers. They are opened a page at a time from the payslips' own
// sealed snapshots (the account as it was when the run was calculated: the sheet of a locked run never changes), held
// only while that page is written, and never logged.
import { sql } from 'drizzle-orm'
import { csvRow, paiseToDecimal } from '@shared/fee-reports'
import { BANK_FILE_LIMITS, bankFileName, monthLabel } from '@shared/payroll'
import type { AuthSecrets } from '../auth/crypto'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { openAccount } from './bank'
import { refusal } from './structures'

export type Transaction = <T>(fn: (scope: SchoolScope) => Promise<T>) => Promise<T>

export interface BankFilePlan {
  fileName: string
  contentType: string
  month: string
  /** Transfers in the file, their total, and who is paid another way (no account on file). */
  rows: number
  totalPaise: number
  withoutBank: number
  withoutBankPaise: number
  body: AsyncGenerator<string>
}

const BOM = '﻿'

interface TransferRow extends Record<string, unknown> {
  staff_id: string
  employee_id: string
  staff_name: string
  net_paise: string | number
  bank_name: string
  bank_ifsc: string
  bank_holder_name: string
  bank_account_sealed: string
}

/** Plans the sheet for a run (see the header). Only a locked or published run has one. */
export async function planBankFile(run: Transaction, secrets: AuthSecrets, runId: string): Promise<BankFilePlan> {
  const plan = await run(async ({ tx, schoolId }) => {
    const { rows: runs } = await tx.execute<{ month: string; status: string; pay_date: string | null }>(
      sql`SELECT month, status, pay_date::text AS pay_date FROM payroll_runs WHERE id = ${runId}`,
    )
    const found = runs[0]
    if (!found) throw new AppError('not_found', 'No such payroll run.')
    if (found.status !== 'locked' && found.status !== 'published') {
      throw refusal('not_locked', 'The bank transfer sheet is made from a locked run. Lock the run first.')
    }
    const { rows: counts } = await tx.execute<{
      transfers: number
      total: string | number
      without: number
      without_total: string | number
    }>(sql`
      SELECT count(*) FILTER (WHERE bank_account_sealed IS NOT NULL AND net_paise > 0)::int AS transfers,
             coalesce(sum(net_paise) FILTER (WHERE bank_account_sealed IS NOT NULL AND net_paise > 0), 0) AS total,
             count(*) FILTER (WHERE bank_account_sealed IS NULL AND net_paise > 0)::int AS without,
             coalesce(sum(net_paise) FILTER (WHERE bank_account_sealed IS NULL AND net_paise > 0), 0) AS without_total
        FROM payslips WHERE run_id = ${runId}`)
    const { rows: school } = await tx.execute<{ subdomain: string }>(
      sql`SELECT subdomain FROM schools WHERE id = ${schoolId}`,
    )
    return { ...found, counts: counts[0]!, slug: school[0]?.subdomain ?? 'school' }
  })
  if (plan.counts.transfers > BANK_FILE_LIMITS.maxRows) {
    throw new AppError('bad_request', `That is more transfers than one sheet holds (${BANK_FILE_LIMITS.maxRows}).`)
  }
  const narration = `Salary ${monthLabel(plan.month)}`

  async function* body(): AsyncGenerator<string> {
    yield BOM +
      csvRow(['Sl no', 'Employee ID', 'Beneficiary name', 'Account number', 'IFSC', 'Bank', 'Amount', 'Narration'])
    let after = ''
    let n = 0
    let total = 0
    for (;;) {
      const cursor = after
      const page = await run(async (scope) => {
        const { rows } = await scope.tx.execute<TransferRow>(sql`
          SELECT staff_id, employee_id, staff_name, net_paise, bank_name, bank_ifsc, bank_holder_name, bank_account_sealed
            FROM payslips
           WHERE run_id = ${runId} AND bank_account_sealed IS NOT NULL AND net_paise > 0 AND employee_id > ${cursor}
           ORDER BY employee_id LIMIT ${BANK_FILE_LIMITS.page}`)
        // Opened here, inside the school's transaction, and turned into the page's text at once.
        return rows.map((r) => ({
          employeeId: r.employee_id,
          cells: [
            r.employee_id,
            r.bank_holder_name,
            openAccount(secrets, scope.schoolId, r.staff_id, r.bank_account_sealed),
            r.bank_ifsc,
            r.bank_name,
            paiseToDecimal(Number(r.net_paise)),
            narration,
          ],
          paise: Number(r.net_paise),
        }))
      })
      if (page.length) {
        yield page.map((r) => csvRow([++n, ...r.cells])).join('')
        total += page.reduce((sum, r) => sum + r.paise, 0)
        after = page[page.length - 1]!.employeeId
      }
      if (page.length < BANK_FILE_LIMITS.page) break
    }
    yield csvRow([`Total of ${n} transfers`, '', '', '', '', '', paiseToDecimal(total), ''])
    // Who the sheet does not pay, so the total can be reconciled with the run: names and amounts, no account.
    const unpaid = await run(async ({ tx }) => {
      const { rows } = await tx.execute<{ employee_id: string; staff_name: string; net_paise: string | number }>(sql`
        SELECT employee_id, staff_name, net_paise FROM payslips
         WHERE run_id = ${runId} AND bank_account_sealed IS NULL AND net_paise > 0
         ORDER BY employee_id LIMIT ${BANK_FILE_LIMITS.maxRows}`)
      return rows
    })
    for (const r of unpaid) {
      yield csvRow([
        'Not in this sheet',
        r.employee_id,
        r.staff_name,
        'No bank account on file',
        '',
        '',
        paiseToDecimal(Number(r.net_paise)),
        'Pay by cheque or cash',
      ])
    }
  }

  return {
    fileName: bankFileName(plan.slug, plan.month),
    contentType: 'text/csv; charset=utf-8',
    month: plan.month,
    rows: plan.counts.transfers,
    totalPaise: Number(plan.counts.total),
    withoutBank: plan.counts.without,
    withoutBankPaise: Number(plan.counts.without_total),
    body: body(),
  }
}
