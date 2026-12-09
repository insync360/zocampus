// Today for non-teaching staff (the web's NonTeachingToday, phone first): check in, this month's days and their leave.
// No periods and no registers. Payslips and notices live on Me.
import { useRouter } from 'expo-router'
import { StyleSheet, View } from 'react-native'
import { formatDateLong, formatMonthYear, parseISODate } from '@shared/format'
import { staffMonthSummary } from '@shared/staff-today'
import { useMyLeave, useMyStaffDays, useSchoolClock } from '../../data/staff/attendance'
import type { StaffMe } from '../../data/staff/me'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { colors, radii } from '../../theme'
import { Button, Card, Screen, Text } from '../../ui'
import { Loadable } from '../Loadable'
import { OutboxBanner } from '../OutboxBanner'
import { CheckInCard } from './CheckInCard'
import { StaffNotices } from './StaffNotices'
import { greetingKey } from './TeacherToday'

const fmt = (n: number) => (n % 1 ? n.toFixed(1) : String(n))

export function NonTeachingToday({ me }: { me: StaffMe }) {
  const t = useT('me')
  const tt = useT('teacher')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const router = useRouter()
  const { today, now } = useSchoolClock()
  const month = today?.slice(0, 7)
  const days = useMyStaffDays(month ? `${month}-01` : undefined, today)
  const leave = useMyLeave()
  const summary = staffMonthSummary(days.data?.items ?? [], month ?? '')
  const types = leave.data?.types ?? []
  const balances = (leave.data?.balances ?? []).slice(0, 3)
  const waiting = (leave.data?.requests ?? []).filter((r) => r.status === 'pending').length
  const firstName = me.user.name.split(' ')[0] ?? ''

  return (
    <Screen>
      <View>
        <Text variant="title" accessibilityRole="header">
          {tt(greetingKey(now), { name: firstName })}
        </Text>
        <Text variant="body" tone="ink2">
          {today ? formatDateLong(parseISODate(today), { year: false, lang }) : ''}
        </Text>
      </View>
      <OutboxBanner />
      <CheckInCard large />

      <Card style={styles.card}>
        <Text variant="heading" accessibilityRole="header">
          {t('home.month.title')}
        </Text>
        {month ? (
          <Text variant="caption" tone="ink3">
            {formatMonthYear(month, lang)}
          </Text>
        ) : null}
        <Loadable status={today ? days.status : 'pending'} error={days.error} retry={() => void days.refetch()}>
          {summary.days === 0 ? (
            <Text variant="body" tone="ink2">
              {t('home.month.empty')}
            </Text>
          ) : (
            <View style={styles.figures}>
              <Figure label={c('att.present')} value={fmt(summary.present)} tone="good" />
              <Figure label={c('att.late')} value={fmt(summary.late)} tone="warn" />
              <Figure label={c('att.leave')} value={fmt(summary.leave)} tone="ink" />
            </View>
          )}
        </Loadable>
      </Card>

      <Card style={styles.card}>
        <Text variant="heading" accessibilityRole="header">
          {t('home.leave.title')}
        </Text>
        <Loadable status={leave.status} error={leave.error} retry={() => void leave.refetch()}>
          <View style={styles.card}>
            {balances.length ? (
              <View style={styles.figures}>
                {balances.map((b) => (
                  <Figure
                    key={b.typeCode}
                    label={types.find((x) => x.code === b.typeCode)?.name ?? b.typeCode}
                    value={fmt(b.availableHalfDays / 2)}
                    tone="ink"
                  />
                ))}
              </View>
            ) : null}
            <Text variant="body" tone="ink2">
              {waiting > 0 ? t('home.leave.waiting', { count: waiting }) : t('leave.daysLeft')}
            </Text>
            <Button
              tone="secondary"
              label={t('home.leave.see')}
              onPress={() => router.push({ pathname: '/(staff)/me', params: { tab: 'leave' } })}
            />
          </View>
        </Loadable>
      </Card>

      <StaffNotices today={today} />
    </Screen>
  )
}

function Figure({ label, value, tone }: { label: string; value: string; tone: 'good' | 'warn' | 'ink' }) {
  return (
    <View style={styles.figure} accessible accessibilityLabel={`${label}: ${value}`}>
      <Text variant="caption" tone="ink3">
        {label}
      </Text>
      <Text variant="display" tone={tone}>
        {value}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  card: { gap: 12 },
  figures: { flexDirection: 'row', gap: 8 },
  figure: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
    padding: 8,
    borderRadius: radii.control,
    backgroundColor: colors.paper2,
  },
})
