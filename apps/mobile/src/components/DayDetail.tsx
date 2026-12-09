import { StyleSheet, View } from 'react-native'
import { dayKindOf, type ApiStudentDay, type DayKind } from '@shared/attendance-office'
import { formatDate, formatTime, parseISODate, type FormatLang } from '@shared/format'
import { useT } from '../i18n'
import { Button, Card, Text } from '../ui'
import { useDayLabel } from './dayKind'
import { Dot } from './MonthCalendar'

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

/** What a tapped day says: its status, when it was marked, the holiday or the leave request, and "Add a reason". */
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
    <Card style={styles.card}>
      <Text variant="heading" accessibilityRole="header">
        {formatDate(parseISODate(iso), { year: true, lang })}
      </Text>
      <View style={styles.row}>
        <Dot kind={kind} />
        <Text variant="label">
          {kind === 'leave' && leave ? `${dayLabel(kind)}: ${reasonLabel(leave.reason)}` : dayLabel(kind)}
        </Text>
      </View>
      {day?.markedAt ? (
        <Text variant="caption" tone="ink3">
          {t('cal.marked', { time: formatTime(day.markedAt) })}
        </Text>
      ) : null}
      {kind === 'holiday' && holiday ? <Text variant="body">{t('cal.holidayClosed', { holiday })}</Text> : null}
      {leave ? (
        <View style={styles.leave}>
          <Text variant="label">{reasonLabel(leave.reason)}</Text>
          {leave.note ? <Text variant="body">{leave.note}</Text> : null}
          <Text variant="caption" tone="ink3">
            {t('cal.leaveRequest', { status: statusLabel(leave.status) })}
          </Text>
        </View>
      ) : kind === 'absent' ? (
        <View style={styles.leave}>
          <Text variant="body" tone="ink3">
            {t('cal.noReason')}
          </Text>
          <Button tone="secondary" label={t('cal.addReason')} onPress={onAddReason} />
        </View>
      ) : null}
    </Card>
  )
}

const styles = StyleSheet.create({
  card: { gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  leave: { gap: 8, marginTop: 4 },
})
