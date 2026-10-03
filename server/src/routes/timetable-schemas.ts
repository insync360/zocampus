// zod schemas for the timetable API (Prompt 12), mirroring shared/timetable.ts. Request validation only: responses
// are built by the repositories in src/timetable.
import { z } from 'zod'
import { MAX_PERIODS } from '@shared/timetable'
import { isoDate } from './people-schemas'

const day = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6)])
const period = z.number().int().min(1).max(MAX_PERIODS)
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM')

/** The most cells one save may touch: a whole section's week is 6 × 12, a copy also clears the target's. */
const MAX_CELLS = 2 * 6 * MAX_PERIODS

const cellRef = z.object({ sectionId: z.uuid(), day, period }).strict()

export const cellsBody = z
  .object({
    cells: z
      .array(
        cellRef
          .extend({
            subjectId: z.uuid(),
            teacherId: z.uuid(),
            room: z.string().trim().min(1).max(60).nullable().optional(),
          })
          .strict(),
      )
      .max(MAX_CELLS),
    clear: z.array(cellRef).max(MAX_CELLS),
  })
  .strict()
  .refine((b) => b.cells.length + b.clear.length > 0, 'Nothing to save.')

export const subjectTeacherBody = z
  .object({ sectionId: z.uuid(), subjectId: z.uuid(), teacherId: z.uuid().nullable() })
  .strict()

export const settingsBody = z
  .object({
    periodsPerDay: z.number().int().min(2).max(MAX_PERIODS),
    bells: z
      .array(z.object({ period, startTime: hhmm, endTime: hhmm }).strict())
      .min(1)
      .max(MAX_PERIODS),
    lunchAfter: z.number().int().min(1).max(MAX_PERIODS),
    lunch: z.object({ startTime: hhmm, endTime: hhmm }).strict(),
    workingDays: z.array(day).min(1).max(6),
  })
  .strict()

export const newSubstitutionBody = z
  .object({ date: isoDate, sectionId: z.uuid(), period, substituteId: z.uuid() })
  .strict()

export const notifyBody = z.object({ date: isoDate }).strict()

/** A date range for substitutions (defaults to today, IST). */
export const rangeQuery = z.object({ from: isoDate.optional(), to: isoDate.optional() })

export const freeTeachersQuery = z.object({
  date: isoDate,
  period: z.coerce.number().int().min(1).max(MAX_PERIODS),
  subjectId: z.uuid(),
})

export const substitutionsQuery = z.object({ date: isoDate })
