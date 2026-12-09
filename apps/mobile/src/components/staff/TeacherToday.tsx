// Teacher Today (the web's TeacherToday, phone layout): check in, "Take attendance", today's periods from the
// timetable with each register's state, reminders (waiting parent messages, leave) and this week's events from the
// school calendar (Ruling S-R4). The stat tiles (syllabus, pending marks) belong to the Class and Marks lanes' screens.
import { useRouter } from 'expo-router'
import { Pressable, StyleSheet, View } from 'react-native'
import { formatDate, formatDateLong, formatDayMonth, formatTime, parseISODate } from '@shared/format'
import {
  canMarkAttendance,
  registerTarget,
  useMyLeave,
  useMyThreads,
  useSchoolClock,
  useUpcomingEvents,
} from '../../data/staff/attendance'
import type { StaffMe } from '../../data/staff/me'
import { findRegister, useTodayRegisters } from '../../data/staff/registers'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { colors, radii, sizes } from '../../theme'
import { Button, Card, ListRow, Screen, Text, useRoleAccent } from '../../ui'
import { Loadable } from '../Loadable'
import { OutboxBanner } from '../OutboxBanner'
import { Pill } from '../Pill'
import { CheckInCard } from './CheckInCard'
import { markParams, RegisterList } from './RegisterList'
import { StaffNotices } from './StaffNotices'

export const greetingKey = (time: string) =>
  time < '12:00' ? 'today.greeting.morning' : time < '17:00' ? 'today.greeting.afternoon' : 'today.greeting.evening'

export function TeacherToday({ me }: { me: StaffMe }) {
  const t = useT('teacher')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const router = useRouter()
  const accent = useRoleAccent()
  const { today, now } = useSchoolClock()
  const day = useTodayRegisters(today)
  const threads = useMyThreads()
  const leave = useMyLeave()
  const events = useUpcomingEvents(today)
  const canMark = canMarkAttendance(me.permissions)
  const firstName = me.user.name.split(' ')[0] ?? ''

  const waiting = (threads.data?.threads ?? []).filter((th) => th.waiting)
  const requests = leave.data?.requests ?? []
  const pendingLeave = requests.filter((r) => r.status === 'pending').length
  const approvedAhead = today ? requests.filter((r) => r.status === 'approved' && r.from >= today) : []

  return (
    <Screen>
      <View>
        <Text variant="title" accessibilityRole="header">
          {t(greetingKey(now), { name: firstName })}
        </Text>
        <Text variant="body" tone="ink2">
          {today ? formatDateLong(parseISODate(today), { year: false, lang }) : ''}
        </Text>
      </View>
      <OutboxBanner />
      <CheckInCard />

      <Loadable status={today ? day.status : 'pending'} error={day.error} retry={day.refetch}>
        <View style={styles.stack}>
          <RegisterList registers={day.registers} now={now} labels={day.labels} canMark={canMark} />

          <Card style={styles.card}>
            <Text variant="heading" accessibilityRole="header">
              {t('today.periods')}
            </Text>
            <Text variant="caption" tone="ink3">
              {t('today.periods.now', { time: formatTime(now) })}
            </Text>
            {day.schoolDay && day.periods.length ? (
              day.periods.map((p) => {
                const state =
                  p.endTime && p.endTime <= now ? 'past' : p.startTime && p.startTime <= now ? 'now' : 'next'
                const register = today ? findRegister(day.summaries, p.sectionId, today, p.period) : undefined
                const queued = today ? day.waiting.has(registerTarget(p.sectionId, today, p.period)) : false
                const title = `${day.labels.section(p.sectionId)} · ${day.labels.subject(p.subjectId)}`
                const open = () => router.push(markParams(p))
                return (
                  <View
                    key={`${p.sectionId}:${p.period}`}
                    testID={`period-${p.period}`}
                    style={[
                      styles.period,
                      state === 'now' && { borderLeftColor: accent, borderLeftWidth: 4 },
                      state === 'past' && styles.past,
                    ]}
                  >
                    <View style={styles.periodHead}>
                      <Text variant="caption" tone="ink3">
                        {`${c('periodN', { n: p.period })} · ${p.startTime ? formatTime(p.startTime) : ''}${p.endTime ? `–${formatTime(p.endTime)}` : ''}`}
                      </Text>
                      {state === 'now' ? (
                        <Pill tone="good">{c('now')}</Pill>
                      ) : state === 'past' ? (
                        <Pill tone="neutral">{t('today.done')}</Pill>
                      ) : null}
                    </View>
                    <Text variant="body" weight="bold">
                      {title}
                    </Text>
                    {p.room ? (
                      <Text variant="caption" tone="ink3">
                        {p.room}
                      </Text>
                    ) : null}
                    {p.subFor ? (
                      <Pill tone="neutral">
                        {t('today.subFor', { name: day.labels.teacher(p.subFor) || t('today.aColleague') })}
                      </Pill>
                    ) : null}
                    {register ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t('today.attMarkedAria', {
                          present: register.counts.present,
                          total: register.counts.total,
                        })}
                        onPress={open}
                        style={styles.pillTarget}
                      >
                        <Pill tone="good">
                          {t('today.attMarked', { present: register.counts.present, total: register.counts.total })}
                        </Pill>
                      </Pressable>
                    ) : queued ? (
                      <Pill tone="warn">{t('mark.queued')}</Pill>
                    ) : canMark ? (
                      <Button
                        tone={state === 'next' ? 'secondary' : 'primary'}
                        label={t('today.markAttendance')}
                        accessibilityHint={title}
                        onPress={open}
                      />
                    ) : null}
                  </View>
                )
              })
            ) : (
              <View style={styles.rows}>
                <Text variant="body" weight="semibold">
                  {t('today.periods.emptyTitle')}
                </Text>
                <Text variant="body" tone="ink2">
                  {t('today.periods.emptyDesc')}
                </Text>
              </View>
            )}
          </Card>
        </View>
      </Loadable>

      <Card style={styles.card}>
        <Text variant="heading" accessibilityRole="header">
          {t('today.reminders')}
        </Text>
        {waiting.length || pendingLeave || approvedAhead.length ? (
          <View>
            {waiting.length ? (
              <ListRow
                title={t('today.rem.messages', { count: waiting.length })}
                subtitle={waiting.map((th) => `${th.student.firstName} (${th.student.sectionLabel ?? ''})`).join(', ')}
                onPress={() => router.push({ pathname: '/(staff)/students', params: { tab: 'messages' } })}
              />
            ) : null}
            {pendingLeave ? (
              <ListRow
                title={t('native.staff.today.leaveWaiting', { count: pendingLeave })}
                onPress={() => router.push({ pathname: '/(staff)/me', params: { tab: 'leave' } })}
              />
            ) : null}
            {approvedAhead.map((r) => (
              <ListRow
                key={r.id}
                title={t('today.rem.leaveApproved', { date: formatDayMonth(parseISODate(r.from), lang) })}
                subtitle={r.reason}
                onPress={() => router.push({ pathname: '/(staff)/me', params: { tab: 'leave' } })}
              />
            ))}
          </View>
        ) : (
          <Text variant="body" tone="ink2">
            {t('today.reminders.emptyDesc')}
          </Text>
        )}
      </Card>

      <StaffNotices today={today} />

      <Card style={styles.card}>
        <Text variant="heading" accessibilityRole="header">
          {t('today.week')}
        </Text>
        <Loadable status={today ? events.status : 'pending'} error={events.error} retry={() => void events.refetch()}>
          {events.data?.length ? (
            <View style={styles.rows}>
              {[...events.data]
                .sort((a, b) => a.date.localeCompare(b.date))
                .map((e) => (
                  <ListRow
                    key={e.id}
                    title={e.title}
                    subtitle={`${c(`event.${e.type}`)} · ${formatDate(parseISODate(today && e.date < today ? today : e.date), { lang })}`}
                  />
                ))}
            </View>
          ) : (
            <Text variant="body" tone="ink2">
              {t('today.week.emptyDesc')}
            </Text>
          )}
        </Loadable>
      </Card>
    </Screen>
  )
}

const styles = StyleSheet.create({
  pillTarget: { minHeight: sizes.control, justifyContent: 'center' },
  stack: { gap: 16 },
  card: { gap: 12 },
  rows: { gap: 8 },
  period: {
    gap: 6,
    padding: 12,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
  past: { backgroundColor: colors.paper2 },
  periodHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
})
