// zod schemas for the student lifecycle and the year rollover (Prompt 34), mirroring shared/student-lifecycle.ts and
// shared/rollover.ts. Request validation only.
import { z } from 'zod'
import { ROLLOVER_DECISIONS, YEAR_LABEL } from '@shared/rollover'
import { CERTIFICATE_KINDS, WITHDRAWAL_REASONS } from '@shared/student-lifecycle'
import { isoDate } from './people-schemas'

const optionalText = (max: number) => z.string().trim().max(max).optional()

export const certificateBody = z.strictObject({
  kind: z.enum(CERTIFICATE_KINDS),
  conduct: optionalText(60),
  remarks: optionalText(300),
  allowDues: z.boolean().optional(),
})

export const withdrawBody = z.strictObject({
  effectiveOn: isoDate.optional(),
  reasonCode: z.enum(WITHDRAWAL_REASONS),
  note: optionalText(500),
  certificate: certificateBody.optional(),
})

export const reinstateBody = z.strictObject({
  sectionId: z.uuid(),
  rollNo: z.number().int().min(1).max(999).optional(),
  note: z.string().trim().min(3).max(500),
})

export const prepareBody = z.strictObject({
  copyTimetable: z.boolean().optional(),
})

export const decisionsBody = z.strictObject({
  decisions: z
    .array(
      z.strictObject({
        studentId: z.uuid(),
        action: z.enum(ROLLOVER_DECISIONS),
        toSectionId: z.uuid().nullable().optional(),
        note: optionalText(300),
      }),
    )
    .min(1)
    .max(500),
})

export const commitBody = z.strictObject({
  planHash: z.string().regex(/^[0-9a-f]{64}$/),
  confirm: z.string().trim().regex(YEAR_LABEL),
  acknowledged: z.array(z.string().max(40)).max(20),
})
