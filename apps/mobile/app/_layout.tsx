import { useFonts } from 'expo-font'
import { Stack } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { fontAssets } from '../src/fonts'
import { colors } from '../src/theme'
import { ToastProvider } from '../src/ui'

void SplashScreen.preventAutoHideAsync()

export default function RootLayout() {
  // A font that fails to load must not leave the app on the splash screen: fall back to the system font.
  const [loaded, error] = useFonts(fontAssets)
  useEffect(() => {
    if (loaded || error) void SplashScreen.hideAsync()
  }, [loaded, error])
  if (!loaded && !error) return null

  return (
    <SafeAreaProvider>
      <ToastProvider>
        <StatusBar style="dark" />
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper2 } }} />
      </ToastProvider>
    </SafeAreaProvider>
  )
}
