// Salary bank accounts (Prompt 29). The account number is sealed by the application before it reaches the database
// (encryptSecret, the helper that seals TOTP and gateway secrets: AES-256-GCM under a key derived from AUTH_SECRET,
// 'v1:<key id>:...'; AUTH_SECRET_PREVIOUS keeps old ones readable through a rotation). This file is the only place the
// sealed column is written or opened:
//
//   - what is sealed is { s: <school id>, p: <staff id>, v: <number> }, and opening checks both, so a sealed value
//     copied onto another school's or another person's row opens for nobody;
//   - a number is opened for exactly two things: the bank transfer sheet of a locked run, and "show the number" for
//     one person; the routes audit both before anything leaves;
//   - everything else (lists, payslips, the audit log) carries the last four digits only.
import { sql } from 'drizzle-orm'
import type { ApiBankAccount, BankAccountBody } from '@shared/payroll'
import { decryptSecret, encryptSecret, type AuthSecrets } from '../auth/crypto'
import type { SchoolScope } from '../db/school-scope'
import { istDateOf } from '../lib/clock'
import { AppError } from '../lib/errors'
import type { HrActor } from '../hr/common'

export const sealAccount = (secrets: AuthSecrets, schoolId: string, staffId: string, accountNumber: string) =>
  encryptSecret(secrets, JSON.stringify({ s: schoolId, p: staffId, v: accountNumber }))

/**
 * A keyed hash of the number, bound to the school and the person: the same number saved again gives the same value
 * (the sealed value never does: its nonce is random), so a run can tell a changed account from a re-saved one.
 */
export const accountFingerprint = (secrets: AuthSecrets, schoolId: string, staffId: string, accountNumber: string) =>
  secrets.subjectHash(`bank-account:${schoolId}:${staffId}:${accountNumber}`)

/** The account number, or an error when it can't be read (a rotated key that isn't loaded, or a value moved). */
export function openAccount(secrets: AuthSecrets, schoolId: string, staffId: string, sealed: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(decryptSecret(secrets, sealed))
  } catch {
    throw new AppError('service_unavailable', 'The bank account numbers can’t be read right now.')
  }
  const { s, p, v } = (parsed ?? {}) as { s?: unknown; p?: unknown; v?: unknown }
  if (s !== schoolId || p !== staffId || typeof v !== 'string' || !/^[0-9]{9,18}$/.test(v)) {
    throw new AppError('service_unavailable', 'The bank account numbers can’t be read right now.')
  }
  return v
}

interface BankRow extends Record<string, unknown> {
  staff_id: string
  holder_name: string
  bank_name: string
  ifsc: string
  account_sealed: string
  account_last4: string
  account_fingerprint?: string
  updated_by_name: string | null
  updated_at: Date | string
}

const toApi = (r: BankRow): ApiBankAccount => ({
  staffId: r.staff_id,
  holderName: r.holder_name,
  bankName: r.bank_name,
  ifsc: r.ifsc,
  accountLast4: r.account_last4,
  updatedOn: istDateOf(new Date(r.updated_at)),
  updatedByName: r.updated_by_name,
})

const SELECT_BANK = sql`SELECT staff_id, holder_name, bank_name, ifsc, account_sealed, account_last4, updated_by_name,
                               updated_at FROM staff_bank_accounts`

/** Every salary account on file, masked. */
export async function listBankAccounts({ tx }: SchoolScope): Promise<ApiBankAccount[]> {
  const { rows } = await tx.execute<BankRow>(sql`${SELECT_BANK} ORDER BY staff_id`)
  return rows.map(toApi)
}

/** The accounts as a run snapshots them onto its payslips (sealed: never opened here). */
export async function bankSnapshots({
  tx,
}: SchoolScope): Promise<
  Map<
    string,
    { bankName: string; ifsc: string; holderName: string; last4: string; sealed: string; fingerprint: string }
  >
> {
  const { rows } = await tx.execute<BankRow & { account_fingerprint: string }>(
    sql`SELECT staff_id, holder_name, bank_name, ifsc, account_sealed, account_last4, account_fingerprint,
               updated_by_name, updated_at FROM staff_bank_accounts`,
  )
  return new Map(
    rows.map((r) => [
      r.staff_id,
      {
        bankName: r.bank_name,
        ifsc: r.ifsc,
        holderName: r.holder_name,
        last4: r.account_last4,
        sealed: r.account_sealed,
        fingerprint: r.account_fingerprint,
      },
    ]),
  )
}

/** Sets a person's salary account. The audit views carry the last four digits, never the number. */
export async function saveBankAccount(
  scope: SchoolScope,
  secrets: AuthSecrets,
  staffId: string,
  body: BankAccountBody,
  actor: HrActor,
): Promise<{ before: ApiBankAccount | null; after: ApiBankAccount }> {
  const { rows: staff } = await scope.tx.execute(sql`SELECT 1 FROM staff WHERE id = ${staffId}`)
  if (!staff.length) throw new AppError('not_found', 'No such staff member.')
  const { rows: old } = await scope.tx.execute<BankRow>(sql`${SELECT_BANK} WHERE staff_id = ${staffId} FOR UPDATE`)
  const sealed = sealAccount(secrets, scope.schoolId, staffId, body.accountNumber)
  const { rows } = await scope.tx.execute<BankRow>(sql`
    INSERT INTO staff_bank_accounts (school_id, staff_id, holder_name, bank_name, ifsc, account_sealed, account_last4,
                                     account_fingerprint, updated_by, updated_by_name)
    VALUES (${scope.schoolId}::uuid, ${staffId}::uuid, ${body.holderName.trim()}, ${body.bankName.trim()}, ${body.ifsc},
            ${sealed}, ${body.accountNumber.slice(-4)},
            ${accountFingerprint(secrets, scope.schoolId, staffId, body.accountNumber)}, ${actor.userId}::uuid,
            ${actor.name})
    ON CONFLICT (school_id, staff_id) DO UPDATE
      SET holder_name = EXCLUDED.holder_name, bank_name = EXCLUDED.bank_name, ifsc = EXCLUDED.ifsc,
          account_sealed = EXCLUDED.account_sealed, account_last4 = EXCLUDED.account_last4,
          account_fingerprint = EXCLUDED.account_fingerprint,
          updated_by = EXCLUDED.updated_by, updated_by_name = EXCLUDED.updated_by_name
    RETURNING staff_id, holder_name, bank_name, ifsc, account_sealed, account_last4, updated_by_name, updated_at`)
  return { before: old[0] ? toApi(old[0]) : null, after: toApi(rows[0]!) }
}

/** One person's full account number (the route audits the read first). */
export async function revealBankAccount(
  scope: SchoolScope,
  secrets: AuthSecrets,
  staffId: string,
): Promise<{ account: ApiBankAccount; accountNumber: string }> {
  const { rows } = await scope.tx.execute<BankRow>(sql`${SELECT_BANK} WHERE staff_id = ${staffId}`)
  if (!rows[0]) throw new AppError('not_found', 'No bank account is on file for this person.')
  return {
    account: toApi(rows[0]),
    accountNumber: openAccount(secrets, scope.schoolId, staffId, rows[0].account_sealed),
  }
}

/** The account as the audit log records it. */
export const bankForAudit = (a: ApiBankAccount) => ({
  holder: a.holderName,
  institution: a.bankName,
  branchCode: a.ifsc,
  ending: a.accountLast4,
})
