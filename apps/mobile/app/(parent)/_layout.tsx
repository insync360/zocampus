import { Redirect, Stack } from 'expo-router'
import { usePrefs } from '../../src/store/prefs'
import { colors } from '../../src/theme'
import { RoleProvider } from '../../src/ui'

export default function ParentLayout() {
  const role = usePrefs((s) => s.role)
  if (!role) return <Redirect href="/sign-in" />
  if (role !== 'parent') return <Redirect href="/(staff)" />
  return (
    <RoleProvider role="parent">
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper2 } }} />
    </RoleProvider>
  )
}
