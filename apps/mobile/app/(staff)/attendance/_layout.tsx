import { Stack } from 'expo-router'
import { colors } from '../../../src/theme'

// The Attendance tab is a stack: history, then a register on top. Leaving a register pops (unmounts) it, so the next
// one opens with its own marks and its own Idempotency-Key. Opened from Today, back still lands on the history.
export const unstable_settings = { anchor: 'index' }

export default function AttendanceStack() {
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper2 } }} />
}
