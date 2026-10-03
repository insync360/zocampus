// zod schemas for Prompt 16's fees API, mirroring shared/fee-setup.ts. Request validation only: responses are built by
// the repositories in src/fees. Amounts are integer paise, at most ₹1 crore each.
import { z } from 'zod'
import { FEE_FREQUENCIES, FEE_HEAD_CATEGORIES, MAX_AMOUNT_PAISE } from '@shared/fee-ledger'
import { FEE_SETUP_LIMITS } from '@shared/fee-setup'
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
