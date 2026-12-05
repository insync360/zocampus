// How a calendar day looks: its dot colour (the web's DAY_META, from shared/attendance-office.ts) and its label in the
// app's language.
import { useCallback } from 'react'
import { DAY_META, type DayDot, type DayKind } from '@shared/attendance-office'
import { useT } from '../i18n'
import { colors, modules } from '../theme'

export const DOT_COLOR: Record<Exclude<DayDot, 'halfday'>, string> = {
  good: colors.good,
  bad: colors.bad,
  warn: colors.warn,
  leave: modules.students.color,
  holiday: `${colors.ink3}66`,
}

export function dotOf(kind: DayKind): DayDot {
  return DAY_META[kind].dot
}

const COMMON_DAY = {
  present: 'att.present',
  absent: 'att.absent',
  late: 'att.late',
  halfday: 'att.halfDay',
  holiday: 'att.holiday',
} as const

/** A day kind's label: "Present", "Approved leave", ... in the app's language. */
export function useDayLabel(): (kind: DayKind) => string {
  const t = useT('parentCore')
  const c = useT('common')
  return useCallback((kind) => (kind === 'leave' ? t('day.approvedLeave') : c(COMMON_DAY[kind])), [t, c])
}
