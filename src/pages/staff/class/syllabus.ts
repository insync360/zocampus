import type { StatusKey } from '@/lib/design'
import { formatDayMonth, parseISODate } from '@/lib/format'
import { TODAY_ISO, type Chapter, type ChapterStatus } from '@/mock'

export const CHAPTER_STATUS: Record<ChapterStatus, { label: string; variant: StatusKey; order: number }> = {
  not_started: { label: 'Not started', variant: 'neutral', order: 0 },
  in_progress: { label: 'In progress', variant: 'warn', order: 1 },
  completed: { label: 'Completed', variant: 'good', order: 2 },
}

/** 0% = not started, 100% = completed, anything between = in progress. */
export const statusFor = (pct: number): ChapterStatus => (pct <= 0 ? 'not_started' : pct >= 100 ? 'completed' : 'in_progress')

/** Past its target end date and not completed. */
export const isOverdue = (c: Pick<Chapter, 'status' | 'targetEnd'>) => c.status !== 'completed' && c.targetEnd < TODAY_ISO

/** "17 Aug – 5 Sep" */
export const targetRange = (c: Pick<Chapter, 'targetStart' | 'targetEnd'>) =>
  `${formatDayMonth(parseISODate(c.targetStart))} – ${formatDayMonth(parseISODate(c.targetEnd))}`

/** Behind by more than 10 points = action, 5–10 = attention, otherwise good. */
export function gapStatus(actualPct: number, expectedPct: number): { gap: number; variant: StatusKey; label: string } {
  const gap = expectedPct - actualPct
  const variant: StatusKey = gap > 10 ? 'bad' : gap >= 5 ? 'warn' : 'good'
  const label = gap > 0 ? `${gap}% behind` : gap < 0 ? `${-gap}% ahead` : 'On track'
  return { gap, variant, label }
}
