import { useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { useMyClaims, useMyLeave, useMyPayslips, useMyTimetable } from '../../data/staff/me-hr'
import { useStaffMe } from '../../data/staff/me'
import { useSchoolToday } from '../../data/today'
import { useT } from '../../i18n'
import { Card, EmptyState, Screen, Tabs, Text, type TabItem } from '../../ui'
import { useWaitingVisits } from '../../data/staff/admissions'
import { OutboxBanner } from '../OutboxBanner'
import { WaitingVisits } from '../admissions/bits'
import { Loadable } from '../Loadable'
import { UpdatedAt } from '../UpdatedAt'
import { AccountControls } from './AccountControls'
import { ClaimsTab } from './ClaimsTab'
import { LeaveTab } from './LeaveTab'
import { PayslipsTab } from './PayslipsTab'
import { TimetableTab } from './TimetableTab'

export type MeTab = 'leave' | 'payslips' | 'claims' | 'timetable'
const TABS: readonly MeTab[] = ['leave', 'payslips', 'claims', 'timetable']

/** The deep link's `tab` (`/staff/me?tab=leave|claims|payslips`), when it names one. */
export function meTabFrom(param: string | string[] | undefined): MeTab | null {
  const value = Array.isArray(param) ? param[0] : param
  return TABS.find((t) => t === value) ?? null
}

/**
 * Me for every staff role: the profile, then Leave / Payslips / Claims (and Timetable for teachers), then the language
 * switch and Sign out. Non-teaching staff and the principal have no timetable.
 */
export function StaffMe({ initialTab }: { initialTab?: MeTab | null }) {
  const t = useT('me')
  const me = useStaffMe()
  const today = useSchoolToday()
  const isTeacher = me.data?.role === 'teacher'
  const leave = useMyLeave()
  const claims = useMyClaims()
  const payslips = useMyPayslips()
  const timetable = useMyTimetable(today, isTeacher)
  const tabs: MeTab[] = isTeacher ? ['leave', 'payslips', 'claims', 'timetable'] : ['leave', 'payslips', 'claims']
  const [picked, setPicked] = useState<MeTab | null>(initialTab ?? null)
  // A notification link that arrives while Me is open moves to its tab.
  useEffect(() => {
    if (initialTab) setPicked(initialTab)
  }, [initialTab])
  const tab: MeTab = picked && tabs.includes(picked) ? picked : 'leave'

  const items: TabItem<MeTab>[] = tabs.map((k) => ({
    key: k,
    label: k === 'timetable' ? t('native.staff.me.tab.timetable') : t(`tabs.${k}`),
  }))
  const query = tab === 'leave' ? leave : tab === 'payslips' ? payslips : tab === 'claims' ? claims : timetable
  const person = leave.data?.staff ?? me.data?.staff ?? null
  // Admissions visits not sent yet, here too: the Admissions tab is hidden once the person's switch goes off, and a
  // visit refused for that reason must still be seen, sent again or discarded (empty: nothing shows).
  const waiting = useWaitingVisits()

  return (
    <Screen>
      <View style={styles.stack}>
        <Text variant="title" accessibilityRole="header">
          {t('native.staff.me.title')}
        </Text>
        <OutboxBanner />
        <WaitingVisits visits={waiting} />
        <Card style={{ gap: 4 }}>
          <Text variant="heading">{me.data?.user.name ?? ''}</Text>
          {person ? (
            <Text variant="body" tone="ink2">
              {person.designation
                ? t('profile.metaNoDate', { id: person.employeeId, designation: person.designation }).replace(
                    / · $/,
                    '',
                  )
                : person.employeeId}
            </Text>
          ) : null}
          {me.data ? (
            <Text variant="caption" tone="ink3">
              {me.data.school.name}
            </Text>
          ) : null}
        </Card>

        <Tabs tabs={items} active={tab} onChange={setPicked} />
        <Loadable status={query.status} error={query.error} retry={() => void query.refetch()}>
          {query.data === null ? (
            <EmptyState title={t('native.staff.me.noRecord')} description={t('native.staff.me.noRecordBody')} />
          ) : tab === 'leave' && leave.data ? (
            <LeaveTab my={leave.data} />
          ) : tab === 'payslips' && payslips.data ? (
            <PayslipsTab payslips={payslips.data} />
          ) : tab === 'claims' && claims.data ? (
            <ClaimsTab claims={claims.data} today={leave.data?.today ?? claims.data.today} />
          ) : tab === 'timetable' && timetable.data && today ? (
            <TimetableTab data={timetable.data} today={today} />
          ) : null}
        </Loadable>
        <UpdatedAt at={query.dataUpdatedAt} />

        <AccountControls />
      </View>
    </Screen>
  )
}

const styles = StyleSheet.create({ stack: { gap: 16 } })
