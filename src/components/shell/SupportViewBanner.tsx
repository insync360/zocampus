import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Eye, LogOut } from 'lucide-react'
import { countdown, SUPPORT_VIEW_TEXT as TEXT, useServerNow } from '@/lib/supportView'
import { leaveSupportView, refreshServerSession, useSession } from '@/store'
import { Button } from '@/components/ui/button'

/**
 * The banner of a support view (Prompt 33, BILL-5): on EVERY page while a platform team member is looking at the
 * school, read-only. Mounted once at the app's root (App.tsx), above every route, so the portals, the print pages
 * and anything outside the shell all carry it; it prints too.
 *
 * It says who is looking, at which school, why, with whose leave and for how much longer (the server's clock), and
 * offers the one thing a support view may do besides read: leave. It pushes the page down rather than covering it:
 * its height is published as --support-banner-h, which the app shell subtracts from its own full-height layout.
 *
 * Not colour alone: an icon, the words "Support view" and "read-only", and a red bar.
 */
export function SupportViewBanner() {
  const support = useSession((s) => s.support)
  const school = useSession((s) => s.school?.name)
  const ref = useRef<HTMLDivElement>(null)
  const [leaving, setLeaving] = useState(false)
  const now = useServerNow(1_000)
  const ends = support ? Date.parse(support.expiresAt) : 0
  const over = Boolean(support) && now >= ends

  // The shell's layout makes room for the banner (and gives it back when the view ends).
  useLayoutEffect(() => {
    const root = document.documentElement
    const node = ref.current
    if (!support || !node) {
      root.style.removeProperty('--support-banner-h')
      return
    }
    const publish = () => root.style.setProperty('--support-banner-h', `${node.offsetHeight}px`)
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(node)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--support-banner-h')
    }
  }, [support])

  // Time is up: ask the server, whose refusal (support_ended) ends the view here.
  useEffect(() => {
    if (over) void refreshServerSession()
  }, [over])

  if (!support) return null

  return (
    <div
      ref={ref}
      role="status"
      aria-live="polite"
      data-testid="support-view-banner"
      className="sticky top-0 z-50 border-b-2 border-bad bg-paper print:static"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-l-8 border-bad px-4 py-2 lg:px-7">
        <Eye className="size-5 shrink-0 text-bad" aria-hidden />
        <div className="min-w-0 flex-1 basis-64">
          <p className="text-sm font-bold text-ink">
            <span className="mr-2 rounded-full bg-bad px-2 py-0.5 text-[11px] font-extrabold tracking-wide text-white uppercase">
              {TEXT.label}
            </span>
            {support.name} ({TEXT.team}) {TEXT.viewing} {school ?? ''} <span className="underline">{TEXT.readOnly}</span>
          </p>
          <p className="text-xs break-words text-ink2">
            {TEXT.reason}: {support.reason}
            {' · '}
            {support.grantedBy ? `${TEXT.grantedBy} ${support.grantedBy}` : TEXT.breakGlass}
            {' · '}
            {TEXT.recorded}
          </p>
        </div>
        <p className="shrink-0 text-sm font-bold whitespace-nowrap text-ink tabular-nums" data-testid="support-view-countdown">
          {over ? TEXT.ending : `${TEXT.endsIn} ${countdown(ends, now)}`}
        </p>
        <Button
          variant="outline"
          size="sm"
          className="shrink-0 print:hidden"
          disabled={leaving}
          onClick={() => {
            setLeaving(true)
            void leaveSupportView()
          }}
        >
          <LogOut />
          {leaving ? TEXT.leaving : TEXT.leave}
        </Button>
      </div>
    </div>
  )
}
