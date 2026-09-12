import { useEffect } from 'react'
import { ROLE_ACCENTS, type AccentRole } from '@/lib/design'

/**
 * Applies a role accent (primary buttons, active nav, tab underline, focus rings) by setting
 * <html data-role="…">. Set on the root so portalled panels, dialogs and menus match.
 * It also sets the PWA theme colour, so an installed app's status bar matches the role (Prompt 34).
 */
export function useRoleAccent(role: AccentRole) {
  useEffect(() => {
    const root = document.documentElement
    const previous = root.dataset.role
    root.dataset.role = role
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    const previousColour = meta?.content
    if (meta) meta.content = ROLE_ACCENTS[role].hex
    return () => {
      if (previous) root.dataset.role = previous
      else delete root.dataset.role
      if (meta && previousColour) meta.content = previousColour
    }
  }, [role])
}
