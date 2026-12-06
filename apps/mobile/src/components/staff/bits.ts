import type { StatusKey } from '@shared/types/status'
import type { ChapterStatus } from '@shared/learning'

/** The pill colour of a chapter's status (the web's CHAPTER_STATUS). */
export const statusVariant = (status: ChapterStatus): StatusKey => (status === 'completed' ? 'good' : status === 'in_progress' ? 'warn' : 'neutral')

/** Behind by more than 10 points = action, 5 to 10 = attention, otherwise good (the web's gapStatus). */
export const gapVariant = (gap: number): StatusKey => (gap > 10 ? 'bad' : gap >= 5 ? 'warn' : 'good')
