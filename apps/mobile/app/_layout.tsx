import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
import { router, Stack, usePathname, type ErrorBoundaryProps } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'
import { useEffect } from 'react'
import Constants from 'expo-constants'
import { View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { appApi } from '../src/api/client'
import { clearQueryCache, persistOptions, queryClient } from '../src/api/queryClient'
import { config } from '../src/config'
import { onOutboxFlushed } from '../src/data/staff/outbox'
import { useAppFonts } from '../src/fonts'
import { useScript, useT } from '../src/i18n'
import { AppLockGate } from '../src/lock/AppLockGate'
import { useNotificationTaps, usePendingLink } from '../src/notificationTaps'
import { watchPushToken } from '../src/push'
import {
  initReporting,
  noteRoute,
  reportError,
  reportingAllowed,
  reportOutboxFailures,
  watchReportingContext,
} from '../src/reporting'
import { usePrefs } from '../src/store/prefs'
import { colors } from '../src/theme'
import { Button, FontsReadyContext, ScriptContext, Text, ToastProvider } from '../src/ui'
import { useWebLinks } from '../src/webLinks'

void SplashScreen.preventAutoHideAsync()

// Crash and performance reporting starts with the app (the first_screen trace runs from here). It is on only in a
// release build with a Firebase app (src/reporting.ts); the context keys follow the session from then on.
initReporting({
  variant: config.variant,
  enabled: reportingAllowed(),
  appVersion: `${Constants.expoConfig?.version ?? ''} (${config.versionCode})`,
})
watchReportingContext(usePrefs)
// Writes the outbox dropped for good (refused, or a week old) are reported by code and status only.
onOutboxFlushed(reportOutboxFailures)

/** The root error boundary (Expo Router): reports the error, scrubbed, and offers to try again. */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  const ui = useT('ui')
  const common = useT('common')
  useEffect(() => {
    reportError(error, 'root-boundary')
  }, [error])
  return (
    <View style={{ flex: 1, justifyContent: 'center', padding: 24, gap: 16, backgroundColor: colors.paper2 }}>
      <Text variant="title" accessibilityRole="header">
        {ui('error.title')}
      </Text>
      <Button label={common('retry')} onPress={() => void retry()} />
    </View>
  )
}

export default function RootLayout() {
  // The splash waits for the saved prefs (the language) and then only for that language's base weight; the rest load
  // behind the first screen. A font that fails to load never leaves the app on the splash: the system font stands in.
  const script = useScript()
  const { launched, ready: fontsReady } = useAppFonts()
  useEffect(() => {
    if (launched) void SplashScreen.hideAsync()
  }, [launched])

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
  // A launch that opens on a notification's or link's screen (not the first tab) is not timed as first_screen.
  const pathname = usePathname()
  useEffect(() => noteRoute(pathname), [pathname])

  if (!launched) return null

  return (
    <SafeAreaProvider>
      <PersistQueryClientProvider client={queryClient} persistOptions={persistOptions}>
        <ScriptContext.Provider value={script}>
          <FontsReadyContext.Provider value={fontsReady}>
            <ToastProvider>
              <StatusBar style="dark" />
              {/* The lock sits over the navigator: while locked no screen mounts, so no link can route past it. */}
              <AppLockGate>
                <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper2 } }} />
              </AppLockGate>
            </ToastProvider>
          </FontsReadyContext.Provider>
        </ScriptContext.Provider>
      </PersistQueryClientProvider>
    </SafeAreaProvider>
  )
}
