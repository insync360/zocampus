import { useEffect } from 'react'
import type { AccentRole } from '@/lib/design'

/**
 * Applies a role accent (primary buttons, active nav, tab underline, focus rings) by setting
 * <html data-role="…">. Set on the root so portalled panels, dialogs and menus match.
 */
export function useRoleAccent(role: AccentRole) {
  useEffect(() => {
    const root = document.documentElement
    const previous = root.dataset.role
    root.dataset.role = role
    return () => {
      if (previous) root.dataset.role = previous
      else delete root.dataset.role
    }
  }, [role])
}
