// Rows in the student lifecycle's and the year rollover's tables (migration 0033: student_lifecycle_events,
// student_certificates, rollover_runs, rollover_decisions, rollover_fee_carries) for a leak-suite school. The API
// writes them as app_user inside withSchool; the fixture writes them as the superuser, like ground truth, since the
// leak checks only need rows for both schools to try to reach. Loaded after the fees fixture: a carried balance names
// a fee account of each year.
import type pg from 'pg'
import { uuidv7 } from '../../../lib/uuid'

export async function loadLifecycleFixture(admin: pg.Pool, schoolId: string): Promise<void> {
  const one = async <T extends Record<string, unknown>>(text: string, params: unknown[] = [schoolId]) =>
    (await admin.query<T>(text, params)).rows[0]!
  const from = await one<{ id: string }>('SELECT id FROM academic_years WHERE school_id = $1 AND is_current')
  // The year after, made ready but not rolled into.
  const toId = uuidv7()
  await admin.query(
    `INSERT INTO academic_years (id, school_id, label, starts_on, ends_on, is_current)
     VALUES ($1, $2, '2027-28', '2027-04-01', '2028-03-31', false)`,
    [toId, schoolId],
  )
  const runId = uuidv7()
  await admin.query(
    `INSERT INTO rollover_runs (id, school_id, from_year_id, to_year_id, status, prepared_by_name)
     VALUES ($1, $2, $3, $4, 'draft', 'Leak Fixture')`,
    [runId, schoolId, from.id, toId],
  )
  // The student is picked by student id, never by account id: the fees fixture makes the accounts in one burst, and
  // uuidv7 ids made in the same millisecond sort by their random bits, so "the first account" was a different student
  // on each run. The last student, not the first: the privacy suites erase the first student (privacy-harness
  // loadEverything) and expect it to have no lifecycle history until it is withdrawn.
  const account = await one<{ id: string; student_id: string; class_id: string }>(
    `SELECT a.id, a.student_id, f.class_id FROM fee_accounts a JOIN fee_structures f ON f.id = a.structure_id
      WHERE a.school_id = $1 AND a.academic_year_id = $2 ORDER BY a.student_id DESC, a.id LIMIT 1`,
    [schoolId, from.id],
  )
  await admin.query(
    `INSERT INTO rollover_decisions (school_id, run_id, student_id, action, note, decided_by_name)
     VALUES ($1, $2, $3, 'detain', 'Only this school may read it.', 'Leak Fixture')`,
    [schoolId, runId, account.student_id],
  )
  const eventId = uuidv7()
  await admin.query(
    `INSERT INTO student_lifecycle_events (id, school_id, student_id, kind, effective_on, from_status, to_status,
                                           academic_year_id, note, txid, created_by_name)
     VALUES ($1, $2, $3, 'admitted', '2026-06-01', NULL, 'active', $4, 'Only this school may read it.', 0,
             'Leak Fixture')`,
    [eventId, schoolId, account.student_id, from.id],
  )
  // A certificate carries the number just taken from its series: a series of its own, one number in.
  await admin.query(
    `INSERT INTO number_series (id, school_id, kind, financial_year, next_value) VALUES ($1, $2, 'tc', '2019-20', 2)`,
    [uuidv7(), schoolId],
  )
  await admin.query(
    `INSERT INTO student_certificates (id, school_id, student_id, kind, financial_year, seq, certificate_no,
                                       lifecycle_event_id, issued_on, data, issued_by_name)
     VALUES ($1, $2, $3, 'transfer', '2019-20', 1, 'TC/2019-20/001', $4, '2026-10-01',
             '{"remarks": "Only this school may read it."}'::jsonb, 'Leak Fixture')`,
    [uuidv7(), schoolId, account.student_id, eventId],
  )
  // A balance carried into the new year: an account there (under a structure of that year) and its opening entry.
  const structureId = uuidv7()
  await admin.query(
    `INSERT INTO fee_structures (id, school_id, academic_year_id, class_id, version, source, created_by_name)
     VALUES ($1, $2, $3, $4, 1, 'seed', 'Leak Fixture')`,
    [structureId, schoolId, toId, account.class_id],
  )
  const toAccountId = uuidv7()
  await admin.query(
    `INSERT INTO fee_accounts (id, school_id, student_id, academic_year_id, structure_id, created_by_name)
     VALUES ($1, $2, $3, $4, $5, 'Leak Fixture')`,
    [toAccountId, schoolId, account.student_id, toId, structureId],
  )
  const entryId = uuidv7()
  await admin.query(
    `INSERT INTO ledger_entries (id, school_id, account_id, entry_type, amount_paise, effective_on, description,
                                 created_by_name)
     VALUES ($1, $2, $3, 'opening_balance', 250000, '2027-04-01', 'Balance brought forward from 2026-27',
             'Leak Fixture')`,
    [entryId, schoolId, toAccountId],
  )
  await admin.query(
    `INSERT INTO rollover_fee_carries (id, school_id, run_id, student_id, from_account_id, to_account_id, amount_paise,
                                       ledger_entry_id)
     VALUES ($1, $2, $3, $4, $5, $6, 250000, $7)`,
    [uuidv7(), schoolId, runId, account.student_id, account.id, toAccountId, entryId],
  )
}
