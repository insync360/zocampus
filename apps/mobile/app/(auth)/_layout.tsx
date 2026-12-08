import { Stack } from 'expo-router'
import { useEffect } from 'react'
import { abandonFirstScreen } from '../../src/reporting'
import { colors } from '../../src/theme'

export default function AuthLayout() {
  // A launch that goes through school selection or sign-in is not a first-screen time: drop that trace.
  useEffect(() => abandonFirstScreen(), [])
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper2 } }} />
}
