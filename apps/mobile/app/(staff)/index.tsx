import { Redirect, type Href } from 'expo-router'
import { useEffect } from 'react'
import { NonTeachingToday } from '../../src/components/staff/NonTeachingToday'
import { PrincipalToday } from '../../src/components/staff/PrincipalToday'
import { TeacherToday } from '../../src/components/staff/TeacherToday'
import { Loadable } from '../../src/components/Loadable'
import { useStaffMe } from '../../src/data/staff/me'
import { markFirstScreen } from '../../src/reporting'
import { Screen } from '../../src/ui'

// Today, by role (the web's StaffHome): the teacher's day, the principal's (lane P1), or non-teaching staff's.
export default function StaffToday() {
  const me = useStaffMe()
  // The first tab has its data on screen: the end of this launch's first_screen trace.
  const ready = !!me.data
  useEffect(() => {
    if (ready) markFirstScreen()
  }, [ready])
  // A sales executive has no Today: their tab is Admissions.
  if (me.data?.role === 'sales_executive') return <Redirect href={'/(staff)/admissions' as Href} />
  // A warden has no Today either: their tab is Hostel.
  if (me.data?.role === 'warden') return <Redirect href={'/(staff)/hostel' as Href} />
  if (me.data?.role === 'principal') return <PrincipalToday />
  if (me.data?.role === 'staff') return <NonTeachingToday me={me.data} />
  if (me.data) return <TeacherToday me={me.data} />
  return (
    <Screen>
      <Loadable status={me.status === 'success' ? 'error' : me.status} error={me.error} retry={() => void me.refetch()}>
        {null}
      </Loadable>
    </Screen>
  )
}
