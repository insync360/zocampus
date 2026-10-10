import type { StatusKey } from '@/lib/design'
import { formatDayMonth, parseISODate } from '@/lib/format'
import { translate } from '@/i18n'
import { learningToday, type Chapter, type ChapterStatus } from '@/mock'

/**
 * Chapter status metadata, shared with the principal's and the console's academics screens. `label` is read when it
 * is used, so it follows the active language (the console always gets English).
 */
export const CHAPTER_STATUS: Record<ChapterStatus, { readonly label: string; variant: StatusKey; order: number }> = {
  not_started: {
    get label() {
      return translate('teacher', 'chapter.not_started')
    },
    variant: 'neutral',
    order: 0,
  },
  in_progress: {
    get label() {
      return translate('teacher', 'chapter.in_progress')
    },
    variant: 'warn',
    order: 1,
  },
  completed: {
    get label() {
      return translate('teacher', 'chapter.completed')
    },
    variant: 'good',
    order: 2,
  },
}

/** 0% = not started, 100% = completed, anything between = in progress. */
export const statusFor = (pct: number): ChapterStatus => (pct <= 0 ? 'not_started' : pct >= 100 ? 'completed' : 'in_progress')

/** Past its target end date and not completed. */
export const isOverdue = (c: Pick<Chapter, 'status' | 'targetEnd'>) => c.status !== 'completed' && c.targetEnd < learningToday()

/** "17 Aug – 5 Sep" */
export const targetRange = (c: Pick<Chapter, 'targetStart' | 'targetEnd'>) =>
  `${formatDayMonth(parseISODate(c.targetStart))} – ${formatDayMonth(parseISODate(c.targetEnd))}`

/** Behind by more than 10 points = action, 5–10 = attention, otherwise good. The label is in the active language. */
export function gapStatus(actualPct: number, expectedPct: number): { gap: number; variant: StatusKey; label: string } {
  const gap = expectedPct - actualPct
  const variant: StatusKey = gap > 10 ? 'bad' : gap >= 5 ? 'warn' : 'good'
  const label =
    gap > 0 ? translate('teacher', 'gap.behind', { n: gap }) : gap < 0 ? translate('teacher', 'gap.ahead', { n: -gap }) : translate('teacher', 'gap.onTrack')
  return { gap, variant, label }
}
