/**
 * Demo/development affordances (Prompt 33).
 *
 * The role switcher and the "Switch role" menu item are development tools: in a production build they only appear
 * once the page has been opened with `?dev=1`, which is remembered for the rest of the browser tab. `npm run dev`
 * always counts as development, so nothing changes while building.
 */
const KEY = 'schoolos.dev'

function remembered(): boolean {
  try {
    return sessionStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

/** True in `npm run dev`, or in a built app opened with `?dev=1` (remembered for the tab). */
export function isDevMode(): boolean {
  if (import.meta.env.DEV) return true
  try {
    if (new URLSearchParams(window.location.search).get('dev') === '1') {
      sessionStorage.setItem(KEY, '1')
      return true
    }
  } catch {
    // A blocked sessionStorage only costs the user the flag, never the page.
  }
  return remembered()
}
