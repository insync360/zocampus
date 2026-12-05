// Whether the app is in the foreground: the polls (the Inbox badge, the circulars) run only then.
import { useEffect, useState } from 'react'
import { AppState } from 'react-native'

export function useAppActive(): boolean {
  const [active, setActive] = useState(AppState.currentState === 'active')
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => setActive(next === 'active'))
    return () => sub.remove()
  }, [])
  return active
}
