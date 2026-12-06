import { useLocalSearchParams } from 'expo-router'
import { meTabFrom, StaffMe } from '../../../src/components/staffMe/StaffMe'

// Me for every staff role (profile, leave, payslips, claims, timetable) with the language switch and Sign out.
// `?tab=leave|claims|payslips` opens that tab (a notification link).
export default function StaffMeScreen() {
  const params = useLocalSearchParams<{ tab?: string | string[] }>()
  return <StaffMe initialTab={meTabFrom(params.tab)} />
}
