// Rows in the payroll tables (migration 0029: salary_templates, salary_template_versions, staff_salary_structures,
// staff_bank_accounts, staff_loans, payroll_adjustments, payroll_runs, payslips, payslip_lines; migration 0032:
// statutory_rules, school_statutory_settings, staff_statutory_ids, staff_tds_entries, payslip_statutory) for a
// leak-suite school.
// The API writes them as app_user inside withSchool; the fixture writes them as the superuser, like ground truth, since
// the leak checks only need rows for both schools to try to reach. The run stays calculated (an open run): the freeze
// of a locked run is payroll.test.ts's subject, not the leak suite's.
import type pg from 'pg'
import { uuidv7 } from '../../../lib/uuid'

export async function loadPayrollFixture(admin: pg.Pool, schoolId: string): Promise<void> {
  const one = async (text: string) => (await admin.query<{ id: string }>(text, [schoolId])).rows[0]!.id
  const staffId = await one('SELECT id FROM staff WHERE school_id = $1 ORDER BY id LIMIT 1')
  const templateId = uuidv7()
  await admin.query(
    `INSERT INTO salary_templates (id, school_id, key, name, basic_min_paise, basic_max_paise)
     VALUES ($1, $2, 'leak', 'Leak structure', 0, 10000000)`,
    [templateId, schoolId],
  )
  await admin.query(
    `INSERT INTO salary_template_versions (id, school_id, template_id, effective_month, components, created_by_name,
                                           created_at)
     VALUES ($1, $2, $3, '2026-04', '[]'::jsonb, 'Leak Fixture', now())`,
    [uuidv7(), schoolId, templateId],
  )
  await admin.query(
    `INSERT INTO staff_salary_structures (id, school_id, staff_id, effective_month, template_id, basic_pay_paise,
                                          created_by_name, created_at)
     VALUES ($1, $2, $3, '2026-04', $4, 3000000, 'Leak Fixture', now())`,
    [uuidv7(), schoolId, staffId, templateId],
  )
  await admin.query(
    `INSERT INTO staff_bank_accounts (school_id, staff_id, holder_name, bank_name, ifsc, account_sealed, account_last4,
                                      account_fingerprint)
     VALUES ($1, $2, 'Leak Holder', 'Leak Bank', 'LEAK0000001', 'v1:leak:only-this-school-may-read-it', '4821',
             repeat('0', 64))`,
    [schoolId, staffId],
  )
  const loanId = uuidv7()
  await admin.query(
    `INSERT INTO staff_loans (id, school_id, staff_id, kind, description, principal_paise, instalment_paise,
                              start_month, created_by_name, created_at)
     VALUES ($1, $2, $3, 'advance', 'Leak advance', 600000, 200000, '2026-10', 'Leak Fixture', now())`,
    [loanId, schoolId, staffId],
  )
  await admin.query(
    `INSERT INTO payroll_adjustments (id, school_id, staff_id, kind, label, reason, amount_paise, created_by_name,
                                      created_at)
     VALUES ($1, $2, $3, 'earning', 'Leak arrears', 'Only this school may read it.', 50000, 'Leak Fixture', now())`,
    [uuidv7(), schoolId, staffId],
  )
  const runId = uuidv7()
  await admin.query(
    `INSERT INTO payroll_runs (id, school_id, month, month_days, created_by_name, created_at)
     VALUES ($1, $2, '2026-10', 31, 'Leak Fixture', now())`,
    [runId, schoolId],
  )
  const payslipId = uuidv7()
  await admin.query(
    `INSERT INTO payslips (id, school_id, run_id, staff_id, month, employee_id, staff_name, joining_date, month_days,
                           paid_half_days, lop_half_days, lop_leave_half_days, lop_attendance_half_days,
                           not_employed_half_days, gross_paise, deductions_paise, net_paise)
     SELECT $1, $2, $3, st.id, '2026-10', st.employee_id, st.name, st.joining_date, 31, 62, 0, 0, 0, 0, 3000000,
            200000, 2800000
       FROM staff st WHERE st.id = $4`,
    [payslipId, schoolId, runId, staffId],
  )
  await admin.query(
    `INSERT INTO payslip_lines (id, school_id, payslip_id, run_id, kind, code, label, amount_paise, full_paise, sort)
     VALUES ($1, $2, $3, $4, 'earning', 'basic', 'Basic', 3000000, 3000000, 0)`,
    [uuidv7(), schoolId, payslipId, runId],
  )
  await admin.query(
    `INSERT INTO payslip_lines (id, school_id, payslip_id, run_id, kind, code, label, amount_paise, sort, loan_id)
     VALUES ($1, $2, $3, $4, 'deduction', 'loan', 'Leak advance', 200000, 1, $5)`,
    [uuidv7(), schoolId, payslipId, runId, loanId],
  )
  // Migration 0032 (Prompt 30).
  await admin.query(
    `INSERT INTO statutory_rules (id, school_id, kind, effective_month, rule, created_by_name, created_at)
     VALUES ($1, $2, 'esi', '2026-10', '{"enabled": false, "employeeBp": 75, "employerBp": 325,
             "wageCeilingPaise": 2100000, "rounding": "up_rupee", "dueDay": null}'::jsonb, 'Leak Fixture', now())`,
    [uuidv7(), schoolId],
  )
  await admin.query(`INSERT INTO school_statutory_settings (school_id, tan) VALUES ($1, 'LEAK12345K')`, [schoolId])
  await admin.query(
    `INSERT INTO staff_statutory_ids (school_id, staff_id, pan_sealed, pan_last4, pan_fingerprint)
     VALUES ($1, $2, 'v1:leak:only-this-school-may-read-it', '234K', repeat('1', 64))`,
    [schoolId, staffId],
  )
  await admin.query(
    `INSERT INTO staff_tds_entries (school_id, staff_id, month, amount_paise, updated_by_name, updated_at)
     VALUES ($1, $2, '2026-10', 150000, 'Leak Fixture', now())`,
    [schoolId, staffId],
  )
  await admin.query(
    `INSERT INTO payslip_statutory (id, school_id, payslip_id, run_id, staff_id, for_month, own, pf_applies, esi_applies,
                                    pt_applies, gross_wages_paise, pf_wages_paise, eps_wages_paise, edli_wages_paise,
                                    pf_employee_paise, eps_employer_paise, epf_employer_paise, esi_wages_paise,
                                    esi_employee_paise, esi_employer_paise, pt_paise)
     VALUES ($1, $2, $3, $4, $5, '2026-10', true, false, false, false, 3000000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)`,
    [uuidv7(), schoolId, payslipId, runId, staffId],
  )
}
