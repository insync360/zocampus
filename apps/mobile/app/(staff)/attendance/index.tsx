import { useLocalSearchParams, useRouter } from 'expo-router'
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { yearStartOf, type ApiStaffDay } from '@shared/attendance-office'
import { formatDate, formatMonthYear, formatTime, parseISODate } from '@shared/format'
import type { StatusKey } from '@shared/types/status'
import { Loadable } from '../../../src/components/Loadable'
import { OutboxBanner } from '../../../src/components/OutboxBanner'
import { Pill } from '../../../src/components/Pill'
import { UpdatedAt } from '../../../src/components/UpdatedAt'
import { markParams, RegisterList } from '../../../src/components/staff/RegisterList'
import { shiftMonth } from '../../../src/data/attendance'
import {
  canMarkAttendance,
  HISTORY_SPAN_DAYS,
  useMyStaffDays,
  useRegisters,
  useSchoolClock,
} from '../../../src/data/staff/attendance'
import { useStaffMe } from '../../../src/data/staff/me'
import { useTodayRegisters } from '../../../src/data/staff/registers'
import { addDays } from '../../../src/data/today'
import { useT } from '../../../src/i18n'
import { usePrefs } from '../../../src/store/prefs'
import { Button, Card, ListRow, Screen, Tabs, Text } from '../../../src/ui'

type Tab = 'classes' | 'mine'

// The teacher's Attendance tab (the web's AttendanceHistory): "Take attendance" and her class registers from the last
// 30 school days (a row opens the register), and her own check-in days by month.
export default function StaffAttendance() {
  const c = useT('common')
  const t = useT('teacher')
  const params = useLocalSearchParams<{ tab?: string }>()
  const [tab, setTab] = useState<Tab>(params.tab === 'mine' ? 'mine' : 'classes')
  return (
    <Screen>
      <Text variant="title" accessibilityRole="header">
        {c('attendance')}
      </Text>
      <OutboxBanner />
      <Tabs<Tab>
        tabs={[
          { key: 'classes', label: t('myClasses') },
          { key: 'mine', label: t('history.myAttendance') },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'classes' ? <MyClasses /> : <MyAttendance />}
    </Screen>
  )
}

function MyClasses() {
  const t = useT('teacher')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const router = useRouter()
  const me = useStaffMe()
  const { today, now } = useSchoolClock()
  const day = useTodayRegisters(today)
  const from = today ? addDays(today, -HISTORY_SPAN_DAYS) : undefined
  const history = useRegisters(from, today)
  const canMark = canMarkAttendance(me.data?.permissions)
  const rows = [...(history.data ?? [])].sort(
    (a, b) => b.date.localeCompare(a.date) || (b.period ?? 0) - (a.period ?? 0),
  )
  return (
    <View style={styles.stack}>
      <Loadable status={today ? day.status : 'pending'} error={day.error} retry={day.refetch}>
        <RegisterList registers={day.registers} now={now} labels={day.labels} canMark={canMark} />
      </Loadable>
      <Card style={styles.card}>
        <Text variant="heading" accessibilityRole="header">
          {t('history.tableLabel')}
        </Text>
        <UpdatedAt at={history.dataUpdatedAt} />
        <Loadable
          status={today ? history.status : 'pending'}
          error={history.error}
          retry={() => void history.refetch()}
        >
          {rows.length ? (
            <View>
              {rows.map((r) => (
                <ListRow
                  key={r.id}
                  title={`${formatDate(parseISODate(r.date), { lang })}${r.date === today ? ` · ${c('today')}` : ''} · ${r.section.label} · ${r.period ? c('periodN', { n: r.period }) : t('dailyRegister')}`}
                  subtitle={[
                    `${r.counts.present}/${r.counts.total}`,
                    t('nAbsent', { count: r.counts.absent }),
                    r.counts.late ? t('nLate', { count: r.counts.late }) : null,
                    `${t('history.marked')} ${formatTime(r.markedAt)}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  trailing={r.counts.absent === 0 ? <Pill tone="good">{t('history.allPresent')}</Pill> : undefined}
                  onPress={() =>
                    router.push(markParams({ sectionId: r.section.id, period: r.period ?? undefined }, r.date))
                  }
                />
              ))}
            </View>
          ) : (
            <View style={styles.rows}>
              <Text variant="body" weight="semibold">
                {t('native.staff.attendance.historyEmptyTitle')}
              </Text>
              <Text variant="body" tone="ink2">
                {t('native.staff.attendance.historyEmptyDesc')}
              </Text>
            </View>
          )}
        </Loadable>
      </Card>
    </View>
  )
}

const DAY_TONE: Record<ApiStaffDay['status'], StatusKey> = {
  present: 'good',
  late: 'warn',
  halfday: 'warn',
  leave: 'neutral',
  absent: 'bad',
}

function MyAttendance() {
  const t = useT('teacher')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const { today } = useSchoolClock()
  const current = today?.slice(0, 7)
  const [picked, setPicked] = useState<string | null>(null)
  const month = picked ?? current
  const first = today ? yearStartOf(today).slice(0, 7) : undefined
  const last = month && today ? (month === current ? today : addDays(`${shiftMonth(month, 1)}-01`, -1)) : undefined
  const days = useMyStaffDays(month ? `${month}-01` : undefined, last)
  const records = (days.data?.items ?? [])
    .filter((d) => month && d.date.startsWith(`${month}-`))
    .sort((a, b) => b.date.localeCompare(a.date))
  const attended =
    records.filter((r) => r.status === 'present' || r.status === 'late').length +
    records.filter((r) => r.status === 'halfday').length * 0.5
  const pct = records.length ? Math.round((attended / records.length) * 100) : 0
  const tally = (s: ApiStaffDay['status']) => records.filter((r) => r.status === s).length
  const label = (s: ApiStaffDay['status']) =>
    s === 'leave' ? t('history.onLeave') : c(s === 'halfday' ? 'att.halfDay' : `att.${s}`)

  return (
    <View style={styles.stack}>
      <Card style={styles.card}>
        <View style={styles.monthBar}>
          <Button
            tone="secondary"
            label={t('history.prevMonth')}
            disabled={!month || !first || month <= first}
            onPress={() => month && setPicked(shiftMonth(month, -1))}
          />
          <Text variant="heading" accessibilityLiveRegion="polite" style={styles.monthName}>
            {month ? formatMonthYear(month, lang) : ''}
          </Text>
          <Button
            tone="secondary"
            label={t('history.nextMonth')}
            disabled={!month || !current || month >= current}
            onPress={() => month && setPicked(shiftMonth(month, 1))}
          />
        </View>
        <Loadable status={today ? days.status : 'pending'} error={days.error} retry={() => void days.refetch()}>
          {records.length ? (
            <View style={styles.rows}>
              <Text variant="display">
                {t('history.summary', {
                  attended: attended % 1 ? attended.toFixed(1) : attended,
                  total: records.length,
                  pct,
                })}
              </Text>
              <Text variant="caption" tone="ink3">
                {t('history.summaryHint')}
              </Text>
              <View style={styles.pills}>
                <Pill tone="good">{`${c('att.present')} ${tally('present')}`}</Pill>
                <Pill tone="warn">{`${c('att.late')} ${tally('late')}`}</Pill>
                <Pill tone="neutral">{`${c('att.leave')} ${tally('leave')}`}</Pill>
                <Pill tone="bad">{`${c('att.absent')} ${tally('absent')}`}</Pill>
              </View>
              {records.map((r) => (
                <ListRow
                  key={r.date}
                  title={formatDate(parseISODate(r.date), { lang })}
                  subtitle={
                    [
                      r.checkIn ? t('history.in', { time: formatTime(r.checkIn) }) : null,
                      r.checkOut ? t('history.out', { time: formatTime(r.checkOut) }) : null,
                      r.source === 'manual' ? t('history.manual') : null,
                    ]
                      .filter(Boolean)
                      .join(' · ') || undefined
                  }
                  trailing={<Pill tone={DAY_TONE[r.status]}>{label(r.status)}</Pill>}
                />
              ))}
            </View>
          ) : (
            <Text variant="body" tone="ink2">
              {t('native.staff.attendance.monthEmpty')}
            </Text>
          )}
        </Loadable>
      </Card>
    </View>
  )
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
  card: { gap: 12 },
  rows: { gap: 8 },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  monthBar: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  monthName: { flex: 1, textAlign: 'center' },
})
