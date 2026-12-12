import { useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { attendanceBand, attendancePercent, DAY_META, leaveCoveringDay, yearStartOf } from '@shared/attendance-office'
import { formatDate, formatMonthYear, monthName, parseISODate } from '@shared/format'
import { ApplyLeaveSheet } from '../../../src/components/ApplyLeaveSheet'
import { ParentHeader } from '../../../src/components/parent/ParentHeader'
import { DayDetail } from '../../../src/components/DayDetail'
import { useDayLabel } from '../../../src/components/dayKind'
import { Loadable, type LoadStatus } from '../../../src/components/Loadable'
import { LEGEND, Dot, MonthCalendar } from '../../../src/components/MonthCalendar'
import { Pill } from '../../../src/components/Pill'
import { UpdatedAt } from '../../../src/components/UpdatedAt'
import {
  leaveReasonKey,
  monthsOfYear,
  recentAbsences,
  summariseMonth,
  useLeaveRequests,
  useStudentDays,
} from '../../../src/data/attendance'
import { holidayDates, useCalendarEntries } from '../../../src/data/calendar'
import { useChildren, useSelectedChild } from '../../../src/data/children'
import { addDays, useSchoolToday } from '../../../src/data/today'
import { useT } from '../../../src/i18n'
import { usePrefs } from '../../../src/store/prefs'
import { colors, radii, sizes } from '../../../src/theme'
import { Button, Card, EmptyState, ListRow, Text, useRoleAccent } from '../../../src/ui'
import { PScreen } from '../../../src/ui/parent'

function combine(...statuses: LoadStatus[]): LoadStatus {
  if (statuses.includes('error')) return 'error'
  if (statuses.includes('pending')) return 'pending'
  return 'success'
}

/** The Attendance tab: the selected child's month calendar, the summary, leave requests and applying for leave. */
export default function ParentAttendance() {
  const t = useT('parentCore')
  const c = useT('common')
  const { status: childrenStatus, retry: retryChildren } = useChildren()
  const { child } = useSelectedChild()
  const today = useSchoolToday()

  return (
    <PScreen header={<ParentHeader />}>
      <View style={styles.header}>
        <Text variant="title" accessibilityRole="header" style={styles.title}>
          {c('attendance')}
        </Text>
      </View>
      <Loadable status={today ? childrenStatus : 'pending'} retry={retryChildren}>
        {child && today ? (
          <AttendanceBody key={child.id} child={child} today={today} />
        ) : (
          <EmptyState title={t('noChild.title')} description={t('noChild.description')} />
        )}
      </Loadable>
    </PScreen>
  )
}

type ChildOf = NonNullable<ReturnType<typeof useSelectedChild>['child']>

function AttendanceBody({ child, today }: { child: ChildOf; today: string }) {
  const t = useT('parentCore')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const accent = useRoleAccent()
  const dayLabel = useDayLabel()
  const days = useStudentDays(child.id, today)
  const leaves = useLeaveRequests(child.id)
  const calendar = useCalendarEntries(child.id, yearStartOf(today), addDays(today, 1))
  const holidays = holidayDates(calendar.data ?? [])

  const months = monthsOfYear(today)
  const current = today.slice(0, 7)
  const [picked, setPicked] = useState<string | null>(null)
  const month = picked && months.includes(picked) ? picked : current
  const [selected, setSelected] = useState<string | null>(null)
  const [leave, setLeave] = useState<{ open: boolean; from: string; to: string }>({
    open: false,
    from: today,
    to: today,
  })
  const openLeave = (from = today, to = from) => setLeave({ open: true, from, to })

  const allDays = days.data?.days ?? []
  const allLeaves = leaves.data ?? []
  const summary = summariseMonth(allDays, allLeaves, month)
  const termPct = attendancePercent(allDays.map((d) => d.status)) ?? 0
  const absences = recentAbsences(allDays)
  const requests = [...allLeaves].sort((a, b) => b.appliedOn.localeCompare(a.appliedOn))
  const reasonLabel = (reason: string) => {
    const key = leaveReasonKey(reason)
    return key ? t(key) : reason
  }
  const statusLabel = (s: 'pending' | 'approved' | 'declined') =>
    s === 'pending' ? t('leave.waitingForTeacher') : s === 'approved' ? c('status.approved') : c('status.declined')
  const range = (from: string, to: string) =>
    from === to
      ? formatDate(parseISODate(from), { lang })
      : t('range', { from: formatDate(parseISODate(from), { lang }), to: formatDate(parseISODate(to), { lang }) })

  const status = combine(days.status, leaves.status)
  const retry = () => {
    void days.refetch()
    void leaves.refetch()
  }
  const band = summary.pct == null ? null : attendanceBand(summary.pct)
  const monthLabel = monthName(Number(month.slice(5, 7)) - 1, 'long', lang)
  const sel = selected && selected.startsWith(month) ? selected : null

  return (
    <View style={styles.stack}>
      <Text variant="body" tone="ink2">
        {child.name}
        {child.sectionLabel ? ` · ${t('classSection', { section: child.sectionLabel })}` : ''}
      </Text>
      <UpdatedAt at={days.dataUpdatedAt} />
      <Loadable status={status} error={days.error ?? leaves.error} retry={retry}>
        <Card style={styles.card}>
          <Text variant="label" tone="ink2">
            {formatMonthYear(month, lang)}
          </Text>
          <View style={styles.pctRow}>
            <Text variant="display">{summary.pct == null ? '—' : `${summary.pct}%`}</Text>
            {band ? <Pill tone={band}>{t(`att.band.${band}`)}</Pill> : <Pill tone="neutral">{t('att.noRecords')}</Pill>}
          </View>
          <Text variant="body" tone="ink3">
            {t('att.termLine', { pct: termPct })}
          </Text>
          <View style={styles.tiles}>
            <Tile label={t('att.workingDays')} value={summary.working} sub={t('att.inMonth', { month: monthLabel })} />
            <Tile
              label={c('att.present')}
              value={summary.present}
              sub={summary.halfDays ? t('att.plusHalfDays', { count: summary.halfDays }) : t('att.fullDays')}
            />
            <Tile
              label={c('att.absent')}
              value={summary.absent + summary.onLeave}
              sub={summary.onLeave ? t('att.onApprovedLeave', { count: summary.onLeave }) : t('att.daysMissed')}
            />
            <Tile label={c('att.late')} value={summary.late} sub={t('att.afterBell')} />
          </View>
        </Card>

        <Button label={t('applyLeave')} onPress={() => openLeave()} />

        <Card style={styles.card}>
          <View accessibilityRole="radiogroup" accessibilityLabel={t('native.attendance.months')} style={styles.months}>
            {months.map((m) => {
              const on = m === month
              return (
                <Pressable
                  key={m}
                  accessibilityRole="radio"
                  accessibilityLabel={formatMonthYear(m, lang)}
                  accessibilityState={{ checked: on }}
                  onPress={() => {
                    setPicked(m)
                    setSelected(null)
                  }}
                  style={[styles.month, on && { backgroundColor: accent, borderColor: accent }]}
                >
                  <Text variant="label" tone={on ? 'onAccent' : 'ink'}>
                    {monthName(Number(m.slice(5, 7)) - 1, 'short', lang)}
                  </Text>
                </Pressable>
              )
            })}
          </View>
          <View accessibilityLabel={t('cal.gridLabel', { month: formatMonthYear(month, lang) })}>
            <MonthCalendar
              month={month}
              today={today}
              days={allDays}
              leaves={allLeaves}
              holidays={holidays}
              selected={sel}
              onSelect={setSelected}
              lang={lang}
            />
          </View>
          {summary.working === 0 ? (
            <EmptyState
              title={t('cal.emptyTitle')}
              description={t('cal.emptyDesc', { name: child.name, month: formatMonthYear(month, lang) })}
              action={
                month === current
                  ? undefined
                  : { label: t('cal.goTo', { month: formatMonthYear(current, lang) }), onPress: () => setPicked(null) }
              }
            />
          ) : null}
          <View style={styles.legend} accessibilityLabel={t('cal.legend')}>
            {LEGEND.map((k) => (
              <View key={k} style={styles.legendItem}>
                <Dot kind={k} />
                <Text variant="caption" tone="ink2">
                  {dayLabel(k)}
                </Text>
              </View>
            ))}
          </View>
        </Card>

        {sel ? (
          <DayDetail
            iso={sel}
            lang={lang}
            today={today}
            day={allDays.find((d) => d.date === sel)}
            leave={leaveCoveringDay(allLeaves, sel)}
            holiday={holidays.get(sel)}
            reasonLabel={reasonLabel}
            statusLabel={statusLabel}
            onAddReason={() => openLeave(sel)}
          />
        ) : (
          <Text variant="caption" tone="ink3">
            {t('native.attendance.pickDay')}
          </Text>
        )}

        <Card style={styles.card}>
          <Text variant="heading" accessibilityRole="header">
            {t('att.leaveRequests')}
            {requests.length ? ` (${requests.length})` : ''}
          </Text>
          {requests.length ? (
            requests.map((l) => (
              <ListRow
                key={l.id}
                title={range(l.from, l.to)}
                subtitle={`${reasonLabel(l.reason)}${l.note ? ` · ${l.note}` : ''} · ${t('att.requested', { date: formatDate(parseISODate(l.appliedOn), { lang }) })}`}
                trailing={
                  <Pill tone={l.status === 'approved' ? 'good' : l.status === 'declined' ? 'bad' : 'neutral'}>
                    {statusLabel(l.status)}
                  </Pill>
                }
              />
            ))
          ) : (
            <EmptyState
              title={t('att.noRequestsTitle')}
              description={t('att.noRequestsDesc', { name: child.name })}
              action={{ label: t('applyLeave'), onPress: () => openLeave() }}
            />
          )}
        </Card>

        <Card style={styles.card}>
          <Text variant="heading" accessibilityRole="header">
            {t('att.recentAbsences')}
          </Text>
          {absences.length ? (
            absences.map((d) => {
              const lv = leaveCoveringDay(allLeaves, d.date)
              const kind = lv?.status === 'approved' && d.status !== 'halfday' ? 'leave' : d.status
              const why = lv
                ? `${reasonLabel(lv.reason)}${lv.status === 'pending' ? ` · ${t('att.waitingSuffix')}` : ''}`
                : t('att.noReason')
              return (
                <ListRow
                  key={d.date}
                  title={formatDate(parseISODate(d.date), { lang })}
                  subtitle={why}
                  onPress={() => {
                    setPicked(d.date.slice(0, 7))
                    setSelected(d.date)
                  }}
                  trailing={<Pill tone={DAY_META[kind].pill}>{dayLabel(kind)}</Pill>}
                />
              )
            })
          ) : (
            <EmptyState
              title={t('att.noAbsencesTitle')}
              description={t('att.noAbsencesDesc', { name: child.name })}
              action={{ label: t('applyLeave'), onPress: () => openLeave() }}
            />
          )}
        </Card>
      </Loadable>

      <ApplyLeaveSheet
        visible={leave.open}
        onClose={() => setLeave((s) => ({ ...s, open: false }))}
        child={child}
        today={today}
        defaultFrom={leave.from}
        defaultTo={leave.to}
      />
    </View>
  )
}

function Tile({ label, value, sub }: { label: string; value: number; sub: string }) {
  return (
    <View style={styles.tile} accessible accessibilityLabel={`${label}: ${value}, ${sub}`}>
      <Text variant="caption" tone="ink3">
        {label}
      </Text>
      <Text variant="title">{String(value)}</Text>
      <Text variant="caption" tone="ink3">
        {sub}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { flexShrink: 1 },
  stack: { gap: 16 },
  card: { gap: 12 },
  pctRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tile: {
    flexGrow: 1,
    flexBasis: '45%',
    gap: 2,
    backgroundColor: colors.paper2,
    borderRadius: radii.control,
    padding: 12,
  },
  months: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  month: {
    minHeight: sizes.control,
    minWidth: 52,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
  legend: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    paddingTop: 12,
  },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
})
