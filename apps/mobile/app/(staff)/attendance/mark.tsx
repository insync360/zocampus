import { useLocalSearchParams } from 'expo-router'
import { teacherPeriodsOn } from '@shared/staff-today'
import { isIsoDate } from '@shared/timetable'
import { Loadable } from '../../../src/components/Loadable'
import { MarkRegister, markRegisterKey } from '../../../src/components/staff/MarkRegister'
import { canMarkAttendance, useMyTimetable, useOpenRegister, useSchoolClock } from '../../../src/data/staff/attendance'
import { useStaffMe } from '../../../src/data/staff/me'
import { labelsFrom } from '../../../src/data/staff/registers'
import { useT } from '../../../src/i18n'
import { EmptyState, Screen } from '../../../src/ui'

// /(staff)/attendance/mark?sectionId=&period=&date=: one register (no period = the morning register; no date = today).
export default function MarkAttendanceScreen() {
  const params = useLocalSearchParams<{ sectionId?: string; period?: string; date?: string }>()
  const t = useT('teacher')
  const me = useStaffMe()
  const { today } = useSchoolClock()
  const period = Number(params.period) || undefined
  const date = params.date && isIsoDate(params.date) ? params.date : today
  const sectionId = params.sectionId ?? ''
  const open = useOpenRegister(sectionId && date ? { sectionId, date, ...(period ? { period } : {}) } : null)
  const timetable = useMyTimetable(date)
  const slot =
    period && date && timetable.data
      ? teacherPeriodsOn(timetable.data, date).find((p) => p.sectionId === sectionId && p.period === period)
      : undefined
  const subject = slot ? labelsFrom(timetable.data, undefined).subject(slot.subjectId) : undefined
  const notFound = open.isError && (open.error as { status?: number } | null)?.status === 404

  return (
    // The register is its own virtualised list, so the screen doesn't scroll around it.
    <Screen scroll={false}>
      {!sectionId || notFound || (open.data && open.data.roster.length === 0) ? (
        <EmptyState title={t('mark.notFoundTitle')} description={t('mark.notFoundDesc')} />
      ) : (
        <Loadable
          status={
            open.status === 'success' && today && me.data ? 'success' : open.status === 'error' ? 'error' : 'pending'
          }
          error={open.error}
          retry={() => void open.refetch()}
        >
          {open.data && today && me.data ? (
            <MarkRegister
              // Fresh local state (marks, Idempotency-Keys) for every register, and again when the register itself changes
              // (someone else's submission won, or a correction landed). Two unmarked registers never share one.
              key={markRegisterKey(open.data)}
              data={open.data}
              today={today}
              canMark={canMarkAttendance(me.data.permissions)}
              subject={subject || undefined}
            />
          ) : null}
        </Loadable>
      )}
    </Screen>
  )
}
