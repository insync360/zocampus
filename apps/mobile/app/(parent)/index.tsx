import { useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { attendancePercent, leaveCoveringDay, type DayKind } from '@shared/attendance-office'
import {
  formatDate,
  formatDateLong,
  formatDayMonth,
  formatDateTime,
  formatRelativeDay,
  formatRupeesFromPaise,
  formatTime,
  parseISODate,
  weekdayName,
} from '@shared/format'
import type { StatusKey } from '@shared/types/status'
import { ApplyLeaveSheet } from '../../src/components/ApplyLeaveSheet'
import { ParentHeader } from '../../src/components/parent/ParentHeader'
import { Loadable, type LoadStatus } from '../../src/components/Loadable'
import { Pill } from '../../src/components/Pill'
import { UpdatedAt } from '../../src/components/UpdatedAt'
import { dayKindFor, useLeaveRequests, useStudentDays } from '../../src/data/attendance'
import { holidayDates } from '../../src/data/calendar'
import { useChildren, useSelectedChild, type Child } from '../../src/data/children'
import {
  feeSummary,
  useFeeAccount,
  useLatestHomework,
  useLatestMarks,
  useLatestUnreadCircular,
  useWeekCalendar,
} from '../../src/data/home'
import { addDays, useSchoolToday } from '../../src/data/today'
import { useT } from '../../src/i18n'
import { markFirstScreen } from '../../src/reporting'
import { usePrefs } from '../../src/store/prefs'
import { colors, modules, radii, sizes } from '../../src/theme'
import { Button, Card, EmptyState, Text, useRoleAccent } from '../../src/ui'
import { PScreen } from '../../src/ui/parent'

/** Home: the selected child's day (the web's /parent), in one scroll. The bus tile is left out until transport has an API. */
export default function ParentHome() {
  const t = useT('parentCore')
  const { status, retry } = useChildren()
  const { child } = useSelectedChild()
  const today = useSchoolToday()
  const lang = usePrefs((s) => s.language)
  const firstName = child?.name.split(' ')[0] ?? ''
  // The first tab has its data on screen: the end of this launch's first_screen trace.
  const ready = status === 'ready' && !!today
  useEffect(() => {
    if (ready) markFirstScreen()
  }, [ready])
  return (
    <PScreen header={<ParentHeader />}>
      <View style={styles.header}>
        <View style={styles.titles}>
          <Text variant="title" accessibilityRole="header">
            {child ? t('home.title', { name: firstName }) : ''}
          </Text>
          <Text variant="body" tone="ink2">
            {today ? formatDateLong(parseISODate(today), { lang }) : ''}
          </Text>
        </View>
      </View>
      <Loadable status={today ? status : 'pending'} retry={retry}>
        {child && today ? (
          <HomeBody key={child.id} child={child} today={today} />
        ) : (
          <EmptyState title={t('noChild.title')} description={t('noChild.description')} />
        )}
      </Loadable>
    </PScreen>
  )
}

const ATT_TEXT: Record<DayKind, [string, StatusKey]> = {
  present: ['home.att.present', 'good'],
  absent: ['home.att.absent', 'bad'],
  late: ['home.att.late', 'warn'],
  halfday: ['home.att.halfday', 'warn'],
  leave: ['home.att.leave', 'neutral'],
  holiday: ['home.att.holiday', 'neutral'],
}

function loadStatus(status: 'pending' | 'error' | 'success'): LoadStatus {
  return status
}

function HomeBody({ child, today }: { child: Child; today: string }) {
  const t = useT('parentCore')
  const c = useT('common')
  const router = useRouter()
  const lang = usePrefs((s) => s.language)
  const [leaveOpen, setLeaveOpen] = useState(false)

  const days = useStudentDays(child.id, today)
  const leaves = useLeaveRequests(child.id)
  const fees = useFeeAccount(child.id)
  const homework = useLatestHomework(child.id)
  const circular = useLatestUnreadCircular(child.id)
  const week = useWeekCalendar(child.id, today)
  const marks = useLatestMarks(child.id)

  // The oldest answer on screen: what "Updated" tells a parent reading the saved copy offline.
  const stamps = [days, leaves, fees, homework, circular, week, marks].map((q) => q.dataUpdatedAt).filter((n) => n > 0)
  const updatedAt = stamps.length ? Math.min(...stamps) : 0

  const allDays = days.data?.days ?? []
  const allLeaves = leaves.data ?? []
  const todayRecord = allDays.find((d) => d.date === today)
  const covering = leaveCoveringDay(allLeaves, today)
  // A school holiday with no register reads as a holiday, not as "not marked yet".
  const kind = dayKindFor(today, todayRecord, allLeaves, holidayDates(week.data ?? []).has(today), today)
  const termPct = attendancePercent(allDays.map((d) => d.status))
  const leaveApplied = Boolean(covering)
  const hw = homework.data
  const notice = circular.data
  const latestMarks = marks.data

  return (
    <View style={styles.stack}>
      <Card style={styles.card}>
        <Text variant="heading">{child.name}</Text>
        {child.sectionLabel ? (
          <Text variant="body" tone="ink2">
            {t('classSection', { section: child.sectionLabel })}
          </Text>
        ) : null}
        <UpdatedAt at={updatedAt} />
      </Card>

      <Section
        title={t('native.home.attendanceTitle')}
        status={loadStatus(days.status === 'success' ? leaves.status : days.status)}
        error={days.error ?? leaves.error}
        retry={() => {
          void days.refetch()
          void leaves.refetch()
        }}
      >
        {kind ? (
          <View style={styles.rows}>
            <View style={styles.line}>
              <Pill tone={ATT_TEXT[kind][1]}>{t(ATT_TEXT[kind][0])}</Pill>
              {kind === 'absent' && leaveApplied ? <Pill tone="neutral">{t('home.feed.leaveApplied')}</Pill> : null}
            </View>
            <Text variant="caption" tone="ink3">
              {[
                todayRecord?.period
                  ? t('home.feed.periodRegister', { n: todayRecord.period })
                  : t('home.feed.morningRegister'),
                todayRecord?.markedAt ? formatTime(todayRecord.markedAt) : null,
                todayRecord?.markedBy.name ?? null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </View>
        ) : (
          <Text variant="body" tone="ink2">
            {t('native.home.attendanceNotMarked')}
          </Text>
        )}
        {termPct != null ? (
          <Text variant="body" tone="ink2">
            {`${c('attendance')}: ${termPct}% · ${t('home.tile.thisTerm')}`}
          </Text>
        ) : null}
        {kind === 'absent' && !leaveApplied ? (
          <Button label={t('applyLeave')} onPress={() => setLeaveOpen(true)} />
        ) : null}
        {/* Attendance is off the tab bar, so its calendar, history and leave list open from here. */}
        <Button
          tone="secondary"
          label={c('seeAll')}
          onPress={() => router.push({ pathname: '/(parent)/attendance', params: { child: child.id } })}
        />
      </Section>

      <Section
        title={t('home.tile.feesDue')}
        status={loadStatus(fees.status)}
        error={fees.error}
        retry={() => void fees.refetch()}
      >
        {fees.data ? (
          <FeesBody
            account={fees.data}
            onPay={() => router.push({ pathname: '/(parent)/fees', params: { child: child.id } })}
          />
        ) : (
          <Text variant="body" tone="ink2">
            {`— · ${t('home.tile.noFeeAccount')}`}
          </Text>
        )}
      </Section>

      <Section
        title={t('native.home.homeworkTitle')}
        status={loadStatus(homework.status)}
        error={homework.error}
        retry={() => void homework.refetch()}
      >
        {hw ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={hw.homework.title}
            onPress={() =>
              router.push({
                pathname: '/(parent)/learning',
                params: { child: child.id, tab: 'homework', hw: hw.homework.id },
              })
            }
            style={styles.tappable}
          >
            <Text variant="body" weight="semibold">
              {t(hw.homework.dueDate < today ? 'home.feed.hwWasDue' : 'home.feed.hwDue', {
                subject: hw.subject,
                title: hw.homework.title,
                when: formatRelativeDay(hw.homework.dueDate, today, lang),
              })}
            </Text>
            <Text variant="caption" tone="ink3">
              {`${formatDateTime(hw.homework.postedAt, today, lang)}${hw.homework.attachment ? ` · ${t('home.feed.oneAttachment')}` : ''}`}
            </Text>
          </Pressable>
        ) : (
          <Text variant="body" tone="ink2">
            {t('native.home.homeworkEmpty')}
          </Text>
        )}
      </Section>

      <Section
        title={t('native.home.circularTitle')}
        status={loadStatus(circular.status)}
        error={circular.error}
        retry={() => void circular.refetch()}
      >
        {notice ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={notice.title}
            onPress={() => router.push({ pathname: '/(parent)/inbox', params: { tab: 'circulars', id: notice.id } })}
            style={styles.tappable}
          >
            <Text variant="body" weight="semibold">
              {notice.title}
            </Text>
            <Text variant="caption" tone="ink3">
              {`${t('home.feed.from', { name: notice.sentBy })} · ${t('home.feed.unread')} · ${formatDateTime(notice.sentAt, today, lang)}`}
            </Text>
          </Pressable>
        ) : (
          <View style={styles.rows}>
            <Text variant="body" tone="ink2">
              {t('native.home.circularEmpty')}
            </Text>
            <Button tone="secondary" label={t('home.empty.action')} onPress={() => router.push('/(parent)/inbox')} />
          </View>
        )}
      </Section>

      <Section
        title={t('home.week.title')}
        status={loadStatus(week.status)}
        error={week.error}
        retry={() => void week.refetch()}
      >
        <WeekStrip today={today} entries={week.data ?? []} />
      </Section>

      <Section
        title={t('home.marks.title')}
        status={loadStatus(marks.status)}
        error={marks.error}
        retry={() => void marks.refetch()}
      >
        {latestMarks ? (
          <MarksBody
            latest={latestMarks}
            onOpen={() =>
              router.push({
                pathname: '/(parent)/learning',
                params: { child: child.id, tab: 'marks', exam: latestMarks.exam.id },
              })
            }
          />
        ) : (
          <EmptyState
            title={t('home.marks.emptyTitle')}
            description={t('home.marks.emptyDescription')}
            action={{
              label: t('home.marks.emptyAction'),
              onPress: () => router.push({ pathname: '/(parent)/learning', params: { child: child.id } }),
            }}
          />
        )}
      </Section>

      <ApplyLeaveSheet
        visible={leaveOpen}
        onClose={() => setLeaveOpen(false)}
        child={child}
        today={today}
        defaultFrom={today}
        defaultTo={today}
      />
    </View>
  )
}

function Section({
  title,
  status,
  error,
  retry,
  children,
}: {
  title: string
  status: LoadStatus
  error?: unknown
  retry: () => void
  children: React.ReactNode
}) {
  return (
    <Card style={styles.card}>
      <Text variant="heading" accessibilityRole="header">
        {title}
      </Text>
      <Loadable status={status} error={error} retry={retry}>
        {children}
      </Loadable>
    </Card>
  )
}

function FeesBody({ account, onPay }: { account: Parameters<typeof feeSummary>[0]; onPay: () => void }) {
  const t = useT('parentCore')
  const lang = usePrefs((s) => s.language)
  const { duePaise, nextDue, overdue } = feeSummary(account)
  const amount = formatRupeesFromPaise(duePaise)
  const date = nextDue ? formatDayMonth(parseISODate(nextDue.dueDate), lang) : ''
  if (duePaise > 0 && nextDue) {
    return (
      <View style={styles.rows}>
        <Text variant="display">{amount}</Text>
        <Text variant="body" tone={overdue ? 'bad' : 'ink2'}>
          {t(overdue ? 'home.tile.overdueOn' : 'home.tile.by', { date })}
        </Text>
        <Button
          label={overdue ? t('home.payOverdue', { amount }) : t('home.payBy', { amount, date })}
          onPress={onPay}
        />
      </View>
    )
  }
  return (
    <View style={styles.rows}>
      <Text variant="display">{t('home.tile.paid')}</Text>
      <Text variant="body" tone="good">
        {t('allFeesPaid')}
      </Text>
    </View>
  )
}

const EVENT_DOT: Record<string, string> = {
  holiday: colors.ink3,
  exam: modules.academics.color,
  ptm: modules.communication.color,
  event: modules.students.color,
  fee_due: modules.finance.color,
}

/** Today plus the next six days, with a dot per event, and each event listed once on its first day in the strip. */
function WeekStrip({
  today,
  entries,
}: {
  today: string
  entries: { id: string; title: string; date: string; endDate: string | null; type: string }[]
}) {
  const t = useT('parentCore')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const accent = useRoleAccent()
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i))
  const on = (iso: string) => entries.filter((e) => e.date <= iso && iso <= (e.endDate ?? e.date))
  const kindOf = (type: string) => c(`event.${type}`)
  const listed = entries
    .filter((e) => e.date <= days[6]! && (e.endDate ?? e.date) >= today)
    .sort((a, b) => a.date.localeCompare(b.date))
  return (
    <View style={styles.rows}>
      <View style={styles.week}>
        {days.map((iso) => {
          const d = parseISODate(iso)
          const events = on(iso)
          const summary = events.map((e) => `${e.title} (${kindOf(e.type)})`).join(', ')
          return (
            <View
              key={iso}
              accessible
              accessibilityLabel={`${formatDate(d, { lang })}: ${summary || t('home.week.nothing')}`}
              style={[styles.weekDay, iso === today && { borderColor: accent, borderWidth: 2 }]}
            >
              <Text variant="caption" tone="ink3">
                {weekdayName(d.getDay(), 'short', lang)}
              </Text>
              <Text variant="label">{d.getDate()}</Text>
              <View style={styles.dots}>
                {events.slice(0, 3).map((e) => (
                  <View key={e.id} style={[styles.dot, { backgroundColor: EVENT_DOT[e.type] ?? colors.ink3 }]} />
                ))}
              </View>
            </View>
          )
        })}
      </View>
      {listed.length ? (
        listed.map((e) => (
          <Text key={e.id} variant="body">
            {`${formatDate(parseISODate(e.date < today ? today : e.date), { lang })} · ${e.title} (${kindOf(e.type)})`}
          </Text>
        ))
      ) : (
        <Text variant="body" tone="ink2">
          {t('native.home.weekEmpty')}
        </Text>
      )}
    </View>
  )
}

function MarksBody({
  latest,
  onOpen,
}: {
  latest: {
    exam: { name: string }
    card: {
      subjects: {
        subjectId: string
        name: string
        marks: number | null
        maxMarks: number
        absent: boolean
        grade: string | null
      }[]
      total: number
      totalMax: number
      pct: number | null
      grade: string | null
    }
  }
  onOpen: () => void
}) {
  const t = useT('parentCore')
  const c = useT('common')
  const { card } = latest
  return (
    <View style={styles.rows}>
      <Text variant="label" tone="ink2">
        {latest.exam.name}
      </Text>
      {card.subjects.map((s) => (
        <View key={s.subjectId} style={styles.markRow}>
          <Text variant="body" style={styles.markName}>
            {s.name}
          </Text>
          <Text variant="body" weight="semibold">
            {s.absent ? c('att.absent') : s.marks == null ? t('home.marks.notEntered') : `${s.marks}/${s.maxMarks}`}
          </Text>
          <Text variant="body" weight="bold" style={styles.markGrade}>
            {s.grade ?? '—'}
          </Text>
        </View>
      ))}
      {card.totalMax > 0 ? (
        <View style={[styles.markRow, styles.total]}>
          <Text variant="body" weight="bold" style={styles.markName}>
            {c('total')}
          </Text>
          <Text variant="body" weight="bold">
            {`${card.total}/${card.totalMax}${card.pct != null ? ` · ${Math.round(card.pct)}%` : ''}`}
          </Text>
          <Text variant="body" weight="bold" style={styles.markGrade}>
            {card.grade ?? '—'}
          </Text>
        </View>
      ) : null}
      <Button tone="secondary" label={c('seeAll')} onPress={onOpen} />
    </View>
  )
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  titles: { flexShrink: 1, gap: 2 },
  stack: { gap: 16 },
  card: { gap: 12 },
  rows: { gap: 8 },
  tappable: { gap: 8, minHeight: sizes.control, justifyContent: 'center' },
  line: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  week: { flexDirection: 'row', gap: 4 },
  weekDay: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
    paddingVertical: 8,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: 'transparent',
    backgroundColor: colors.paper2,
  },
  dots: { flexDirection: 'row', gap: 2, height: 6 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  markRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  markName: { flex: 1 },
  markGrade: { minWidth: 28, textAlign: 'right' },
  total: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line, paddingTop: 8 },
})
