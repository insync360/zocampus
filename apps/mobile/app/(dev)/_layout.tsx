import { Redirect, Stack } from 'expo-router'

// The kit page is the app's /styleguide: development builds only.
export default function DevLayout() {
  if (!__DEV__) return <Redirect href="/" />
  return <Stack screenOptions={{ headerShown: false }} />
}
