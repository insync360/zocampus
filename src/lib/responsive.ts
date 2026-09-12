// Breakpoints for Prompt 34. Desktop (≥1024px) is the original layout and must not change.
// Most responsive work is plain Tailwind variants (`lg:` for desktop, `md:` for tablet and up);
// these hooks are for the few places that need a different component, not a different class:
// SidePanel becoming a bottom sheet, Dialog going full-screen, MasterDetail becoming list → detail,
// DataTable becoming a card list, and the attendance register becoming a tap-to-cycle list.
import { useSyncExternalStore } from 'react'

/** Phone: below Tailwind's `md`. */
export const PHONE_QUERY = '(max-width: 767px)'
/** Tablet: Tailwind's `md` up to just below `lg`. */
export const TABLET_QUERY = '(min-width: 768px) and (max-width: 1023px)'

const NOOP = () => () => {}
const FALSE = () => false

/** One subscribe/snapshot pair per query, so their identity is stable and React doesn't resubscribe on every render. */
const stores = new Map<string, { subscribe: (onChange: () => void) => () => void; snapshot: () => boolean }>()

function storeFor(query: string) {
  let store = stores.get(query)
  if (!store) {
    store = {
      subscribe: (onChange) => {
        if (typeof window === 'undefined' || !window.matchMedia) return NOOP()
        const mql = window.matchMedia(query)
        mql.addEventListener('change', onChange)
        return () => mql.removeEventListener('change', onChange)
      },
      snapshot: () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : false),
    }
    stores.set(query, store)
  }
  return store
}

/** Live match for a media query. Re-renders when the viewport crosses the breakpoint. */
export function useMediaQuery(query: string): boolean {
  const store = storeFor(query)
  return useSyncExternalStore(store.subscribe, store.snapshot, FALSE)
}

/** True below 768px: one column, bottom tabs, sheets and card lists. */
export const useIsPhone = () => useMediaQuery(PHONE_QUERY)

/** True from 768px to 1023px: the 64px sidebar rail. */
export const useIsTablet = () => useMediaQuery(TABLET_QUERY)
