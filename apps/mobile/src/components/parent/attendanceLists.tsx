import { StyleSheet, View } from 'react-native'
import { DAY_META, leaveCoveringDay, type ApiLeaveRequest, type ApiStudentDay } from '@shared/attendance-office'
import { formatDate, parseISODate, type FormatLang } from '@shared/format'
import { useT } from '../../i18n'
import { pSpace } from '../../parentTheme'
import { GlassCard, PListRow, PText, StatusPill } from '../../ui/parent'
import { useDayLabel } from '../dayKind'
import { PEmptyState } from './homeEmpty'

type LeaveStatus = 'pending' | 'approved' | 'declined'

function CardTitle({ title, aside }: { title: string; aside?: string }) {
  return (
    <View style={styles.head}>
      <PText variant="titleLg" accessibilityRole="header" style={styles.grow}>
        {title}
      </PText>
      {aside ? (
        <PText variant="labelSm" tone="variant">
          {aside}
        </PText>
      ) : null}
    </View>
  )
}

/** "Recent absences" (the export's card): the date, the reason or "No reason recorded", the day's pill. Tap to see it. */
export function AbsencesCard({
  absences,
  leaves,
  lang,
  childName,
  reasonLabel,
  onOpenDay,
  onApplyLeave,
}: {
  absences: readonly ApiStudentDay[]
  leaves: readonly ApiLeaveRequest[]
  lang: FormatLang
  childName: string
  reasonLabel: (reason: string) => string
  onOpenDay: (iso: string) => void
  onApplyLeave: () => void
}) {
  const t = useT('parentCore')
  const dayLabel = useDayLabel()
  return (
    <GlassCard style={styles.card}>
      <CardTitle title={t('att.recentAbsences')} />
      {absences.length ? (
        absences.map((d) => {
          const lv = leaveCoveringDay(leaves, d.date)
          const kind = lv?.status === 'approved' && d.status !== 'halfday' ? 'leave' : d.status
          const why = lv
            ? `${reasonLabel(lv.reason)}${lv.status === 'pending' ? ` · ${t('att.waitingSuffix')}` : ''}`
            : t('att.noReason')
          return (
            <PListRow
              key={d.date}
              title={formatDate(parseISODate(d.date), { lang })}
              subtitle={why}
              onPress={() => onOpenDay(d.date)}
              trailing={<StatusPill tone={DAY_META[kind].pill} label={dayLabel(kind)} />}
            />
          )
        })
      ) : (
        <PEmptyState
          title={t('att.noAbsencesTitle')}
          description={t('att.noAbsencesDesc', { name: childName })}
          action={{ label: t('applyLeave'), onPress: onApplyLeave }}
        />
      )}
    </GlassCard>
  )
}

/** The leave requests, newest first, each with its status pill (no export: drawn as "Recent absences"). */
export function LeaveRequestsCard({
  requests,
  lang,
  childName,
  reasonLabel,
  statusLabel,
  onApplyLeave,
}: {
  requests: readonly ApiLeaveRequest[]
  lang: FormatLang
  childName: string
  reasonLabel: (reason: string) => string
  statusLabel: (s: LeaveStatus) => string
  onApplyLeave: () => void
}) {
  const t = useT('parentCore')
  const range = (from: string, to: string) =>
    from === to
      ? formatDate(parseISODate(from), { lang })
      : t('range', { from: formatDate(parseISODate(from), { lang }), to: formatDate(parseISODate(to), { lang }) })
  return (
    <GlassCard style={styles.card}>
      <CardTitle title={`${t('att.leaveRequests')}${requests.length ? ` (${requests.length})` : ''}`} />
      {requests.length ? (
        requests.map((l) => (
          <PListRow
            key={l.id}
            title={range(l.from, l.to)}
            subtitle={`${reasonLabel(l.reason)}${l.note ? ` · ${l.note}` : ''} · ${t('att.requested', { date: formatDate(parseISODate(l.appliedOn), { lang }) })}`}
            trailing={
              <StatusPill
                tone={l.status === 'approved' ? 'good' : l.status === 'declined' ? 'bad' : 'info'}
                label={statusLabel(l.status)}
              />
            }
          />
        ))
      ) : (
        <PEmptyState
          title={t('att.noRequestsTitle')}
          description={t('att.noRequestsDesc', { name: childName })}
          action={{ label: t('applyLeave'), onPress: onApplyLeave }}
        />
      )}
    </GlassCard>
  )
}

const styles = StyleSheet.create({
  card: { gap: pSpace.sm },
  head: { flexDirection: 'row', alignItems: 'center', gap: pSpace.md, marginBottom: pSpace.xs },
  grow: { flex: 1 },
})
