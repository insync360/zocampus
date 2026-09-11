import type { StatusKey } from '@/lib/design'
import { cbseGrade } from '@/lib/grades'
import type { ExamStatus } from '@/mock'

export type ParsedMark = { state: 'empty' } | { state: 'ok'; value: number } | { state: 'error'; message: string }

/** Whole or half marks from 0 to max. Blank means "not entered yet". */
export function parseMark(raw: string, max: number): ParsedMark {
  const text = raw.trim()
  if (!text) return { state: 'empty' }
  if (!/^\d+(\.5)?$/.test(text)) return { state: 'error', message: `Enter 0 to ${max}` }
  const value = Number(text)
  if (value > max) return { state: 'error', message: `Above max ${max}` }
  return { state: 'ok', value }
}

/** CBSE grade on the percentage (A1 91–100 … E below 33). */
export const gradeOf = (value: number, max: number) => cbseGrade((value / max) * 100)

/** Grade pill colour: A1–B1 good, B2–C2 attention, D and E action (as on the parent Marks tab). */
export function gradeVariant(grade: string): StatusKey {
  if (grade === 'A1' || grade === 'A2' || grade === 'B1') return 'good'
  if (grade === 'D' || grade === 'E') return 'bad'
  return 'warn'
}

export const EXAM_STATUS_LABEL: Record<ExamStatus, string> = {
  draft: 'draft',
  marks_entry: 'marks entry',
  moderation: 'in moderation',
  published: 'published, read-only',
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
export const namesText = (names: string[]) => `${names.slice(0, 2).join(', ')}${names.length > 2 ? ` +${names.length - 2} more` : ''}`
