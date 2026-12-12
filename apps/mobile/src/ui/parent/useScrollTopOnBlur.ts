// A parent screen starts from the top each time it is shown: leaving it (another tab, Attendance, Profile) puts its
// scroller back at the top without animation, so coming back never lands where it was left; tapping the tab of the
// screen already shown scrolls it up (animated), as phone apps do. Only the scroll position moves: the screen's state
// (selected child, inner tab, an open detail or sheet) is kept.
import { useContext, useEffect, useRef, type RefObject } from 'react'
// expo-router ships React Navigation inside it (the app has no @react-navigation/native of its own).
import { NavigationContext } from 'expo-router/react-navigation'

/** What a ScrollView, FlatList or SectionList instance offers for scrolling (only the parts used here). */
export interface ScrollTarget {
  scrollTo?(options: { x?: number; y?: number; animated?: boolean }): void
  scrollToOffset?(params: { offset: number; animated?: boolean }): void
  getScrollResponder?(): unknown
}

/** Scrolls a ScrollView, FlatList or SectionList to its top. Nothing happens without a mounted scroller. */
export function scrollToTop(target: ScrollTarget | null | undefined, animated: boolean): void {
  if (!target) return
  if (typeof target.scrollToOffset === 'function') {
    target.scrollToOffset({ offset: 0, animated })
    return
  }
  if (typeof target.scrollTo === 'function') {
    target.scrollTo({ x: 0, y: 0, animated })
    return
  }
  // A SectionList has neither: its scroll responder (the ScrollView under it) does.
  const responder = target.getScrollResponder?.() as ScrollTarget | null | undefined
  if (responder && typeof responder.scrollTo === 'function') responder.scrollTo({ x: 0, y: 0, animated })
}

/**
 * Puts the screen's scroller back at the top when the screen loses focus, and scrolls it up (animated) when its own
 * tab is tapped while it is shown. Returns the ref to give the scroller. Outside a navigator (a component rendered on
 * its own in a test) it does nothing; the listeners go when the component unmounts.
 */
export function useScrollTopOnBlur<T extends object>(): RefObject<T | null> {
  const ref = useRef<T | null>(null)
  const navigation = useContext(NavigationContext)
  useEffect(() => {
    if (!navigation) return
    const target = () => ref.current as ScrollTarget | null
    const offBlur = navigation.addListener('blur', () => scrollToTop(target(), false))
    // The floating tab bar emits tabPress to the tapped tab's route before it navigates; on the shown tab it stays put.
    const offTab = navigation.addListener('tabPress' as 'focus', () => {
      if (navigation.isFocused()) scrollToTop(target(), true)
    })
    return () => {
      offBlur()
      offTab()
    }
  }, [navigation])
  return ref
}
