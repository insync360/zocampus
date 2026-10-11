import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Eye, Hourglass, ShieldOff } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { supportApi } from '@/lib/supportApi'
import { refreshServerSession, useSession } from '@/store'
import { useRoleAccent } from '@/components/app'
import { Button } from '@/components/ui/button'

// The two pages of a support view that sit outside the school's screens (Prompt 33, BILL-5). Platform team pages:
// English, like the console.

function Page({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  useRoleAccent('principal')
  return (
    <div className="flex min-h-[70vh] items-center justify-center bg-paper2 p-4">
      <div className="w-full max-w-md rounded-panel border border-line bg-paper p-6 text-center">
        <div className="mx-auto mb-3 flex size-11 items-center justify-center rounded-full bg-paper2 text-ink2">{icon}</div>
        <h1 className="text-lg font-bold text-ink">{title}</h1>
        <div className="mt-2 flex flex-col items-center gap-4 text-sm text-ink2">{children}</div>
      </div>
    </div>
  )
}

const CODE = /^[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/i

/**
 * /support/enter#code=… : where the console's one-time link lands, at the school's address. The code is taken out of
 * the address bar at once (it is a secret, good for a minute and for one use), swapped for the support view's cookie,
 * and the school's screens open read-only with the banner.
 */
export default function SupportEnter() {
  const navigate = useNavigate()
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const started = useRef(false)

  useEffect(() => {
    // Once per page load (StrictMode runs effects twice; a code works once).
    if (started.current) return
    started.current = true
    const code = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('code') ?? ''
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
    if (!CODE.test(code)) {
      setFailed(true)
      return
    }
    void (async () => {
      try {
        await supportApi.enter(code)
        // The server refuses to start a view on top of a school sign-in; anything still remembered locally from an
        // earlier session is dropped before the view's own details are loaded.
        useSession.getState().signOut()
        const me = await refreshServerSession()
        if (!me?.support) throw new Error('not a support view')
        navigate('/admin', { replace: true })
      } catch (error) {
        // Someone's school session is in this browser: the server won't start a view on top of it.
        const details = error instanceof ApiError ? (error.details as { reason?: string } | undefined) : undefined
        if (details?.reason === 'school_session_present') setBusy(true)
        setFailed(true)
      }
    })()
  }, [navigate])

  if (!failed) {
    return (
      <Page icon={<Hourglass className="size-5" aria-hidden />} title="Opening the support view…">
        <p>Checking your access with the school’s records.</p>
      </Page>
    )
  }
  if (busy) {
    return (
      <Page icon={<ShieldOff className="size-5" aria-hidden />} title="Someone is signed in to this school here">
        <p>
          A support view never opens on top of a school sign-in. Sign out of the school in this browser, or use another
          browser or a private window, then choose “Open support view” again in the platform console (this link was not
          used up, but it lasts only a minute).
        </p>
      </Page>
    )
  }
  return (
    <Page icon={<ShieldOff className="size-5" aria-hidden />} title="This support link has expired or was already used">
      <p>
        A link works once, within a minute of being made, and only while the school’s access is active. Go back to the
        platform console and choose “Open support view” again.
      </p>
      <Button asChild>
        <Link to="/platform/support">Back to Support</Link>
      </Button>
    </Page>
  )
}

/** /support/ended: the view is over (revoked by the school, out of time, or left). Nothing of the school remains. */
export function SupportEnded() {
  return (
    <Page icon={<Eye className="size-5" aria-hidden />} title="Support access has ended">
      <p>
        The school ended it, its time ran out, or you left the view. Nothing more can be read with it. What was viewed
        stays in the school’s audit log.
      </p>
      <p>To look again, ask the school for access from the platform console. You can close this tab.</p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button variant="outline" onClick={() => window.close()}>
          Close this tab
        </Button>
        <Button asChild>
          <Link to="/platform/support">Back to Support</Link>
        </Button>
      </div>
    </Page>
  )
}
