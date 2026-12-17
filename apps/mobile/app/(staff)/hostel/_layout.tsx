import { Stack } from 'expo-router'
import { colors } from '../../../src/theme'

// The Hostel tab is a stack: the warden's buildings, then one building's roll call on top. Leaving a roll call pops
// (unmounts) it, so marks changed on screen and not submitted are dropped with it.
export const unstable_settings = { anchor: 'index' }

export default function HostelStack() {
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper2 } }} />
}
