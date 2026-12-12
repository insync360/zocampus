// Which parent routes show the floating tab bar, and how much bottom space each screen keeps clear for it. The parent
// tab layout gives every screen its own value (TabBarSpaceContext, per route through the navigator's screenLayout), so
// a screen's first render already has the right padding: no shared "focused route" state to catch up with.
import { BAR_MARGIN } from './FloatingTabBar'

/** The four tabs in the floating bar (route names in app/(parent)). */
export const PARENT_TAB_ROUTES = ['index', 'learning/index', 'fees/index', 'inbox/index'] as const

/** Routes outside the bar that light one of its tabs, so the bar stays (Attendance lights Home). */
export const PARENT_LIGHTS_TAB: Readonly<Record<string, string>> = { 'attendance/index': 'index' }

/** Whether the floating bar shows on a route: the four tabs, and the routes that light one of them. */
export function barShownOn(route: string): boolean {
  return (PARENT_TAB_ROUTES as readonly string[]).includes(route) || route in PARENT_LIGHTS_TAB
}

/**
 * The bottom space a screen keeps clear for the bar: its height, its margin and the safe-area inset where the bar
 * shows, and 0 where it is hidden (Profile, Privacy), so those screens keep only their own safe-area padding.
 */
export function tabBarSpace(route: string, barHeight: number, bottomInset: number): number {
  return barShownOn(route) ? barHeight + BAR_MARGIN + bottomInset : 0
}
