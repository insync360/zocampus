// zod schemas for Prompt 30's statutory API, mirroring shared/statutory.ts and shared/statutory-rules.ts. Request
// validation only: responses are built by the repositories in src/payroll.
import { z } from 'zod'
import { PAY_MAX_PAISE, PAYROLL_MONTH } from '@shared/payroll'
import {
  ESI_IP,
  FINANCIAL_YEAR,
  isFinancialYear,
  PAN,
  PT_REGISTRATION,
  RULE_NOTE_MAX,
  STATUTORY_EXPORT_KINDS,
  TAN,
  TDS_NOTE_MAX,
  UAN,
  IDENTIFIER_FIELDS,
} from '@shared/statutory'
import {
  PT_SLABS_MAX,
  ruleProblem,
  STATUTORY_KINDS,
  STATUTORY_ROUNDINGS,
  STATUTORY_STATE_MAX,
  type StatutoryKind,
  type StatutoryRuleByKind,
} from '@shared/statutory-rules'
import { AppError } from '../lib/errors'

const month = z.string().regex(PAYROLL_MONTH, 'must be YYYY-MM')
const paise = z.number().int().min(0).max(PAY_MAX_PAISE)
const basisPoints = z.number().int().min(0).max(10_000)
const dueDay = z.number().int().min(1).max(28).nullable()
const rounding = z.enum(STATUTORY_ROUNDINGS)

export const byKind = z.object({ kind: z.enum(STATUTORY_KINDS) })

const epfRule = z.strictObject({
  enabled: z.boolean(),
  employeeBp: basisPoints,
  employerBp: basisPoints,
  epsBp: basisPoints.nullable(),
  wageCeilingPaise: paise,
  wageCodes: z
    .array(z.string().regex(/^[a-z][a-z0-9_]{0,23}$/))
    .min(1)
    .max(24),
  rounding,
  dueDay,
})

const esiRule = z.strictObject({
  enabled: z.boolean(),
  employeeBp: basisPoints,
  employerBp: basisPoints,
  wageCeilingPaise: paise,
  rounding,
  dueDay,
})

const ptRule = z.strictObject({
  enabled: z.boolean(),
  // Saved under the state on the school's profile, whatever is sent.
  state: z.string().trim().max(STATUTORY_STATE_MAX).optional().default(''),
  slabs: z
    .array(
      z.strictObject({
        fromPaise: paise,
        amountPaise: paise,
        monthAmounts: z.record(z.string().regex(/^(0[1-9]|1[0-2])$/), paise).optional(),
      }),
    )
    .max(PT_SLABS_MAX),
  dueDay,
})

const RULE_SCHEMA = { epf: epfRule, esi: esiRule, pt: ptRule } as const

/** A rule change's body for a kind, or 400 saying what is wrong. */
export function ruleBodyFor<K extends StatutoryKind>(
  kind: K,
  json: unknown,
): { effectiveMonth: string; rule: StatutoryRuleByKind[K]; note?: string | null } {
  const ruleSchema: z.ZodType = RULE_SCHEMA[kind]
  const parsed = z
    .strictObject({
      effectiveMonth: month,
      rule: ruleSchema,
      note: z.string().trim().max(RULE_NOTE_MAX).nullable().optional(),
    })
    .safeParse(json)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new AppError('bad_request', `${issue?.path.join('.') || 'body'}: ${issue?.message ?? 'not valid'}`, {
      details: { issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
    })
  }
  const rule = parsed.data.rule as StatutoryRuleByKind[K]
  // Professional tax takes its state from the school (checked again when it is saved): the rest is checked here.
  if (kind !== 'pt') {
    const problem = ruleProblem(kind, rule)
    if (problem) throw new AppError('bad_request', problem)
  }
  return { effectiveMonth: parsed.data.effectiveMonth, rule, note: parsed.data.note }
}

export const settingsBody = z.strictObject({
  tan: z.string().regex(TAN, 'must be a TAN, like BLRA12345B').nullable(),
  ptRegistration: z.string().regex(PT_REGISTRATION, 'capitals, digits, / and -; 5 to 25 characters').nullable(),
})

export const identifiersBody = z
  .strictObject({
    pan: z.string().regex(PAN, 'must be a PAN, like ABCDE1234F').nullable().optional(),
    uan: z.string().regex(UAN, 'must be twelve digits').nullable().optional(),
    esiIp: z.string().regex(ESI_IP, 'must be ten digits').nullable().optional(),
  })
  .refine((b) => b.pan !== undefined || b.uan !== undefined || b.esiIp !== undefined, 'nothing to save')

export const revealBody = z.strictObject({ field: z.enum(IDENTIFIER_FIELDS) })

export const tdsEntryBody = z.strictObject({
  month,
  amountPaise: paise.nullable(),
  note: z.string().trim().max(TDS_NOTE_MAX).nullable().optional(),
})

const fy = z.string().regex(FINANCIAL_YEAR).refine(isFinancialYear, 'must be a financial year, like 2026-27')

export const fyQuery = z.object({ fy: fy.optional() })

export const exportBody = z.strictObject({
  kind: z.enum(STATUTORY_EXPORT_KINDS),
  runId: z.uuid().optional(),
  forMonth: month.optional(),
  fy: fy.optional(),
  quarter: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
  staffId: z.uuid().optional(),
})
