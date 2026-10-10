// zod schemas for Prompts 16–18's fees API, mirroring shared/fee-setup.ts, shared/fee-counter.ts and
// shared/fee-concessions.ts. Request validation only: responses are built by the repositories in src/fees. Amounts are
// integer paise, at most ₹1 crore each.
import { z } from 'zod'
import { FEE_FREQUENCIES, FEE_HEAD_CATEGORIES, MAX_AMOUNT_PAISE } from '@shared/fee-ledger'
import { FEE_SETUP_LIMITS } from '@shared/fee-setup'
import { COUNTER_LIMITS, COUNTER_MODES } from '@shared/fee-counter'
import { LATE_FEE_KINDS, LATE_FEE_PERIODS } from '@shared/fee-adjustments'
import { CONCESSION_LIMITS, REFUND_MODES } from '@shared/fee-concessions'
import { isoDate } from './people-schemas'

const paise = z.number().int().min(1).max(MAX_AMOUNT_PAISE)
const yearLabel = z.string().regex(/^\d{4}-\d{2}$/, 'must be like 2026-27')

const head = z.strictObject({
  name: z.string().trim().min(1).max(FEE_SETUP_LIMITS.headName),
  category: z.enum(FEE_HEAD_CATEGORIES),
  amountPaise: paise,
  frequency: z.enum(FEE_FREQUENCIES),
})

const instalment = z.strictObject({
  seq: z.number().int().min(1).max(FEE_SETUP_LIMITS.maxInstalments),
  name: z.string().trim().min(1).max(FEE_SETUP_LIMITS.instalmentName),
  dueDate: isoDate,
})

export const yearQuery = z.object({ year: yearLabel.optional() })
export const classParam = z.object({ classId: z.uuid() })
export const routeParam = z.object({ id: z.uuid() })
export const studentParam = z.object({ studentId: z.uuid() })

export const structureBody = z.strictObject({
  baseVersion: z.number().int().min(1).nullable(),
  heads: z.array(head).min(1).max(FEE_SETUP_LIMITS.maxHeads),
  instalments: z.array(instalment).min(1).max(FEE_SETUP_LIMITS.maxInstalments).optional(),
  copiedFrom: yearLabel.optional(),
})

export const routeFeeBody = z.strictObject({ amountPaise: paise })

export const generateBody = z.strictObject({ classId: z.uuid().optional() })

// ── The counter and day-end (Prompt 17; shared/fee-counter.ts) ──────────────────────────────────────────────────────

const optionalText = (max: number) => z.string().trim().max(max).optional()

export const collectBody = z.strictObject({
  studentId: z.uuid(),
  amountPaise: paise,
  mode: z.enum(COUNTER_MODES),
  reference: optionalText(COUNTER_LIMITS.reference),
  bank: optionalText(COUNTER_LIMITS.bank),
  remarks: optionalText(COUNTER_LIMITS.remarks),
  payerGuardianId: z.uuid().optional(),
})

export const receiptParam = z.object({ id: z.uuid() })

export const cancelBody = z.strictObject({
  reason: z.string().trim().min(COUNTER_LIMITS.minReason).max(COUNTER_LIMITS.reason),
})

export const dayQuery = z.object({ date: isoDate.optional() })

export const closeBody = z.strictObject({ date: isoDate.optional() })

export const closingsQuery = z.object({
  before: isoDate.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
})

export const closingParam = z.object({ id: z.uuid() })

export const depositBody = z.strictObject({
  depositedOn: isoDate,
  amountPaise: paise,
  reference: z.string().trim().min(1).max(COUNTER_LIMITS.depositReference),
  note: optionalText(COUNTER_LIMITS.depositNote),
})

// ── Concessions, late fees and refunds (Prompt 18; shared/fee-concessions.ts) ───────────────────────────────────────

const reasonText = z.string().trim().min(CONCESSION_LIMITS.minReason).max(CONCESSION_LIMITS.reason)
const noteText = z.string().trim().max(CONCESSION_LIMITS.note).optional()
const decision = z.enum(['approved', 'rejected'])

export const ruleKeyParam = z.object({ key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/) })
export const idParam = z.object({ id: z.uuid() })

export const concessionRequestBody = z.strictObject({
  studentId: z.uuid(),
  ruleKey: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  amountPaise: paise.optional(),
  reason: reasonText,
})

export const decisionBody = z.strictObject({ decision, note: noteText })

export const ruleSwitchBody = z.strictObject({ active: z.boolean() })

export const lateFeeRuleBody = z.strictObject({
  baseVersion: z.number().int().min(1).nullable(),
  kind: z.enum(LATE_FEE_KINDS),
  amountPaise: paise.optional(),
  percentBp: z.number().int().min(1).max(10_000).optional(),
  per: z.enum(LATE_FEE_PERIODS),
  graceDays: z.number().int().min(0).max(CONCESSION_LIMITS.maxGraceDays),
  capPaise: paise.optional(),
  active: z.boolean(),
})

export const refundBody = z.strictObject({
  receiptId: z.uuid(),
  amountPaise: paise,
  mode: z.enum(REFUND_MODES),
  reference: optionalText(CONCESSION_LIMITS.reference),
  reason: reasonText,
})

export const refundsQuery = z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional() })
