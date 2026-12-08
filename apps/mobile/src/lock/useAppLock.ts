import { useEffect, useState } from 'react'
import { AppState, type AppStateStatus } from 'react-native'
import { biometricsAvailable, useLock } from './lockStore'

/** Tells the lock when the app leaves and returns; it decides (60 s or more away) whether to lock. */
export function useLockOnReturn(): void {
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state: AppStateStatus) => {
      if (state === 'background') useLock.getState().noteBackground()
      else if (state === 'active') useLock.getState().noteActive()
    })
    return () => sub.remove()
  }, [])
}

/** null while the phone is being asked; true when fingerprint unlock can be offered. */
export function useBiometricsAvailable(): boolean | null {
  const [available, setAvailable] = useState<boolean | null>(null)
  useEffect(() => {
    let live = true
    void biometricsAvailable().then((ok) => {
      if (live) setAvailable(ok)
    })
    return () => {
      live = false
    }
  }, [])
  return available
}
