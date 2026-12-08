import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { isLocked, useLock } from '../lock/lockStore'
import { usePrefs } from '../store/prefs'
import { colors, radii, status } from '../theme'
import { Text } from './Text'

export type ToastKind = 'success' | 'info' | 'error'
interface ToastState {
  message: string
  kind: ToastKind
  id: number
}

const KIND_COLOR: Record<ToastKind, string> = {
  success: status.good.color,
  info: colors.brand,
  error: status.bad.color,
}
const DURATION_MS = 3500

interface ToastApi {
  show: (message: string, kind?: ToastKind) => void
}

const ToastContext = createContext<ToastApi | null>(null)

/** Mount once near the root. A toast reuses the button's verb, as on the web ("Mark attendance" -> "Attendance marked"). */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastState | null>(null)
  const counter = useRef(0)
  const held = useRef<{ message: string; kind: ToastKind } | null>(null)
  const locked = useLock(isLocked)
  const signedIn = usePrefs((s) => s.role !== null)
  const show = useCallback((message: string, kind: ToastKind = 'success') => {
    // Screens kept mounted under the lock layer must not speak over it: the latest toast is held until unlock.
    if (isLocked(useLock.getState())) {
      held.current = { message, kind }
      return
    }
    counter.current += 1
    setToast({ message, kind, id: counter.current })
  }, [])

  // A held toast belongs to the person who raised it: signing out drops it, then unlock shows what is left.
  useEffect(() => {
    if (!signedIn) held.current = null
  }, [signedIn])
  useEffect(() => {
    if (locked || !held.current) return
    const next = held.current
    held.current = null
    // A notice shown at the same moment (unlock turned off) wins: the held toast only fills an empty slot.
    counter.current += 1
    setToast((current) => current ?? { message: next.message, kind: next.kind, id: counter.current })
  }, [locked])

  useEffect(() => {
    if (!toast) return undefined
    const timer = setTimeout(() => setToast(null), DURATION_MS)
    return () => clearTimeout(timer)
  }, [toast])

  return (
    <ToastContext.Provider value={{ show }}>
      {children}
      {toast ? (
        <View pointerEvents="none" style={styles.host}>
          <View
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            accessibilityLabel={toast.message}
            style={[styles.toast, { borderLeftColor: KIND_COLOR[toast.kind] }]}
          >
            <Text variant="label" tone="onAccent">
              {toast.message}
            </Text>
          </View>
        </View>
      ) : null}
    </ToastContext.Provider>
  )
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast must be used inside <ToastProvider>')
  return ctx
}

const styles = StyleSheet.create({
  host: { position: 'absolute', left: 16, right: 16, bottom: 32 },
  toast: {
    backgroundColor: colors.ink,
    borderRadius: radii.control,
    borderLeftWidth: 4,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
})
