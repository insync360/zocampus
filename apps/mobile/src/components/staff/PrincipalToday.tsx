// The principal's Today (the web's PrincipalToday, phone layout): a greeting, the school tiles and "Needs your
// attention" from GET /v1/dashboard/school (the server's figures, as the admin dashboard shows them), "Waiting for you"
// (leave, claims and marks to approve), "Send circular" (communication.circulars.manage), and the notices for staff,
// which also open a circular's notification (?circular=). Ask AI is not here (Ruling S-R1).
import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { formatDate, formatDateLong, formatINRShort, formatNumber, formatTime, parseISODate, pct } from '@shared/format'
import type { ApiAttentionAlert, ApiSchoolDashboard } from '@shared/dashboards'
import { useSchoolClock } from '../../data/staff/attendance'
import { useStaffMe } from '../../data/staff/me'
import { useSchoolDashboard } from '../../data/staff/principal'
import { useMay } from '../../data/staff/principal-school'
import { useStaffTabs, type TabName } from '../../data/staff/tabs'
import { useT, type TFunction } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { colors, radii, sizes } from '../../theme'
import { Button, Card, EmptyState, ListRow, Screen, Text } from '../../ui'
import { Loadable } from '../Loadable'
import { OutboxBanner } from '../OutboxBanner'
import { Pill } from '../Pill'
import { UpdatedAt } from '../UpdatedAt'
import { PrincipalWaiting } from './PrincipalWaiting'
import { SendCircularSheet } from './SendCircularSheet'
import { StaffNotices } from './StaffNotices'
import { greetingKey } from './TeacherToday'

type Lang = 'en' | 'hi' | 'kn' | 'te'
type Href = { pathname: '/(staff)/academics' | '/(staff)/people' | '/(staff)/money'; params?: Record<string, string> }

/** Where each alert lands (the web's ALERT_ROUTE), and the tab it needs. */
const ALERT_ROUTE: Record<ApiAttentionAlert['kind'], { tab: TabName; href: Href }> = {
  'syllabus-behind': { tab: 'academics', href: { pathname: '/(staff)/academics', params: { filter: 'behind' } } },
  'low-attendance': {
    tab: 'people',
    href: { pathname: '/(staff)/people', params: { tab: 'students', filter: 'below75' } },
  },
  'stale-progress': { tab: 'academics', href: { pathname: '/(staff)/academics', params: { filter: 'stale' } } },
  'fees-pending': { tab: 'money', href: { pathname: '/(staff)/money' } },
  'unmarked-registers': { tab: 'people', href: { pathname: '/(staff)/people', params: { tab: 'staff' } } },
}

/** An alert in the active language, from the server's own numbers. A copy of the web's apiAlertText (src/pages/staff/principal/labels.ts): change both together. */
export function alertText(a: ApiAttentionAlert, t: TFunction, lang: Lang): { title: string; meta: string } {
  switch (a.kind) {
    case 'syllabus-behind':
      return {
        title: t('alert.syllabusBehind.title', { count: a.count }),
        meta: a.items
          .map((i) => t('alert.syllabusBehind.item', { class: `${i.classLabel} ${i.subject}`, gap: i.gap }))
          .join(', '),
      }
    case 'low-attendance':
      return {
        title: t('alert.lowAttendance.title', { count: a.count, threshold: a.threshold }),
        meta: t('alert.lowAttendance.metaYear'),
      }
    case 'stale-progress':
      return { title: t('alert.stale.title', { count: a.count }), meta: a.teachers.join(', ') }
    case 'fees-pending':
      return {
        title: t('alert.fees.title', { count: a.count, amount: formatINRShort(a.outstandingPaise / 100) }),
        meta: a.feeDue
          ? `${a.feeDue.title} · ${formatDate(parseISODate(a.feeDue.date), { lang })}`
          : t('alert.fees.metaOverdue'),
      }
    case 'unmarked-registers': {
      const late = a.late
        .map((r) => t('alert.unmarked.lateItem', { section: r.label, time: formatTime(r.markedAt) }))
        .join(', ')
      return {
        title: t('alert.unmarked.title', { count: a.count }),
        meta: [
          a.unmarked.map((r) => (r.classTeacher ? `${r.label} (${r.classTeacher})` : r.label)).join(', '),
          a.late.length ? t('alert.unmarked.late', { list: late }) : '',
        ]
          .filter(Boolean)
          .join(' · '),
      }
    }
  }
}

interface Tile {
  key: string
  label: string
  value: string
  sub: string
  tab: TabName
  href: Href
}

/** The four tiles: "—" where a figure is unknown or not this role's to see, never 0. */
export function schoolTiles(d: ApiSchoolDashboard, t: TFunction, c: TFunction): Tile[] {
  const notShown = t('fees.notShown')
  const hidden = (b: ApiSchoolDashboard['hidden'][number]) => d.hidden.includes(b)
  const a = d.attendance
  const s = d.staff
  const f = d.fees
  const y = d.syllabus
  return [
    {
      key: 'attendance',
      label: t('today.tile.studentAttendance'),
      value: a && a.rate !== null ? pct(a.rate) : '—',
      sub: hidden('attendance')
        ? notShown
        : a && a.rate === null
          ? t('today.tile.noRegisters')
          : d.students
            ? c('students', { count: formatNumber(d.students.count) })
            : '',
      tab: 'people',
      href: { pathname: '/(staff)/people', params: { tab: 'students' } },
    },
    {
      key: 'staff',
      label: t('today.tile.staffAttendance'),
      value: s && s.rate !== null ? pct(s.rate) : '—',
      sub: hidden('staff')
        ? notShown
        : s
          ? s.rate === null
            ? t('today.tile.noStaff')
            : t('today.tile.staffSub', { present: s.present, total: s.total })
          : '',
      tab: 'people',
      href: { pathname: '/(staff)/people', params: { tab: 'staff' } },
    },
    {
      key: 'fees',
      label: t('today.tile.collectedToday'),
      value: f ? formatINRShort(f.collectedTodayPaise / 100) : '—',
      sub: hidden('fees')
        ? notShown
        : f
          ? f.outstandingPaise !== undefined
            ? t('today.tile.outstandingSub', { amount: formatINRShort(f.outstandingPaise / 100) })
            : notShown
          : '',
      tab: 'money',
      href: { pathname: '/(staff)/money' },
    },
    {
      key: 'syllabus',
      label: c('syllabus'),
      value: y && y.actualPct !== null ? `${y.actualPct}%` : '—',
      sub: hidden('syllabus')
        ? notShown
        : y
          ? y.expectedPct === null
            ? t('today.tile.noPlans')
            : t('today.tile.expectedSub', { pct: `${y.expectedPct}%` })
          : '',
      tab: 'academics',
      href: { pathname: '/(staff)/academics' },
    },
  ]
}

export function PrincipalToday() {
  const t = useT('principal')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const router = useRouter()
  const me = useStaffMe()
  const tabs = useStaffTabs('principal')
  const { today, now } = useSchoolClock()
  const dashboard = useSchoolDashboard()
  const mayCircular = useMay('communication.circulars.manage')
  const [circularRun, setCircularRun] = useState(0)
  const firstName = me.data?.user.name.split(' ')[0] ?? ''
  const go = (tab: TabName, href: Href) => (tabs.includes(tab) ? () => router.push(href) : undefined)
  const d = dashboard.data
  const alerts = d?.alerts ?? []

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
      {mayCircular ? <Button label={t('today.sendCircular')} onPress={() => setCircularRun((n) => n + 1)} /> : null}

      <Loadable status={dashboard.status} error={dashboard.error} retry={() => void dashboard.refetch()}>
        {d ? (
          <View style={styles.stack}>
            <View style={styles.tiles} accessibilityLabel={t('today.glance')}>
              {schoolTiles(d, t, c).map((tile) => {
                const onPress = go(tile.tab, tile.href)
                return (
                  <Pressable
                    key={tile.key}
                    accessibilityRole={onPress ? 'button' : 'text'}
                    accessibilityLabel={`${tile.label}, ${tile.value}${tile.sub ? `, ${tile.sub}` : ''}`}
                    disabled={!onPress}
                    onPress={onPress}
                    style={({ pressed }) => [styles.tile, pressed && styles.pressed]}
                  >
                    <Text variant="caption" tone="ink2">
                      {tile.label}
                    </Text>
                    <Text variant="title">{tile.value}</Text>
                    {tile.sub ? (
                      <Text variant="caption" tone="ink3">
                        {tile.sub}
                      </Text>
                    ) : null}
                  </Pressable>
                )
              })}
            </View>
            <UpdatedAt at={dashboard.dataUpdatedAt} />

            <Card style={styles.card}>
              <View style={styles.between}>
                <Text variant="heading" accessibilityRole="header" style={styles.flex}>
                  {t('today.attention.title')}
                </Text>
                {alerts.length ? <Pill tone="neutral">{String(alerts.length)}</Pill> : null}
              </View>
              {alerts.length ? (
                alerts.map((a) => {
                  const text = alertText(a, t, lang)
                  const route = ALERT_ROUTE[a.kind]
                  return (
                    <ListRow
                      key={a.kind}
                      title={text.title}
                      subtitle={text.meta || undefined}
                      leading={
                        <View
                          style={[
                            styles.dot,
                            {
                              backgroundColor:
                                a.status === 'bad' ? colors.bad : a.status === 'warn' ? colors.warn : colors.ink3,
                            },
                          ]}
                        />
                      }
                      onPress={go(route.tab, route.href)}
                    />
                  )
                })
              ) : (
                <EmptyState title={t('today.attention.emptyTitle')} description={t('today.attention.emptyDesc')} />
              )}
            </Card>
          </View>
        ) : null}
      </Loadable>

      <PrincipalWaiting />
      <StaffNotices today={today} />
      {circularRun ? <SendCircularSheet key={circularRun} onClose={() => setCircularRun(0)} /> : null}
    </Screen>
  )
}

const styles = StyleSheet.create({
  stack: { gap: 12 },
  flex: { flex: 1 },
  card: { gap: 8 },
  between: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tile: {
    flexGrow: 1,
    flexBasis: '45%',
    minHeight: sizes.control,
    gap: 2,
    padding: 12,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
  pressed: { backgroundColor: colors.paper2 },
  dot: { width: 10, height: 10, borderRadius: 5 },
})
