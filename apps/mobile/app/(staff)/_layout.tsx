import { Redirect, Stack } from 'expo-router'
import { usePrefs } from '../../src/store/prefs'
import { colors } from '../../src/theme'
import { RoleProvider } from '../../src/ui'

// Teachers, the principal and non-teaching staff: one home in Phase 0, each in their role's accent.
export default function StaffLayout() {
  const role = usePrefs((s) => s.role)
  if (!role) return <Redirect href="/sign-in" />
  if (role === 'parent') return <Redirect href="/(parent)" />
  return (
    <RoleProvider role={role}>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper2 } }} />
    </RoleProvider>
  )
}
