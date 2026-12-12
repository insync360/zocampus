import { StyleSheet, View } from 'react-native'
import { attendanceBand, type ApiStudentDay, type DayKind } from '@shared/attendance-office'
import { formatTime } from '@shared/format'
import { useT } from '../../i18n'
import { pSpace, type PTone } from '../../parentTheme'
import { GlassCard, iconFor, PButton, PText, StatusPill } from '../../ui/parent'
import { Loadable, type LoadStatus } from '../Loadable'
import { AttendanceRing } from './homeRing'

const ATT_TEXT: Record<DayKind, [string, PTone]> = {
  present: ['home.att.present', 'good'],
  absent: ['home.att.absent', 'bad'],
  late: ['home.att.late', 'warn'],
  halfday: ['home.att.halfday', 'warn'],
  leave: ['home.att.leave', 'neutral'],
  holiday: ['home.att.holiday', 'neutral'],
}

export interface HomeAttendanceCardProps {
  status: LoadStatus
  error: unknown
  retry: () => void
  /** Today's day kind, or null when no register is in yet. */
  kind: DayKind | null
  todayRecord: ApiStudentDay | undefined
  leaveApplied: boolean
  termPct: number | null
  onApplyLeave: () => void
  /** Attendance is off the tab bar: its calendar, history and leave list open from here. */
  onSeeAll: () => void
}

/**
 * home_dashboard's hero card (card-elevated), with what the app has: "Attendance today" and the term's band pill, the
 * term ring, and today's register (status, register, time, who marked it). An absence with no leave offers "Apply
 * leave"; "See all" opens Attendance.
 */
export function HomeAttendanceCard({
  status,
  error,
  retry,
  kind,
  todayRecord,
  leaveApplied,
  termPct,
  onApplyLeave,
  onSeeAll,
}: HomeAttendanceCardProps) {
  const t = useT('parentCore')
  const c = useT('common')
  const band = termPct == null ? null : attendanceBand(termPct)
  const register = [
    todayRecord?.period ? t('home.feed.periodRegister', { n: todayRecord.period }) : t('home.feed.morningRegister'),
    todayRecord?.markedAt ? formatTime(todayRecord.markedAt) : null,
    todayRecord?.markedBy.name ?? null,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <GlassCard style={styles.card} testID="home-attendance">
      <View style={styles.head}>
        <PText variant="titleLg" accessibilityRole="header" style={styles.grow}>
          {t('native.home.attendanceTitle')}
        </PText>
        {band ? <StatusPill tone={band} dot label={t(`att.band.${band}`)} /> : null}
      </View>
      <Loadable status={status} error={error} retry={retry}>
        <View style={styles.body}>
          <AttendanceRing
            pct={termPct}
            tone={band ?? 'none'}
            caption={t('home.tile.thisTerm')}
            accessibilityLabel={
              termPct == null
                ? `${c('attendance')}: ${t('att.noRecords')}`
                : `${c('attendance')}: ${termPct}% · ${t('home.tile.thisTerm')}`
            }
          />
          <View style={styles.today}>
            {kind ? (
              <>
                <View style={styles.pills}>
                  <StatusPill tone={ATT_TEXT[kind][1]} dot label={t(ATT_TEXT[kind][0])} />
                  {kind === 'absent' && leaveApplied ? (
                    <StatusPill tone="info" label={t('home.feed.leaveApplied')} />
                  ) : null}
                </View>
                <PText variant="bodySm" tone="variant" style={styles.centred}>
                  {register}
                </PText>
              </>
            ) : (
              <PText variant="body" tone="variant" style={styles.centred}>
                {t('native.home.attendanceNotMarked')}
              </PText>
            )}
          </View>
        </View>
        {kind === 'absent' && !leaveApplied ? (
          <PButton label={t('applyLeave')} icon={iconFor('event_available')} onPress={onApplyLeave} />
        ) : null}
      </Loadable>
      <PButton tone="secondary" label={c('seeAll')} onPress={onSeeAll} testID="home-attendance-see-all" />
    </GlassCard>
  )
}

const styles = StyleSheet.create({
  card: { gap: pSpace.lg },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: pSpace.md },
  grow: { flexShrink: 1 },
  // The ring centred, today's register under it, centred.
  body: { alignItems: 'center', gap: pSpace.md, paddingVertical: pSpace.sm },
  today: { alignItems: 'center', gap: pSpace.sm, alignSelf: 'stretch' },
  centred: { textAlign: 'center' },
  pills: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: pSpace.sm },
})
