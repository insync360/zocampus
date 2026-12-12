import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { attendancePercent, leaveCoveringDay, yearStartOf } from '@shared/attendance-office'
import { ApplyLeaveSheet } from '../../../src/components/ApplyLeaveSheet'
import { DayDetail } from '../../../src/components/DayDetail'
import { Loadable, type LoadStatus } from '../../../src/components/Loadable'
import { CalendarCard, MonthSummaryCard } from '../../../src/components/parent/attendanceCards'
import { AbsencesCard, LeaveRequestsCard } from '../../../src/components/parent/attendanceLists'
import { PEmptyState } from '../../../src/components/parent/homeEmpty'
import { ParentHeader } from '../../../src/components/parent/ParentHeader'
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
import { pSpace } from '../../../src/parentTheme'
import { usePrefs } from '../../../src/store/prefs'
import { PScreen, PText } from '../../../src/ui/parent'

function combine(...statuses: LoadStatus[]): LoadStatus {
  if (statuses.includes('error')) return 'error'
  if (statuses.includes('pending')) return 'pending'
  return 'success'
}

/**
 * Attendance (the attendance export), opened from Home's attendance card, links and notification taps: the term line
 * and title, the month card with "Apply leave", the month strip and calendar, a tapped day's detail, the leave
 * requests and the recent absences.
 */
export default function ParentAttendance() {
  const t = useT('parentCore')
  const c = useT('common')
  const { status: childrenStatus, retry: retryChildren } = useChildren()
  const { child } = useSelectedChild()
  const today = useSchoolToday()

  const ready = Boolean(today) && childrenStatus === 'ready'
  return (
    <PScreen header={<ParentHeader />}>
      {child && today && ready ? (
        <AttendanceBody key={child.id} child={child} today={today} />
      ) : (
        <>
          {/* The title shows from the first frame, also while the children load or after they fail. */}
          <PText variant="display" accessibilityRole="header">
            {c('attendance')}
          </PText>
          <Loadable status={today ? childrenStatus : 'pending'} retry={retryChildren}>
            <PEmptyState title={t('noChild.title')} description={t('noChild.description')} />
          </Loadable>
        </>
      )}
    </PScreen>
  )
}

type ChildOf = NonNullable<ReturnType<typeof useSelectedChild>['child']>

function AttendanceBody({ child, today }: { child: ChildOf; today: string }) {
  const t = useT('parentCore')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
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

  const status = combine(days.status, leaves.status)
  const retry = () => {
    void days.refetch()
    void leaves.refetch()
  }
  const sel = selected && selected.startsWith(month) ? selected : null

  return (
    <View style={styles.stack}>
      <View style={styles.titles}>
        {status === 'success' ? (
          <PText variant="label" tone="variant">
            {t('att.termLine', { pct: termPct })}
          </PText>
        ) : null}
        <PText variant="display" accessibilityRole="header">
          {c('attendance')}
        </PText>
      </View>
      <Loadable status={status} error={days.error ?? leaves.error} retry={retry}>
        <MonthSummaryCard
          month={month}
          lang={lang}
          summary={summary}
          updatedAt={days.dataUpdatedAt}
          onApplyLeave={() => openLeave()}
        />

        <CalendarCard
          months={months}
          month={month}
          current={current}
          today={today}
          lang={lang}
          childName={child.name}
          days={allDays}
          leaves={allLeaves}
          holidays={holidays}
          selected={sel}
          working={summary.working}
          onMonth={(m) => {
            setPicked(m)
            setSelected(null)
          }}
          onSelect={setSelected}
        />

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
          <PText variant="bodySm" tone="variant">
            {t('native.attendance.pickDay')}
          </PText>
        )}

        <AbsencesCard
          absences={absences}
          leaves={allLeaves}
          lang={lang}
          childName={child.name}
          reasonLabel={reasonLabel}
          onOpenDay={(iso) => {
            setPicked(iso.slice(0, 7))
            setSelected(iso)
          }}
          onApplyLeave={() => openLeave()}
        />

        <LeaveRequestsCard
          requests={requests}
          lang={lang}
          childName={child.name}
          reasonLabel={reasonLabel}
          statusLabel={statusLabel}
          onApplyLeave={() => openLeave()}
        />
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

const styles = StyleSheet.create({
  stack: { gap: pSpace.xl },
  titles: { gap: pSpace.xs, paddingTop: pSpace.xs },
})
