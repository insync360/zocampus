import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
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
  const show = useCallback((message: string, kind: ToastKind = 'success') => {
    counter.current += 1
    setToast({ message, kind, id: counter.current })
  }, [])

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
