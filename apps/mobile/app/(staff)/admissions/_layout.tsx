import { Stack } from 'expo-router'
import { useEffect } from 'react'
import { sweepVisitPhotos } from '../../../src/data/staff/admissions'
import { colors } from '../../../src/theme'

// The Admissions tab is a stack: Today and My leads, then a lead, then the visit flow on top. Leaving the visit flow
// pops (unmounts) it, so a photo taken and not saved is deleted with it.
export const unstable_settings = { anchor: 'index' }

export default function AdmissionsStack() {
  // A photo left by a visit flow the app was killed in (between the shutter and Save) is deleted on the next open.
  useEffect(() => {
    void sweepVisitPhotos().catch(() => undefined)
  }, [])
  return <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper2 } }} />
}
