import { translate } from '@/i18n'
import type { ExamStatus } from '@/mock'
import { gradeOfPct, gradeVariantOf } from '@/data/exams/grading'

// Every grade on the marks screens follows the school's grading scheme (src/data/exams/grading.ts): the API's in a real
// session, CBSE for the mock school.
export { gradeOfPct }
export const gradeVariant = gradeVariantOf

export type ParsedMark = { state: 'empty' } | { state: 'ok'; value: number } | { state: 'error'; message: string }

/** Whole or half marks from 0 to max. Blank means "not entered yet". Messages follow the active language (English in the console). */
export function parseMark(raw: string, max: number): ParsedMark {
  const text = raw.trim()
  if (!text) return { state: 'empty' }
  if (!/^\d+(\.5)?$/.test(text)) return { state: 'error', message: translate('marks', 'error.range', { max }) }
  const value = Number(text)
  if (value > max) return { state: 'error', message: translate('marks', 'error.aboveMax', { max }) }
  return { state: 'ok', value }
}

/** The grade for marks out of max, under the school's scheme (CBSE: A1 91–100 … E below 33). */
export const gradeOf = (value: number, max: number) => gradeOfPct((value / max) * 100)

/** Exam status wording for the exam selector, read in the active language. */
export const EXAM_STATUS_LABEL: Record<ExamStatus, string> = {
  get draft() {
    return translate('marks', 'examStatus.draft')
  },
  get marks_entry() {
    return translate('marks', 'examStatus.marks_entry')
  },
  get moderation() {
    return translate('marks', 'examStatus.moderation')
  },
  get published() {
    return translate('marks', 'examStatus.published')
  },
}

export const round1 = (n: number) => Math.round(n * 10) / 10

export interface MarksStats {
  average: number | null
  highest?: { value: number; names: string[] }
  lowest?: { value: number; names: string[] }
  /** Students with marks */
  present: number
  absent: number
  total: number
}

export function computeStats(scored: { name: string; value: number }[], absent: number, total: number): MarksStats {
  if (!scored.length) return { average: null, present: 0, absent, total }
  const values = scored.map((x) => x.value)
  const hi = Math.max(...values)
  const lo = Math.min(...values)
  return {
    average: values.reduce((a, v) => a + v, 0) / values.length,
    highest: { value: hi, names: scored.filter((x) => x.value === hi).map((x) => x.name) },
    lowest: { value: lo, names: scored.filter((x) => x.value === lo).map((x) => x.name) },
    present: scored.length,
    absent,
    total,
  }
}

/** "Aarav Shah, Diya Rao +2 more" */
export const namesText = (names: string[]) => {
  const shown = names.slice(0, 2).join(', ')
  return names.length > 2 ? translate('marks', 'names.more', { names: shown, count: names.length - 2 }) : shown
}
