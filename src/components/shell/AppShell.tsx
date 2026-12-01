import { useEffect, useRef, useState } from 'react'
import { Navigate, Outlet, useLocation, useSearchParams } from 'react-router-dom'
import { actionOf, can } from '@shared/permissions'
import type { ModuleKey } from '@/lib/design'
import { isDevMode } from '@/lib/dev'
import { usePrincipal } from '@/lib/permissions'
import { accentOf, ROLE_PROFILES, useSession, type AppRole } from '@/store'
import { LoadGate } from '@/data/LoadGate'
import { useChildrenLoader } from '@/data/people/loaders'
import { useCalendarLoader, useInboxLoader } from '@/data/comms/loaders'
import { usePeopleCache } from '@/store/peopleCache'
import { useT } from '@/i18n'
import { ErrorBoundary, PageSkeleton, useRoleAccent } from '@/components/app'
import { findActiveItem, NAV, officePage, PORTAL_ROLES, type Portal } from './nav'
import { useVisibleNav } from './useVisibleNav'
import { BottomTabs } from './BottomTabs'
import { Sidebar } from './Sidebar'
import { TopBar } from './TopBar'
import { SuspendedBanner } from './SuspendedBanner'
import { TestModeBanner } from './TestModeBanner'
import { YearBanner } from './YearBanner'
import { NoticeBanner } from './NoticeBanner'
import { PushPrompt } from './PushPrompt'
import { InstallPrompt } from './InstallPrompt'
import { ConsentGate } from '@/components/parent/ConsentGate'

/** Pages already opened this session: the loading skeleton only shows the first time. */
const loadedPaths = new Set<string>()
const LOADING_MS = 400

/** Shows the page skeleton for 400ms the first time a page opens in the session, so demos feel like data is loading. */
function useFirstLoad(pathname: string) {
  const [loading, setLoading] = useState(() => !loadedPaths.has(pathname))
  const [shownFor, setShownFor] = useState(pathname)
  // A new page: decide during render, so the page never flashes before its skeleton.
  if (shownFor !== pathname) {
    setShownFor(pathname)
    setLoading(!loadedPaths.has(pathname))
  }
  useEffect(() => {
    if (!loading) return
    const t = window.setTimeout(() => {
      loadedPaths.add(pathname)
      setLoading(false)
    }, LOADING_MS)
    return () => window.clearTimeout(t)
  }, [loading, pathname])
  return loading
}

/**
 * Prompt 15: a notification's link names the child it is about (/parent/attendance?child=<id>, the API's id). Once the
 * parent's children are loaded, that child is selected, if it is one of theirs; any other id is ignored.
 */
function useChildFromLink(role: AppRole, childrenLoaded: boolean) {
  const [params] = useSearchParams()
  const linked = params.get('child')
  useEffect(() => {
    if (role !== 'parent' || !childrenLoaded || !linked) return
    const { appId, childIds } = usePeopleCache.getState()
    const id = appId[linked] ?? linked
    const session = useSession.getState()
    // Links come from the server's notifications, so only a real session follows them.
    if (session.source === 'server' && childIds.includes(id) && session.selectedChildId !== id) session.selectChild(id)
  }, [role, childrenLoaded, linked])
}

/**
 * The page. A parent's pages all show the selected child, so in an API session they wait for the parent's children
 * (Prompt 9): the skeleton while they load, the error page with "Try again" if they fail.
 */
function PortalContent({ role }: { role: AppRole }) {
  const children = useChildrenLoader()
  // Prompt 22, without holding up the page: the school calendar (every screen's holidays and events) and a parent's
  // inbox (the unread counts on the sidebar and the bottom tabs).
  useCalendarLoader()
  useInboxLoader()
  useChildFromLink(role, children.status === 'success')
  return role === 'parent' ? (
    <LoadGate loader={children}>
      <Outlet />
    </LoadGate>
  ) : (
    <Outlet />
  )
}

/**
 * The one shell for /parent/*, /staff/* and /admin/*: top bar (60px), sidebar (240px, collapsible to
 * a 64px rail) and a content area (28px padding, max 1440px, centred). Configured by the current role.
 *
 * Prompt 34: below 1024px the sidebar becomes the 64px rail, and below 768px it is replaced by a bottom
 * tab bar (a flex sibling, so a page's sticky footer sits above it) with 16px content padding.
 */
export default function AppShell({ portal }: { portal: Portal }) {
  const role = useSession((s) => s.currentRole)
  const source = useSession((s) => s.source)
  const support = useSession((s) => s.support !== null)
  const menu = useVisibleNav(role)
  const principal = usePrincipal()
  const activeModules = useSession((s) => s.activeModules)
  const { pathname } = useLocation()
  const mainRef = useRef<HTMLElement>(null)
  const loading = useFirstLoad(pathname)
  const t = useT('shell')
  useRoleAccent(accentOf(role ?? 'principal'))

  // The content column scrolls, not the window, so reset it on navigation.
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 })
  }, [pathname])

  // Signed out: real sign-in, or the role switcher in development. Outside development only a real (server) session
  // opens a portal; a demo session left in this browser's storage doesn't.
  if (!role || (!isDevMode() && source !== 'server')) return <Navigate to={isDevMode() ? '/switch' : '/sign-in'} replace />
  const item = findActiveItem(menu, pathname)
  // Another portal's pages, except the office pages the school gave this role (Settings → Modules).
  if (!PORTAL_ROLES[portal].includes(role) && !item?.to.startsWith(`/${portal}/`)) {
    return <Navigate to={ROLE_PROFILES[role].home} replace />
  }
  // Pages of a module switched off in Settings → Modules, or whose menu this role doesn't get, redirect to the first visible menu item, like placeholder paths do.
  const owner = findActiveItem(NAV[role], pathname)
  const modules = new Set(menu.flatMap((g) => g.items.map((i) => i.module)))
  const office = officePage(pathname)
  // An office page with no menu still opens from another page's link for a role that may read its module.
  const mayView = (m: ModuleKey) => activeModules[m] !== false && principal !== null && can(principal, actionOf(m, 'view'))
  if ((owner?.module && !modules.has(owner.module)) || (office?.module && !modules.has(office.module) && !mayView(office.module))) {
    const first = menu.flatMap((g) => g.items)[0]
    return <Navigate to={first?.to ?? ROLE_PROFILES[role].home} replace />
  }

  return (
    <div className="flex h-[calc(100vh-var(--support-banner-h,0px))] flex-col bg-paper2">
      <a
        href="#main"
        className="sr-only z-50 rounded-control bg-paper px-3 py-2 text-sm font-semibold focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {t('skipToContent')}
      </a>
      <TopBar role={role} />
      {/* The banners stack in the page's flow, most important first: the year in view (Prompt 34) right under the
          top bar, then the school's state and notices, then the push and install asks (Prompt 38). The update card
          (UpdatePrompt) floats at the bottom, so it never covers them. */}
      <YearBanner />
      <SuspendedBanner />
      <TestModeBanner />
      {/* Prompt 33: incidents and planned maintenance for this school, from the platform owner. */}
      <NoticeBanner />
      {/* A support view (Prompt 33) is nobody at the school: no push, no install prompt. */}
      {!support && <PushPrompt />}
      {/* Prompt 38: parents and staff (not the console roles), after sign-in; the rules are in src/lib/install.ts. */}
      {!support && source === 'server' && <InstallPrompt role={role} />}
      {/* Prompt 35: a parent answers the consent questions before anything else (it renders nothing for anyone else). */}
      <ConsentGate />
      <div className="flex min-h-0 flex-1">
        <Sidebar role={role} />
        <main id="main" ref={mainRef} className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[1440px] p-4 lg:p-7">
            {/* Keyed by the path: another page starts with a clean error state. */}
            <ErrorBoundary key={pathname} homeHref={ROLE_PROFILES[role].home}>
              {loading ? <PageSkeleton /> : <PortalContent role={role} />}
            </ErrorBoundary>
          </div>
        </main>
      </div>
      <BottomTabs role={role} />
    </div>
  )
}
