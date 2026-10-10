// zod schemas for Prompt 29's payroll API, mirroring shared/payroll.ts. Request validation only: responses are built by
// the repositories in src/payroll.
import { z } from 'zod'
import {
  ADJUSTMENT_LABEL_MAX,
  BANK_ACCOUNT_NUMBER,
  BANK_HOLDER_MAX,
  BANK_NAME_MAX,
  COMPONENT_CODE,
  COMPONENT_NAME_MAX,
  IFSC,
  LOAN_DESCRIPTION_MAX,
  LOAN_KINDS,
  PAY_MAX_PAISE,
  PAYROLL_MONTH,
  PAYROLL_REASON_MAX,
  TEMPLATE_COMPONENTS_MAX,
  TEMPLATE_KEY,
  TEMPLATE_SUMMARY_MAX,
} from '@shared/payroll'
import { isoDate } from './people-schemas'

const month = z.string().regex(PAYROLL_MONTH, 'must be YYYY-MM')
const paise = z.number().int().min(0).max(PAY_MAX_PAISE)
const amount = z.number().int().min(1).max(PAY_MAX_PAISE)

export const byId = z.object({ id: z.uuid() })
export const byStaffId = z.object({ staffId: z.uuid() })
export const byTemplateKey = z.object({ key: z.string().regex(TEMPLATE_KEY) })
export const byRun = z.strictObject({ runId: z.uuid() })
export const monthQuery = z.object({ month })
export const staffQuery = z.object({ staffId: z.uuid() })

const component = z.strictObject({
  code: z.string().regex(COMPONENT_CODE),
  name: z.string().trim().min(1).max(COMPONENT_NAME_MAX),
  type: z.enum(['earning', 'deduction']),
  pay: z.enum(['fixed', 'variable', 'claim']),
  calc: z.enum(['percent_of_basic', 'amount']),
  value: paise,
  capPaise: paise.nullable().optional(),
  minGrossPaise: paise.nullable().optional(),
})

export const templateChangeBody = z.strictObject({
  effectiveMonth: month,
  components: z.array(component).max(TEMPLATE_COMPONENTS_MAX),
  summary: z.string().trim().max(TEMPLATE_SUMMARY_MAX).nullable().optional(),
})

export const assignStructureBody = z.strictObject({
  templateKey: z.string().regex(TEMPLATE_KEY).nullable(),
  effectiveMonth: month,
  basicPayPaise: paise.optional(),
  tdsMonthlyPaise: paise.optional(),
})

export const bankAccountBody = z.strictObject({
  holderName: z.string().trim().min(1).max(BANK_HOLDER_MAX),
  bankName: z.string().trim().min(1).max(BANK_NAME_MAX),
  ifsc: z.string().regex(IFSC, 'must be an IFSC code, like HDFC0001234'),
  accountNumber: z.string().regex(BANK_ACCOUNT_NUMBER, 'must be 9 to 18 digits'),
})

export const loanBody = z.strictObject({
  staffId: z.uuid(),
  kind: z.enum(LOAN_KINDS),
  description: z.string().trim().min(1).max(LOAN_DESCRIPTION_MAX),
  principalPaise: amount,
  instalmentPaise: amount,
  startMonth: month,
})

export const cancelBody = z.strictObject({ reason: z.string().trim().min(3).max(PAYROLL_REASON_MAX) })

export const adjustmentBody = z.strictObject({
  staffId: z.uuid(),
  kind: z.enum(['earning', 'deduction']),
  label: z.string().trim().min(1).max(ADJUSTMENT_LABEL_MAX),
  amountPaise: amount,
  reason: z.string().trim().min(3).max(PAYROLL_REASON_MAX),
  forMonth: month.nullable().optional(),
})

export const adjustmentListQuery = z.object({ status: z.enum(['pending', 'applied', 'cancelled']).optional() })

export const createRunBody = z.strictObject({ month })

export const lockRunBody = z.strictObject({
  expectedDigest: z.string().regex(/^[0-9a-f]{64}$/),
  expectedNetPaise: z.number().int(),
  expectedHeadcount: z.number().int().min(0),
  payDate: isoDate.optional(),
})
