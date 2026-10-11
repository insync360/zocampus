import { useCallback, useEffect, useMemo, useRef, useState, Fragment } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Eye, History, Info, LifeBuoy, ShieldAlert } from 'lucide-react'
import {
  isSupportAccessMinutes,
  SUPPORT_ACCESS_MAX_MINUTES,
  SUPPORT_GRANT_STATUS_LABEL,
  type SupportAccessMinutes,
  type SupportGrantDto,
  type SupportGrantStatus,
} from '@shared/support'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { useCan } from '@/lib/permissions'
import { supportApi } from '@/lib/supportApi'
import { countdown, useServerNow } from '@/lib/supportView'
import { useSession } from '@/store'
import { ConfirmDialog, DataTable, Dialog, EmptyState, Skeleton, toast, type Column } from '@/components/app'
import { Callout, formatWhen, GrantKind, GrantStatusPill, MinutesChoice } from '@/components/support/supportUi'
import { Button } from '@/components/ui/button'
import { Panel, SectionHeading, type SectionProps } from './shared'

const POLL_MS = 10_000
const message = (e: unknown) => (e instanceof ApiError ? e.message : 'Try again.')

/** The statuses as the school reads them (the shared labels are worded from the platform's seat). */
const STATUS_LABEL: Record<SupportGrantStatus, string> = {
  ...SUPPORT_GRANT_STATUS_LABEL,
  pending: 'Waiting for you',
  active: 'Active now',
  declined: 'Declined by the school',
  lapsed: 'Not answered in time',
  withdrawn: 'Withdrawn by support',
  revoked: 'Ended by the school',
}

const WITHOUT_APPROVAL = 'Opened without your approval'

function Explainer() {
  return (
    <Callout icon={<Info className="size-4" aria-hidden />}>
      <p className="font-semibold text-ink">What support access is</p>
      <ul className="mt-1 list-disc space-y-1 pl-4">
        <li>A member of the School OS support team can look at your school’s data to help with a problem, only if you allow it.</li>
        <li>It is read-only: they cannot change, send, collect or export anything, and never see passwords, payment keys, documents, health notes or private messages.</li>
        <li>It lasts for the time you choose, at most {SUPPORT_ACCESS_MAX_MINUTES} minutes, and then ends by itself.</li>
        <li>Every page they open is recorded in your audit log, with their name.</li>
        <li>You can end it at any moment.</li>
      </ul>
    </Callout>
  )
}

function Who({ grant }: { grant: SupportGrantDto }) {
  return (
    <div className="min-w-0">
      <p className="font-bold text-ink">{grant.requestedBy.name} · School OS support</p>
      <p className="mt-0.5 text-sm break-words text-ink2">
        <span className="font-semibold">Reason:</span> {grant.reason}
      </p>
    </div>
  )
}

/** Settings → Support access (Prompt 33, BILL-5): the school's admin grants, declines and ends support access. */
export function SupportAccessSection(_props: SectionProps) {
  const server = useSession((s) => s.source === 'server')
  const supportView = useSession((s) => s.support !== null)
  const allowed = useCan('support.access.view')
  const [, setParams] = useSearchParams()
  const [grants, setGrants] = useState<SupportGrantDto[] | null>(null)
  const [skew, setSkew] = useState(0)
  const [error, setError] = useState<string>()
  const [granting, setGranting] = useState<SupportGrantDto | null>(null)
  const [minutes, setMinutes] = useState<SupportAccessMinutes>(30)
  const [declining, setDeclining] = useState<SupportGrantDto | null>(null)
  const [revoking, setRevoking] = useState<SupportGrantDto | null>(null)
  const [busy, setBusy] = useState(false)
  const [key, setKey] = useState(newIdempotencyKey)
  const live = useRef(true)
  const now = useServerNow(1_000, skew)
  const enabled = server && allowed && !supportView

  const load = useCallback(async () => {
    try {
      const list = await supportApi.access()
      if (!live.current) return
      setGrants(list.grants)
      setSkew(Date.parse(list.now) - Date.now())
      setError(undefined)
    } catch (e) {
      if (live.current) setError(e instanceof ApiError ? e.message : 'Could not load support access.')
    }
  }, [])

  useEffect(() => {
    live.current = true
    if (!enabled) return
    void load()
    const onFocus = () => void load()
    window.addEventListener('focus', onFocus)
    return () => {
      live.current = false
      window.removeEventListener('focus', onFocus)
    }
  }, [enabled, load])

  // Statuses follow the clock between loads, so an access shows as over the second its time is up.
  const rows = useMemo(
    () =>
      (grants ?? []).map((g) =>
        g.status === 'active' && g.expiresAt && now >= Date.parse(g.expiresAt)
          ? { ...g, status: 'expired' as const }
          : g.status === 'pending' && now >= Date.parse(g.requestExpiresAt)
            ? { ...g, status: 'lapsed' as const }
            : g,
      ),
    [grants, now],
  )
  const pending = rows.filter((g) => g.status === 'pending')
  const active = rows.filter((g) => g.status === 'active')
  const open = pending.length + active.length > 0
  useEffect(() => {
    if (!enabled || !open) return
    const timer = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(timer)
  }, [enabled, open, load])

  const heading = (
    <SectionHeading
      title="Support access"
      description="Who from School OS support may look at your school’s data, when, and what they looked at."
    />
  )

  if (!server) {
    return (
      <>
        {heading}
        <EmptyState
          icon={LifeBuoy}
          title="Support access works in a signed-in school"
          description="This is the demo. In your own school, requests from School OS support appear here for the admin to grant or decline."
        />
      </>
    )
  }
  if (supportView) {
    return (
      <>
        {heading}
        <EmptyState icon={Eye} title="Not available in a support view" description="Only the school’s own admin sees and decides support access. Leave the support view to return to the platform console." />
      </>
    )
  }
  if (!allowed) {
    return (
      <>
        {heading}
        <p className="rounded-card border border-line bg-paper p-4 text-sm text-ink2">Only the school admin can manage support access.</p>
      </>
    )
  }

  async function act(run: () => Promise<SupportGrantDto>, done: string, failed: string, description?: (g: SupportGrantDto) => string | undefined) {
    setBusy(true)
    try {
      const grant = await run()
      toast.success(done, { description: description?.(grant) })
    } catch (e) {
      toast.error(failed, { description: message(e) })
    } finally {
      setBusy(false)
      setKey(newIdempotencyKey())
      await load()
    }
  }

  const history: Column<SupportGrantDto>[] = [
    { id: 'when', header: 'Asked', hideable: false, cell: (g) => <span className="whitespace-nowrap">{formatWhen(g.requestedAt)}</span> },
    {
      id: 'who',
      header: 'Who',
      cell: (g) => (
        <div>
          <p>{g.requestedBy.name}</p>
          <GrantKind kind={g.kind} withoutConsent={WITHOUT_APPROVAL} />
        </div>
      ),
    },
    { id: 'reason', header: 'Reason', cell: (g) => <span className="line-clamp-2 max-w-xs text-ink2" title={g.reason}>{g.reason}</span> },
    {
      id: 'status',
      header: 'Status',
      cell: (g) => (
        <div className="flex flex-col items-start gap-1">
          <GrantStatusPill status={g.status} labels={STATUS_LABEL} />
          {g.expiresAt && g.decidedAt && (
            <span className="text-xs whitespace-nowrap text-ink3">
              {formatWhen(g.decidedAt)} to {formatWhen(g.revokedAt ?? g.endedAt ?? g.expiresAt)}
            </span>
          )}
        </div>
      ),
    },
    {
      id: 'decided',
      header: 'Decided by',
      cell: (g) => (g.decidedBy ? g.decidedBy : g.kind === 'break_glass' ? <span className="text-ink3">Nobody at the school</span> : <span className="text-ink3">—</span>),
    },
    {
      id: 'viewed',
      header: 'Audit log',
      cell: (g) =>
        g.decidedAt && g.expiresAt ? (
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0"
            onClick={() =>
              setParams((prev) => {
                const next = new URLSearchParams(prev)
                next.set('section', 'audit')
                next.set('area', 'Support access')
                return next
              })
            }
          >
            <History />
            See what was viewed
          </Button>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
  ]

  return (
    <>
      {heading}
      <div className="flex flex-col gap-5">
        <Explainer />
        {error && <p className="rounded-card bg-paper p-4 text-sm text-bad ring-1 ring-line">{error}</p>}
        {grants === null && !error ? (
          <Skeleton className="h-64 w-full rounded-card" />
        ) : (
          <>
            <Panel title="Waiting for you" description={pending.length ? 'Grant only if you asked for help or expect this. If unsure, decline and call support.' : undefined}>
              {pending.length === 0 ? (
                <p className="text-sm text-ink3">No requests are waiting. When School OS support asks to view your school, the request appears here and in your notifications.</p>
              ) : (
                <ul className="flex flex-col divide-y divide-line">
                  {pending.map((g) => (
                    <li key={g.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0" data-testid="support-request">
                      <div className="min-w-0 flex-1 basis-72">
                        <Who grant={g} />
                        <p className="mt-1 text-xs text-ink3">
                          Asked {formatWhen(g.requestedAt)} for {g.requestedMinutes} minutes · lapses {formatWhen(g.requestExpiresAt)} if not answered
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-wrap gap-2">
                        <Button variant="outline" disabled={busy} onClick={() => setDeclining(g)}>
                          Decline
                        </Button>
                        <Button
                          disabled={busy}
                          onClick={() => {
                            setMinutes(isSupportAccessMinutes(g.requestedMinutes) ? g.requestedMinutes : 30)
                            setGranting(g)
                          }}
                        >
                          Grant access
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            <Panel title="Active now">
              {active.length === 0 ? (
                <p className="text-sm text-ink3">Nobody from School OS support can see your school’s data right now.</p>
              ) : (
                <ul className="flex flex-col divide-y divide-line">
                  {active.map((g) => (
                    <li key={g.id} className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0" data-testid="support-active">
                      <div className="min-w-0 flex-1 basis-72">
                        <Who grant={g} />
                        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink3">
                          {g.kind === 'break_glass' ? (
                            <span className="inline-flex items-center gap-1 font-bold text-bad">
                              <ShieldAlert className="size-3.5" aria-hidden />
                              {WITHOUT_APPROVAL}
                            </span>
                          ) : (
                            <span>Granted by {g.decidedBy ?? 'the school'}</span>
                          )}
                          <span>Read-only · since {g.decidedAt ? formatWhen(g.decidedAt) : ''}</span>
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-2">
                        <p className="text-sm font-bold whitespace-nowrap text-ink tabular-nums">Ends in {g.expiresAt ? countdown(Date.parse(g.expiresAt), now) : ''}</p>
                        <Button variant="destructive" disabled={busy} onClick={() => setRevoking(g)}>
                          End access now
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            <div>
              <h3 className="mb-2 text-sm font-bold text-ink">History</h3>
              <DataTable
                label="Support access history"
                // Below 768 px the table becomes cards: this one keeps every column that matters and the row's actions.
                mobileCard={(row: SupportGrantDto) => (
                  <div className="flex flex-col gap-2 text-sm" data-testid="support-card">
                    {history.find((c) => c.id === 'who')?.cell?.(row)}
                    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
                      {history
                        .filter((c) => ['when', 'reason', 'status', 'decided'].includes(c.id))
                        .map((c) => (
                          <Fragment key={c.id}>
                            <dt className="text-xs font-semibold text-ink3">{c.header}</dt>
                            <dd className="min-w-0 text-ink">{c.cell?.(row)}</dd>
                          </Fragment>
                        ))}
                    </dl>
                    <div>{history.find((c) => c.id === 'viewed')?.cell?.(row)}</div>
                  </div>
                )}
                data={rows.filter((g) => g.status !== 'pending' && g.status !== 'active')}
                columns={history}
                getRowId={(g) => g.id}
                controls={false}
                pageSize={10}
                emptyState={<EmptyState compact icon={History} title="No support access yet" description="Every request and every access will be listed here, with who decided it. Raise a ticket from Help if you need support." />}
              />
            </div>
          </>
        )}
      </div>

      <Dialog
        open={granting !== null}
        onOpenChange={(o) => !o && setGranting(null)}
        title="Grant access"
        description={granting ? `${granting.requestedBy.name} from School OS support will see your school read-only.` : undefined}
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => setGranting(null)}>
              Cancel
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                const g = granting
                if (!g) return
                setGranting(null)
                void act(
                  () => supportApi.grant(g.id, minutes, key),
                  'Access granted',
                  'Access not granted',
                  (done) => (done.expiresAt ? `It ends at ${formatWhen(done.expiresAt)}. You can end it sooner here.` : undefined),
                )
              }}
            >
              Grant access
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-sm break-words text-ink2">
            <span className="font-semibold">Reason:</span> {granting?.reason}
          </p>
          <span className="text-sm font-medium text-ink2">For how long</span>
          <MinutesChoice name="support-grant-minutes" value={minutes} onChange={setMinutes} />
          <p className="text-xs text-ink3">It ends by itself after this time. Everything they open is recorded in your audit log.</p>
        </div>
      </Dialog>
      <ConfirmDialog
        open={declining !== null}
        onOpenChange={(o) => !o && setDeclining(null)}
        title="Decline this request?"
        description={declining ? `${declining.requestedBy.name} will not be able to view your school. They can ask again.` : undefined}
        confirmLabel="Decline"
        onConfirm={() => {
          const g = declining
          if (g) void act(() => supportApi.decline(g.id, key), 'Request declined', 'Request not declined')
        }}
      />
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(o) => !o && setRevoking(null)}
        title="End this access now?"
        description={revoking ? `${revoking.requestedBy.name} is cut off at once and cannot look again without a new request.` : undefined}
        confirmLabel="End access now"
        tone="destructive"
        onConfirm={() => {
          const g = revoking
          if (g) void act(() => supportApi.revoke(g.id, key), 'Access ended', 'Access not ended')
        }}
      />
    </>
  )
}
