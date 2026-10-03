import { useEffect, useRef, useState } from 'react'
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { ChartColumn, LifeBuoy, LogOut, ReceiptIndianRupee, School, ScrollText, type LucideIcon } from 'lucide-react'
import type { PlatformMeResponse } from '@shared/auth'
import { cn } from '@/lib/utils'
import { ApiError } from '@/lib/api'
import { authApi } from '@/lib/authApi'
import { ErrorBoundary, PageSkeleton, useRoleAccent } from '@/components/app'
import { Button } from '@/components/ui/button'

/**
 * /platform/* (Prompt 7): the School OS team's console. The AppShell pattern (60px top bar, 240px sidebar, 28px
 * content padding, max 1440px) with its own menu and the brand accent (indigo, the principal accent). English only,
 * like the school console. Reachable only with a platform session: anyone else (a school user, nobody) gets a 404.
 */
export interface PlatformNavItem {
  label: string
  to: string
  icon: LucideIcon
}

export const PLATFORM_NAV: PlatformNavItem[] = [
  { label: 'Schools', to: '/platform/schools', icon: School },
  { label: 'Usage & cost', to: '/platform/usage', icon: ChartColumn },
  { label: 'Billing', to: '/platform/billing', icon: ReceiptIndianRupee },
  { label: 'Support', to: '/platform/support', icon: LifeBuoy },
  { label: 'Audit', to: '/platform/audit', icon: ScrollText },
]

/** What the console's pages get from the shell (useOutletContext). */
export interface PlatformOutletContext {
  user: PlatformMeResponse['user']
}

export default function PlatformShell() {
  useRoleAccent('principal')
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const mainRef = useRef<HTMLElement>(null)
  // undefined: still asking; null: no platform session (401); 'error': the API couldn't be reached.
  const [me, setMe] = useState<PlatformMeResponse | null | 'error'>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    authApi
      .platformMe()
      .then((r) => live && setMe(r))
      .catch((e: unknown) => live && setMe(e instanceof ApiError && e.status === 401 ? null : 'error'))
    return () => {
      live = false
    }
  }, [attempt])
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 })
  }, [pathname])

  if (me === undefined) {
    return (
      <div className="min-h-screen bg-paper2 p-7">
        <PageSkeleton />
      </div>
    )
  }
  if (me === null) return <PlatformNotFound />
  if (me === 'error') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-paper2 p-6 text-center">
        <h1 className="text-lg font-bold text-ink">Can&apos;t reach School OS</h1>
        <p className="max-w-sm text-sm text-ink2">Check the connection and try again.</p>
        <Button
          onClick={() => {
            setMe(undefined)
            setAttempt((n) => n + 1)
          }}
        >
          Try again
        </Button>
      </div>
    )
  }

  const active = PLATFORM_NAV.filter((i) => pathname === i.to || pathname.startsWith(`${i.to}/`)).at(-1)

  return (
      <div className="flex h-screen flex-col bg-paper2">
        <header className="flex h-[60px] shrink-0 items-center gap-3 border-b border-line bg-paper px-4">
          <Link to="/platform/schools" className="flex items-center gap-2.5 rounded-control">
            <img src="/logo.svg" alt="" className="size-8 object-contain" />
            <span className="text-sm font-bold whitespace-nowrap text-ink">School OS</span>
            <span className="rounded-full bg-role-tint px-2 py-0.5 text-[11px] font-bold text-role">Platform</span>
          </Link>
          <div className="flex-1" />
          <span className="hidden text-sm font-medium text-ink2 sm:inline">{me.user.name}</span>
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              await authApi.platformSignOut().catch(() => undefined)
              navigate('/platform/sign-in', { replace: true })
            }}
          >
            <LogOut className="size-4" aria-hidden />
            Sign out
          </Button>
        </header>
        {/* Phones: the menu as a row of tabs. */}
        <nav aria-label="Platform" className="flex gap-1 overflow-x-auto border-b border-line bg-paper px-2 py-1.5 md:hidden">
          {PLATFORM_NAV.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              aria-current={active?.to === item.to ? 'page' : undefined}
              className={cn(
                'shrink-0 rounded-control px-3 py-2 text-sm font-semibold',
                active?.to === item.to ? 'bg-role-tint text-role' : 'text-ink2 hover:bg-paper2',
              )}
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="flex min-h-0 flex-1">
          <aside className="hidden h-full w-60 shrink-0 flex-col border-r border-line bg-paper md:flex">
            <nav aria-label="Platform" className="flex-1 space-y-0.5 overflow-y-auto px-2 py-3">
              {PLATFORM_NAV.map((item) => {
                const on = active?.to === item.to
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    aria-current={on ? 'page' : undefined}
                    className={cn(
                      'group relative flex h-10 items-center gap-3 rounded-control px-3 text-sm font-semibold transition-colors',
                      on ? 'bg-role-tint text-role' : 'text-ink2 hover:bg-paper2 hover:text-ink',
                    )}
                  >
                    {on && <span aria-hidden className="absolute inset-y-1.5 left-0 w-[3px] rounded-r-full bg-role" />}
                    <item.icon aria-hidden className={cn('size-[18px] shrink-0', on ? 'text-role' : 'text-ink3')} />
                    <span className="flex-1 truncate">{item.label}</span>
                  </Link>
                )
              })}
            </nav>
          </aside>
          <main id="main" ref={mainRef} className="min-w-0 flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-[1440px] p-4 lg:p-7">
              <ErrorBoundary key={pathname} homeHref="/platform/schools">
                <Outlet context={{ user: me.user } satisfies PlatformOutletContext} />
              </ErrorBoundary>
            </div>
          </main>
        </div>
      </div>
  )
}

/** 404 for anyone without a platform session (school users included): the console isn't advertised. */
export function PlatformNotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-2 bg-paper2 p-6 text-center">
      <p className="text-5xl font-extrabold text-ink3 tabular-nums">404</p>
      <h1 className="text-lg font-bold text-ink">Page not found</h1>
      <p className="max-w-sm text-sm text-ink2">There is nothing at this address.</p>
      <Link to="/" className="mt-2 text-sm font-semibold text-brand hover:underline">
        Go to School OS
      </Link>
    </div>
  )
}
