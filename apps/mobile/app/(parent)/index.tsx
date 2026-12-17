import { useRouter } from 'expo-router'
import { useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { attendancePercent, leaveCoveringDay } from '@shared/attendance-office'
import { formatDateLong, parseISODate } from '@shared/format'
import { ApplyLeaveSheet } from '../../src/components/ApplyLeaveSheet'
import { Loadable, type LoadStatus } from '../../src/components/Loadable'
import { HomeAttendanceCard } from '../../src/components/parent/homeAttendanceCard'
import { PEmptyState } from '../../src/components/parent/homeEmpty'
import { CircularFocusCard, FeesFocusCard, HomeworkFocusCard } from '../../src/components/parent/homeFocus'
import { MarksCard } from '../../src/components/parent/homeMarksWeek'
import { WeekCard } from '../../src/components/parent/homeWeek'
import { PUpdatedAt } from '../../src/components/parent/homeUpdatedAt'
import { ParentHeader } from '../../src/components/parent/ParentHeader'
import { dayKindFor, useLeaveRequests, useStudentDays } from '../../src/data/attendance'
import { holidayDates } from '../../src/data/calendar'
import { useChildren, useSelectedChild, type Child } from '../../src/data/children'
import {
  useFeeAccount,
  useHostelLine,
  useLatestHomework,
  useLatestMarks,
  useLatestUnreadCircular,
  useWeekCalendar,
} from '../../src/data/home'
import { useSchoolToday } from '../../src/data/today'
import { useT } from '../../src/i18n'
import { pSpace } from '../../src/parentTheme'
import { markFirstScreen } from '../../src/reporting'
import { usePrefs } from '../../src/store/prefs'
import { PScreen, PText, SectionTitle } from '../../src/ui/parent'

/**
 * Home (home_dashboard): the selected child's day in one scroll. The date and school over "{name}'s day", the
 * attendance card (opens Attendance), then "Today's focus": fees, the latest homework, the latest unread circular,
 * the latest marks and this week. The bus tile is left out until transport has an API.
 */
export default function ParentHome() {
  const t = useT('parentCore')
  const { status, retry } = useChildren()
  const { child } = useSelectedChild()
  const today = useSchoolToday()
  const lang = usePrefs((s) => s.language)
  const school = usePrefs((s) => s.school)
  const firstName = child?.name.split(' ')[0] ?? ''
  // The first tab has its data on screen: the end of this launch's first_screen trace.
  const ready = status === 'ready' && !!today
  useEffect(() => {
    if (ready) markFirstScreen()
  }, [ready])
  const dateLine = [today ? formatDateLong(parseISODate(today), { lang }) : '', school?.name ?? '']
    .filter(Boolean)
    .join(' · ')
  return (
    <PScreen header={<ParentHeader />}>
      <View style={styles.greeting}>
        {dateLine ? (
          <PText variant="label" tone="variant">
            {dateLine}
          </PText>
        ) : null}
        <PText variant="display" accessibilityRole="header">
          {child ? t('home.title', { name: firstName }) : ''}
        </PText>
      </View>
      <Loadable status={today ? status : 'pending'} retry={retry}>
        {child && today ? (
          <HomeBody key={child.id} child={child} today={today} />
        ) : (
          <PEmptyState title={t('noChild.title')} description={t('noChild.description')} />
        )}
      </Loadable>
    </PScreen>
  )
}

function loadStatus(status: 'pending' | 'error' | 'success'): LoadStatus {
  return status
}

function HomeBody({ child, today }: { child: Child; today: string }) {
  const t = useT('parentCore')
  const router = useRouter()
  const [leaveOpen, setLeaveOpen] = useState(false)

  const days = useStudentDays(child.id, today)
  const leaves = useLeaveRequests(child.id)
  const fees = useFeeAccount(child.id)
  const homework = useLatestHomework(child.id)
  const circular = useLatestUnreadCircular(child.id)
  const week = useWeekCalendar(child.id, today)
  const marks = useLatestMarks(child.id)
  const hostel = useHostelLine(child.id).data

  // The oldest answer on screen: what "Updated" tells a parent reading the saved copy offline.
  const stamps = [days, leaves, fees, homework, circular, week, marks].map((q) => q.dataUpdatedAt).filter((n) => n > 0)
  const updatedAt = stamps.length ? Math.min(...stamps) : 0

  const allDays = days.data?.days ?? []
  const allLeaves = leaves.data ?? []
  const todayRecord = allDays.find((d) => d.date === today)
  // A school holiday with no register reads as a holiday, not as "not marked yet".
  const kind = dayKindFor(today, todayRecord, allLeaves, holidayDates(week.data ?? []).has(today), today)
  const termPct = attendancePercent(allDays.map((d) => d.status))
  const leaveApplied = Boolean(leaveCoveringDay(allLeaves, today))
  const latestMarks = marks.data

  const learning = (params: Record<string, string>) =>
    router.push({ pathname: '/(parent)/learning', params: { child: child.id, ...params } })

  return (
    <View style={styles.stack}>
      <PUpdatedAt at={updatedAt} />
      {hostel ? (
        <PText variant="body" tone="variant">
          {t('home.hostel', { building: hostel.buildingName, room: hostel.roomNumber, bed: hostel.bedLabel })}
        </PText>
      ) : null}
      <HomeAttendanceCard
        status={loadStatus(days.status === 'success' ? leaves.status : days.status)}
        error={days.error ?? leaves.error}
        retry={() => {
          void days.refetch()
          void leaves.refetch()
        }}
        kind={kind}
        todayRecord={todayRecord}
        leaveApplied={leaveApplied}
        termPct={termPct}
        onApplyLeave={() => setLeaveOpen(true)}
        onSeeAll={() => router.push({ pathname: '/(parent)/attendance', params: { child: child.id } })}
      />

      <View style={styles.focus}>
        <SectionTitle title={t('native.home.focusTitle')} />
        <FeesFocusCard
          account={fees.data}
          load={{ status: loadStatus(fees.status), error: fees.error, retry: () => void fees.refetch() }}
          onPay={() => router.push({ pathname: '/(parent)/fees', params: { child: child.id } })}
        />
        <HomeworkFocusCard
          latest={homework.data}
          today={today}
          load={{ status: loadStatus(homework.status), error: homework.error, retry: () => void homework.refetch() }}
          onOpen={(hw) => learning({ tab: 'homework', hw })}
        />
        <CircularFocusCard
          notice={circular.data}
          today={today}
          load={{ status: loadStatus(circular.status), error: circular.error, retry: () => void circular.refetch() }}
          onOpen={(id) => router.push({ pathname: '/(parent)/inbox', params: { tab: 'circulars', id } })}
          onOpenInbox={() => router.push('/(parent)/inbox')}
        />
        <MarksCard
          latest={latestMarks}
          load={{ status: loadStatus(marks.status), error: marks.error, retry: () => void marks.refetch() }}
          onOpen={() => latestMarks && learning({ tab: 'marks', exam: latestMarks.exam.id })}
          onOpenLearning={() => learning({})}
        />
        <WeekCard
          today={today}
          entries={week.data ?? []}
          load={{ status: loadStatus(week.status), error: week.error, retry: () => void week.refetch() }}
          onPick={(date) =>
            router.push({ pathname: '/(parent)/inbox', params: { tab: 'calendar', date, at: String(Date.now()) } })
          }
        />
      </View>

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

const styles = StyleSheet.create({
  greeting: { gap: pSpace.xs, paddingTop: pSpace.xs },
  stack: { gap: pSpace.xl },
  focus: { gap: pSpace.md },
})
