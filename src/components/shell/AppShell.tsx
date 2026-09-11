import { useEffect, useRef } from 'react'
import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { accentOf, ROLE_PROFILES, useSession } from '@/store'
import { useRoleAccent } from '@/components/app'
import { PORTAL_ROLES, type Portal } from './nav'
import { Sidebar } from './Sidebar'
import { TopBar } from './TopBar'

/**
 * The one shell for /parent/*, /staff/* and /admin/*: top bar (60px), sidebar (240px, collapsible to
 * a 64px rail) and a content area (28px padding, max 1440px, centred). Configured by the current role.
 */
export default function AppShell({ portal }: { portal: Portal }) {
  const role = useSession((s) => s.currentRole)
  const { pathname } = useLocation()
  const mainRef = useRef<HTMLElement>(null)
  useRoleAccent(accentOf(role ?? 'principal'))

  // The content column scrolls, not the window, so reset it on navigation.
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 })
  }, [pathname])

  if (!role) return <Navigate to="/switch" replace />
  if (!PORTAL_ROLES[portal].includes(role)) return <Navigate to={ROLE_PROFILES[role].home} replace />

  return (
    <div className="flex h-screen flex-col bg-paper2">
      <a
        href="#main"
        className="sr-only z-50 rounded-control bg-paper px-3 py-2 text-sm font-semibold focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <TopBar role={role} />
      <div className="flex min-h-0 flex-1">
        <Sidebar role={role} />
        <main id="main" ref={mainRef} className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[1440px] p-7">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  )
}
