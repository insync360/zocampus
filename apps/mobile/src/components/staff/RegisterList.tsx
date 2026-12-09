// "Take attendance" (the web's TakeAttendance): opens the one register due now, or lists today's registers by state
// (not marked yet, later today, marked, or on a closed day "your classes") to pick one to mark or edit. On a phone the
// groups are listed in place rather than in a dropdown.
import { useRouter } from 'expo-router'
import { StyleSheet, View } from 'react-native'
import { formatTime } from '@shared/format'
import { takeAttendanceTarget, type TodayRegister } from '@shared/staff-today'
import type { Labels } from '../../data/staff/registers'
import { useT } from '../../i18n'
import { Button, Card, ListRow, Text } from '../../ui'

export function markParams(r: Pick<TodayRegister, 'sectionId' | 'period'>, date?: string) {
  return {
    pathname: '/(staff)/attendance/mark' as const,
    params: { sectionId: r.sectionId, ...(r.period ? { period: String(r.period) } : {}), ...(date ? { date } : {}) },
  }
}

export function RegisterList({
  registers,
  now,
  labels,
  canMark,
}: {
  registers: TodayRegister[]
  now: string
  labels: Labels
  canMark: boolean
}) {
  const t = useT('teacher')
  const c = useT('common')
  const router = useRouter()
  const target = takeAttendanceTarget(registers, now)
  const dueCount = target.kind === 'open' ? 1 : target.due.length
  const label = (r: TodayRegister) =>
    `${labels.section(r.sectionId)} · ${r.period ? `${c('periodN', { n: r.period })}${r.subjectId && labels.subject(r.subjectId) ? ` · ${labels.subject(r.subjectId)}` : ''}` : t('dailyRegister')}`
  const open = (r: TodayRegister) => router.push(markParams(r))
  const row = (r: TodayRegister, meta?: string) => (
    <ListRow key={`${r.sectionId}:${r.period ?? 0}`} title={label(r)} subtitle={meta} onPress={() => open(r)} />
  )
  const groups =
    target.kind === 'choose'
      ? [
          {
            key: 'due',
            title: t('takeAtt.due'),
            rows: target.due.map((r) => row(r, r.startTime ? formatTime(r.startTime) : undefined)),
          },
          {
            key: 'later',
            title: t('takeAtt.later'),
            rows: target.later.map((r) =>
              row(r, r.startTime ? t('takeAtt.startsAt', { time: formatTime(r.startTime) }) : undefined),
            ),
          },
          {
            key: 'marked',
            title: t('takeAtt.markedGroup'),
            rows: target.marked.map((r) => row(r, t('history.marked'))),
          },
          { key: 'optional', title: t('takeAtt.offDayGroup'), rows: target.optional.map((r) => row(r)) },
        ].filter((g) => g.rows.length)
      : []

  return (
    <Card style={styles.card}>
      <Text variant="body" tone="ink2" accessibilityLiveRegion="polite">
        {dueCount
          ? t('takeAtt.dueCount', { count: dueCount })
          : registers.some((r) => r.offDay)
            ? t('takeAtt.offDay')
            : t('takeAtt.noneDue')}
      </Text>
      {target.kind === 'open' ? (
        canMark ? (
          <Button
            label={t('takeAtt.button')}
            accessibilityHint={label(target.register)}
            onPress={() => open(target.register)}
          />
        ) : null
      ) : (
        groups.map((g) => (
          <View key={g.key} style={styles.group}>
            <Text variant="caption" tone="ink3" accessibilityRole="header">
              {g.title}
            </Text>
            {g.rows}
          </View>
        ))
      )}
    </Card>
  )
}

const styles = StyleSheet.create({
  card: { gap: 12 },
  group: { gap: 0 },
})
