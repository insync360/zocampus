import { Stack } from 'expo-router'
import { useEffect } from 'react'
import { abandonFirstScreen } from '../../src/reporting'
import { pColors } from '../../src/parentTheme'

export default function AuthLayout() {
  // A launch that goes through school selection or sign-in is not a first-screen time: drop that trace.
  useEffect(() => abandonFirstScreen(), [])
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: pColors.surface } }} />
}
