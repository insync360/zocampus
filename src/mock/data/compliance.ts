// Compliance fixtures (Prompt 28): facts the school files that don't exist elsewhere in the data. The counts in the
// compliance checks (1,250 students, 75 teachers, 32 sections, RTE seats, payroll totals, missing APAAR IDs…) are worked
// out from the other fixtures by the selectors; this file only adds what's missing from them.
import type { ComplianceReportId } from '../types'

export const SCHOOL_CODES = {
  udise: '29200813407',
  cbseAffiliation: '830412',
  cbseSchoolNo: '45123',
  state: 'Karnataka',
  district: 'Bengaluru Urban',
}

/** When the school profile and infrastructure section of UDISE+ was last updated. */
export const UDISE_PROFILE_UPDATED = '2026-08-12'

/** Karnataka reimburses each RTE seat at a fixed amount a year. */
export const RTE_REIMBURSEMENT_PER_CHILD = 16_000

/** Families yet to hand in this year's income certificate (the RTE claim needs one per child). */
export const RTE_INCOME_CERTIFICATES_PENDING = 3

/** The fee-regulation return needs the audited 2025-26 accounts; the auditor's report is due on 20 Sep. */
export const AUDITED_ACCOUNTS = { fy: '2025-26', uploaded: false, dueOn: '2026-09-20' }

/** The fee-regulation cap on a year's increase. */
export const FEE_INCREASE_CAP = 0.15

/** When each filing is due (the inspection pack is prepared on request). */
export const COMPLIANCE_DUE: Record<ComplianceReportId, string | undefined> = {
  udise: '2026-09-30',
  'cbse-loc': '2026-10-15',
  rte: '2026-10-31',
  'payroll-filings': '2026-10-15',
  'fee-return': '2026-09-30',
  inspection: undefined,
}
