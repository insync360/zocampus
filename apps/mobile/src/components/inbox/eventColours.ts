import { CALENDAR_EVENT_TONE, type CalendarEventType } from '@shared/circulars'
import { pColors } from '../../parentTheme'
import { modules } from '../../theme'

const NEUTRAL = { fg: pColors.onSurfaceVariant, bg: pColors.surfaceContainer, dot: pColors.outline }

/**
 * The colours of an event type: its module's colour and tint (the calendar's one colour rule, CALENDAR_EVENT_TONE,
 * shared with the web and Home), or the parent palette's neutral for a holiday. A type this app doesn't know yet (a
 * newer server) is neutral too, never a crash.
 */
export function eventColours(type: CalendarEventType | string): { fg: string; bg: string; dot: string } {
  const tone = Object.prototype.hasOwnProperty.call(CALENDAR_EVENT_TONE, type)
    ? CALENDAR_EVENT_TONE[type as CalendarEventType]
    : 'neutral'
  if (tone === 'neutral') return NEUTRAL
  const m = modules[tone]
  return { fg: m.color, bg: m.tint, dot: m.color }
}
