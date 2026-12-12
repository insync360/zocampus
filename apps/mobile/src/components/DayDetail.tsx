import { StyleSheet, View } from 'react-native'
import { dayKindOf, type ApiStudentDay, type DayKind } from '@shared/attendance-office'
import { formatDate, formatTime, parseISODate, type FormatLang } from '@shared/format'
import { useT } from '../i18n'
import { pColors, pRadii, pSpace } from '../parentTheme'
import { GlassCard, PButton, PText } from '../ui/parent'
import { useDayLabel } from './dayKind'
import { PDot } from './parent/attendanceCalendar'

export interface DayDetailProps {
  iso: string
  lang: FormatLang
  today: string
  day: ApiStudentDay | undefined
  leave: { reason: string; note: string | null; status: 'pending' | 'approved' | 'declined' } | undefined
  holiday: string | undefined
  reasonLabel: (reason: string) => string
  statusLabel: (status: 'pending' | 'approved' | 'declined') => string
  /** Opens the leave sheet for this date (an absence with no reason). */
  onAddReason: () => void
}

/** The day detail (no export: drawn as the attendance cards). What a tapped day says: its status, when it was marked, the holiday or the leave request, and "Add a reason". */
export function DayDetail({
  iso,
  lang,
  today,
  day,
  leave,
  holiday,
  reasonLabel,
  statusLabel,
  onAddReason,
}: DayDetailProps) {
  const t = useT('parentCore')
  const dayLabel = useDayLabel()
  const kind: DayKind | null = iso > today ? null : day ? dayKindOf(day.status, leave) : holiday ? 'holiday' : null
  if (!kind) return null
  return (
    <GlassCard style={styles.card} testID="day-detail">
      <PText variant="titleLg" accessibilityRole="header">
        {formatDate(parseISODate(iso), { year: true, lang })}
      </PText>
      <View style={styles.row}>
        <PDot kind={kind} size={10} />
        <PText variant="labelLg">
          {kind === 'leave' && leave ? `${dayLabel(kind)}: ${reasonLabel(leave.reason)}` : dayLabel(kind)}
        </PText>
      </View>
      {day?.markedAt ? (
        <PText variant="bodySm" tone="variant">
          {t('cal.marked', { time: formatTime(day.markedAt) })}
        </PText>
      ) : null}
      {kind === 'holiday' && holiday ? <PText variant="body">{t('cal.holidayClosed', { holiday })}</PText> : null}
      {leave ? (
        <View style={styles.leave}>
          <PText variant="labelLg">{reasonLabel(leave.reason)}</PText>
          {leave.note ? <PText variant="body">{leave.note}</PText> : null}
          <PText variant="bodySm" tone="variant">
            {t('cal.leaveRequest', { status: statusLabel(leave.status) })}
          </PText>
        </View>
      ) : kind === 'absent' ? (
        <View style={styles.leave}>
          <PText variant="body" tone="variant">
            {t('cal.noReason')}
          </PText>
          <PButton tone="secondary" label={t('cal.addReason')} onPress={onAddReason} />
        </View>
      ) : null}
    </GlassCard>
  )
}

const styles = StyleSheet.create({
  card: { gap: pSpace.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: pSpace.sm },
  // The leave request or the missing reason, on a surface-container-low tile as the export's nested blocks.
  leave: {
    gap: pSpace.sm,
    marginTop: pSpace.xs,
    padding: pSpace.md,
    borderRadius: pRadii.md,
    backgroundColor: pColors.surfaceContainerLow,
  },
})
