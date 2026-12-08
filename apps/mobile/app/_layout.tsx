import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
import { useFonts } from 'expo-font'
import { router, Stack } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { appApi } from '../src/api/client'
import { clearQueryCache, persistOptions, queryClient } from '../src/api/queryClient'
import { config } from '../src/config'
import { fontAssets } from '../src/fonts'
import { useScript } from '../src/i18n'
import { AppLockGate } from '../src/lock/AppLockGate'
import { useNotificationTaps, usePendingLink } from '../src/notificationTaps'
import { watchPushToken } from '../src/push'
import { usePrefs } from '../src/store/prefs'
import { colors } from '../src/theme'
import { ScriptContext, ToastProvider } from '../src/ui'
import { useWebLinks } from '../src/webLinks'

void SplashScreen.preventAutoHideAsync()

export default function RootLayout() {
  // A font that fails to load must not leave the app on the splash screen: fall back to the system font.
  const [loaded, error] = useFonts(fontAssets)
  const script = useScript()
  useEffect(() => {
    if (loaded || error) void SplashScreen.hideAsync()
  }, [loaded, error])

  // However the session ends (signed out here, or a refresh the server refused), nothing of it stays on the phone,
  // and the app goes back to sign-in at the same school.
  useEffect(
    () =>
      appApi.onSignedOut(() => {
        void clearQueryCache()
        // A notification's link belonged to the session that ended, so it goes. A school web link (it carries its
        // school) belongs to nobody: it waits through sign-in, then opens, or shows the mismatch screen if the person
        // signs in somewhere else (src/webLinks.ts). This is also what keeps it when a stale session is refused at launch.
        if (!usePendingLink.getState().school) usePendingLink.getState().set(null)
        router.replace('/sign-in')
      }),
    [],
  )

  // A tapped notification opens its screen once the session is ready (src/notificationTaps.ts), and a replaced FCM
  // token is registered again while someone is signed in.
  useNotificationTaps()
  // A school web link waits for the shell like a tap (app/+native-intent.ts); any other https address that opened the
  // app goes to an in-app browser tab.
  useWebLinks()
  useEffect(() => watchPushToken({ api: appApi.api, prefs: usePrefs, variant: config.variant }), [])

  if (!loaded && !error) return null

  return (
    <SafeAreaProvider>
      <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
        <ScriptContext.Provider value={script}>
          <ToastProvider>
            <StatusBar style="dark" />
            {/* The lock sits over the navigator: while locked no screen mounts, so no link can route past it. */}
            <AppLockGate>
              <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper2 } }} />
            </AppLockGate>
          </ToastProvider>
        </ScriptContext.Provider>
      </PersistQueryClientProvider>
    </SafeAreaProvider>
  )
}
