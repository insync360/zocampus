import type { StatusKey } from './types/status'

/** CBSE 8-point grade from a percentage (0–100). */
export function cbseGrade(pct: number): string {
  if (pct >= 91) return 'A1'
  if (pct >= 81) return 'A2'
  if (pct >= 71) return 'B1'
  if (pct >= 61) return 'B2'
  if (pct >= 51) return 'C1'
  if (pct >= 41) return 'C2'
  if (pct >= 33) return 'D'
  return 'E'
}

/** Grade pill colour, the one rule every marks screen uses: A1–B1 good, B2–C2 attention, D and E action. */
export function gradeVariant(grade: string): StatusKey {
  if (grade === 'A1' || grade === 'A2' || grade === 'B1') return 'good'
  if (grade === 'D' || grade === 'E') return 'bad'
  return 'warn'
}
