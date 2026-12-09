import { router, usePathname } from 'expo-router'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { BackHandler, Modal, StyleSheet, View } from 'react-native'
import { useT } from '../i18n'
import { abandonFirstScreen } from '../reporting'
import { usePrefsHydrated } from '../store/prefs'
import { useToast } from '../ui'
import { LockScreen } from './LockScreen'
import { useLock } from './lockStore'
import { useLockOnReturn } from './useAppLock'

/**
 * Sits over the navigator. On a cold start nothing is mounted until unlock. On a later lock (back after a minute or
 * more) the navigator stays mounted, so nothing the person was doing is lost, and an opaque full-screen Modal covers it
 * (above any open sheet); what is underneath is hidden from TalkBack and can't be touched, and Back is swallowed. Links wait in usePendingLink (src/notificationTaps.ts):
 * the shells don't take one while the app is locked or may be about to lock (canTakeLinks).
 */
export function AppLockGate({ children }: { children: ReactNode }) {
  const hydrated = usePrefsHydrated()
  const t = useT('shell')
  const toast = useToast()
  const enabled = useLock((s) => s.enabled)
  const locked = useLock((s) => s.locked)
  const notice = useLock((s) => s.notice)
  const [failed, setFailed] = useState(false)
  // Signing out from the lock screen: the cover stays up until sign-in is on its way, so the last screen is never shown.
  const [leaving, setLeaving] = useState(false)
  const [signedOutHere, setSignedOutHere] = useState(false)
  const [replaced, setReplaced] = useState(false)
  const pathname = usePathname()
  const opened = useRef(false)
  useLockOnReturn()

  const base = hydrated && enabled && locked
  const showing = base || (hydrated && leaving)
  if (hydrated && !base) opened.current = true

  // A cold start that opens on the lock is not timed as first_screen: the unlock is the person's time, not the app's.
  useEffect(() => {
    if (base && !opened.current) abandonFirstScreen()
  }, [base])

  // Ask the phone as soon as the lock shows (a cold start, or coming back after a while).
  useEffect(() => {
    if (!base) return
    setFailed(false)
    void useLock
      .getState()
      .unlock()
      .then((ok) => setFailed(!ok))
  }, [base])

  // Back must not reach the screens under the lock (it would pop them, or open their dialogs).
  useEffect(() => {
    if (!showing) return undefined
    const sub = BackHandler.addEventListener('hardwareBackPress', () => true)
    return () => sub.remove()
  }, [showing])

  useEffect(() => {
    if (!notice) return
    toast.show(t('native.lock.turnedOff'), 'info')
    useLock.getState().clearNotice()
  }, [notice, toast, t])

  // Signed out from the lock screen: the session is gone and unlock is off. Once the navigator exists, go to sign-in
  // while the cover is still up, then lift the cover.
  useEffect(() => {
    if (!signedOutHere || base) return
    setSignedOutHere(false)
    router.replace('/sign-in')
    setReplaced(true)
  }, [signedOutHere, base])

  // The cover lifts when the app really is on the sign-in route, with a fallback so it can never stay stuck.
  useEffect(() => {
    if (leaving && replaced && pathname === '/sign-in') {
      setLeaving(false)
      setReplaced(false)
    }
  }, [leaving, replaced, pathname])
  useEffect(() => {
    if (!leaving) return undefined
    const timer = setTimeout(() => {
      setLeaving(false)
      setReplaced(false)
    }, COVER_FALLBACK_MS)
    return () => clearTimeout(timer)
  }, [leaving])

  if (!hydrated) return null
  const lockScreen = (
    <LockScreen
      failed={failed}
      onSigningOut={() => setLeaving(true)}
      onSignedOut={() => setSignedOutHere(true)}
      onSignOutFailed={() => setLeaving(false)}
      onUnlock={() => {
        void useLock
          .getState()
          .unlock()
          .then((ok) => setFailed(!ok))
      }}
    />
  )
  if (base && !opened.current) return lockScreen
  return (
    <View style={styles.fill}>
      <View
        style={styles.fill}
        pointerEvents={showing ? 'none' : 'auto'}
        accessibilityElementsHidden={showing}
        importantForAccessibility={showing ? 'no-hide-descendants' : 'auto'}
      >
        {children}
      </View>
      {/* Its own Modal (an Android window shown after any open sheet), so nothing can sit above it. */}
      {showing ? (
        <Modal
          testID="app-lock-modal"
          visible
          transparent={false}
          animationType="none"
          statusBarTranslucent
          onRequestClose={swallowBack}
        >
          {lockScreen}
        </Modal>
      ) : null}
    </View>
  )
}

const swallowBack = () => undefined

/** The longest the sign-out cover can stay up if the sign-in route is never reported. */
const COVER_FALLBACK_MS = 2000

const styles = StyleSheet.create({
  fill: { flex: 1 },
})
