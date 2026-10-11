import { useCallback, useEffect, useMemo, useRef, useState, Fragment } from 'react'
import { useOutletContext } from 'react-router-dom'
import { Eye, Info, KeyRound, ShieldAlert } from 'lucide-react'
import type { PlatformSchoolRow } from '@shared/platform'
import {
  BREAK_GLASS_REASON_MIN,
  SUPPORT_ACCESS_MAX_MINUTES,
  SUPPORT_GRANT_STATUS_LABEL,
  SUPPORT_GRANT_STATUSES,
  SUPPORT_REASON_MAX,
  SUPPORT_REASON_MIN,
  type SupportAccessMinutes,
  type SupportGrantDto,
} from '@shared/support'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { platformApi } from '@/lib/platformApi'
import { supportApi } from '@/lib/supportApi'
import { countdown, useServerNow } from '@/lib/supportView'
import { openFetchedLink } from '@/data/openLink'
import {
  ConfirmDialog,
  DataTable,
  Dialog,
  EmptyState,
  FilterBar,
  SidePanel,
  Skeleton,
  toast,
  type Column,
  type FilterValues,
} from '@/components/app'
import { Callout, formatWhen, GrantKind, GrantStatusPill, MinutesChoice } from '@/components/support/supportUi'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import type { PlatformOutletContext } from '../PlatformShell'

const POLL_MS = 15_000
const message = (e: unknown) => (e instanceof ApiError ? e.message : 'Try again.')

/** Schools a support view can be asked for: anything people can sign in to. */
const OPEN_STATES = new Set(['setup', 'uat', 'handover', 'live', 'suspended'])

function SchoolSelect({ id, schools, value, onChange }: { id: string; schools: PlatformSchoolRow[]; value: string; onChange: (id: string) => void }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue placeholder="Choose a school" />
      </SelectTrigger>
      <SelectContent>
        {schools.map((s) => (
          <SelectItem key={s.id} value={s.id}>
            {s.name} ({s.subdomain})
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function ReasonField({ id, value, onChange, min, hint }: { id: string; value: string; onChange: (v: string) => void; min: number; hint: string }) {
  const length = value.trim().length
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="text-ink2">
        Reason
      </Label>
      <Textarea id={id} rows={4} maxLength={SUPPORT_REASON_MAX} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={`${id}-hint`} />
      <p id={`${id}-hint`} className="flex justify-between gap-3 text-xs text-ink3">
        <span>{hint}</span>
        <span className={length < min ? 'font-semibold text-ink2' : undefined}>
          {length < min ? `${min - length} more characters needed` : `${length} of ${SUPPORT_REASON_MAX}`}
        </span>
      </p>
    </div>
  )
}

/** The form for asking a school for access. The school's admin decides. */
function RequestPanel({ open, onOpenChange, schools, onDone }: { open: boolean; onOpenChange: (open: boolean) => void; schools: PlatformSchoolRow[]; onDone: () => void }) {
  const [schoolId, setSchoolId] = useState('')
  const [reason, setReason] = useState('')
  const [minutes, setMinutes] = useState<SupportAccessMinutes>(30)
  const [busy, setBusy] = useState(false)
  const [key, setKey] = useState(newIdempotencyKey)
  useEffect(() => {
    if (open) {
      setSchoolId('')
      setReason('')
      setMinutes(30)
      setKey(newIdempotencyKey())
    }
  }, [open])
  const ready = Boolean(schoolId) && reason.trim().length >= SUPPORT_REASON_MIN

  async function submit() {
    setBusy(true)
    try {
      const grant = await supportApi.requestAccess({ schoolId, reason: reason.trim(), minutes }, key)
      toast.success('Access requested', { description: `${grant.school?.name ?? 'The school'}’s admin has been asked. You’ll see their answer here.` })
      onOpenChange(false)
      onDone()
    } catch (e) {
      toast.error('Access not requested', { description: message(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Request access"
      description="Ask a school to let you view its data, read-only."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!ready || busy} onClick={() => void submit()}>
            Request access
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Callout icon={<Info className="size-4" aria-hidden />}>
          <ul className="list-disc space-y-1 pl-4">
            <li>The school’s admin must approve, and chooses how long (at most {SUPPORT_ACCESS_MAX_MINUTES} minutes).</li>
            <li>The view is read-only: nothing can be changed, sent, paid or exported.</li>
            <li>Every page you open is recorded in the school’s own audit log, with your name.</li>
            <li>The school can end the access at any moment.</li>
          </ul>
        </Callout>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="support-request-school" className="text-ink2">
            School
          </Label>
          <SchoolSelect id="support-request-school" schools={schools} value={schoolId} onChange={setSchoolId} />
        </div>
        <ReasonField
          id="support-request-reason"
          value={reason}
          onChange={setReason}
          min={SUPPORT_REASON_MIN}
          hint="The school’s admin reads this before deciding. Name the ticket or the problem."
        />
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-ink2">How long you need</span>
          <MinutesChoice name="support-request-minutes" value={minutes} onChange={setMinutes} />
          <p className="text-xs text-ink3">The admin can grant a different length.</p>
        </div>
      </div>
    </SidePanel>
  )
}

/** Break-glass: the owner opens access without the school's consent. */
function BreakGlassDialog({ open, onOpenChange, schools, onDone }: { open: boolean; onOpenChange: (open: boolean) => void; schools: PlatformSchoolRow[]; onDone: () => void }) {
  const [schoolId, setSchoolId] = useState('')
  const [reason, setReason] = useState('')
  const [minutes, setMinutes] = useState<SupportAccessMinutes>(15)
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [key, setKey] = useState(newIdempotencyKey)
  useEffect(() => {
    if (open) {
      setSchoolId('')
      setReason('')
      setMinutes(15)
      setConfirm('')
      setKey(newIdempotencyKey())
    }
  }, [open])
  const school = schools.find((s) => s.id === schoolId)
  const confirmed = Boolean(school) && confirm.trim().toLowerCase() === school!.subdomain
  const ready = confirmed && reason.trim().length >= BREAK_GLASS_REASON_MIN

  async function submit() {
    setBusy(true)
    try {
      const grant = await supportApi.breakGlass({ schoolId, reason: reason.trim(), minutes, confirm: confirm.trim().toLowerCase() }, key)
      toast.success('Access opened without consent', {
        description: `${grant.school?.name ?? 'The school'} has been told. It ends in ${minutes} minutes, or sooner if the school ends it.`,
      })
      onOpenChange(false)
      onDone()
    } catch (e) {
      toast.error('Access not opened', { description: message(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Open access without consent"
      description="Break-glass: for the platform owner only."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={!ready || busy} onClick={() => void submit()}>
            Open access without consent
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Callout tone="bad" icon={<ShieldAlert className="size-4" aria-hidden />}>
          <p className="font-bold">Use this only when the school’s admin can’t sign in or can’t be reached.</p>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            <li>The school’s admins and principal are told at once: in the app, by push and by email.</li>
            <li>Your reason is shown to the school and kept in its audit log, marked “without consent”.</li>
            <li>The view is read-only, lasts at most {SUPPORT_ACCESS_MAX_MINUTES} minutes, and the school can end it.</li>
          </ul>
        </Callout>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="break-glass-school" className="text-ink2">
            School
          </Label>
          <SchoolSelect id="break-glass-school" schools={schools} value={schoolId} onChange={setSchoolId} />
        </div>
        <ReasonField
          id="break-glass-reason"
          value={reason}
          onChange={setReason}
          min={BREAK_GLASS_REASON_MIN}
          hint="Say why consent could not be asked for. The school reads this."
        />
        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-ink2">How long</span>
          <MinutesChoice name="break-glass-minutes" value={minutes} onChange={setMinutes} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="break-glass-confirm" className="text-ink2">
            {school ? `Type the school’s address name (${school.subdomain}) to confirm` : 'Type the school’s address name to confirm'}
          </Label>
          <Input id="break-glass-confirm" autoComplete="off" spellCheck={false} value={confirm} disabled={!school} onChange={(e) => setConfirm(e.target.value)} />
        </div>
      </div>
    </Dialog>
  )
}

/** Support → Access: every request and access, and the ways to ask, open, withdraw and end one. */
export function AccessTab() {
  const { user } = useOutletContext<PlatformOutletContext>()
  const [grants, setGrants] = useState<SupportGrantDto[] | null>(null)
  const [skew, setSkew] = useState(0)
  const [error, setError] = useState<string>()
  const [schools, setSchools] = useState<PlatformSchoolRow[]>([])
  const [values, setValues] = useState<FilterValues>({})
  const [requesting, setRequesting] = useState(false)
  const [breaking, setBreaking] = useState(false)
  const [ending, setEnding] = useState<SupportGrantDto | null>(null)
  const live = useRef(true)
  const now = useServerNow(1_000, skew)

  const load = useCallback(async () => {
    try {
      const list = await supportApi.grants()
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
    void load()
    platformApi
      .schools({ pageSize: 100 })
      .then((list) => live.current && setSchools(list.schools.filter((s) => OPEN_STATES.has(s.lifecycleState))))
      .catch(() => undefined)
    const onFocus = () => void load()
    window.addEventListener('focus', onFocus)
    return () => {
      live.current = false
      window.removeEventListener('focus', onFocus)
    }
  }, [load])

  // A grant's status follows the clock: read it from the facts each second, so "active" turns to "ended" on time.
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
  const open = rows.some((g) => g.status === 'pending' || g.status === 'active')
  useEffect(() => {
    if (!open) return
    const timer = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(timer)
  }, [open, load])

  const shown = rows.filter((g) => (!values.school || g.school?.id === values.school) && (!values.status || g.status === values.status))

  function openView(grant: SupportGrantDto) {
    openFetchedLink(
      async () => (await supportApi.enterLink(grant.id)).url,
      (e) => {
        toast.error('Support view not opened', { description: message(e) })
        void load()
      },
    )
  }

  async function end(grant: SupportGrantDto) {
    const withdrawing = grant.status === 'pending'
    try {
      await supportApi.end(grant.id)
      toast.success(withdrawing ? 'Request withdrawn' : 'Access ended')
    } catch (e) {
      toast.error(withdrawing ? 'Request not withdrawn' : 'Access not ended', { description: message(e) })
    }
    await load()
  }

  const columns: Column<SupportGrantDto>[] = [
    {
      id: 'school',
      header: 'School',
      hideable: false,
      cell: (g) => (
        <div className="min-w-0">
          <p className="truncate font-semibold text-ink">{g.school?.name ?? 'School'}</p>
          <p className="text-xs text-ink3">{g.school?.subdomain}</p>
        </div>
      ),
    },
    {
      id: 'who',
      header: 'Asked by',
      cell: (g) => (
        <div>
          <p>{g.requestedBy.name}</p>
          <GrantKind kind={g.kind} />
        </div>
      ),
    },
    { id: 'reason', header: 'Reason', cell: (g) => <span className="line-clamp-2 max-w-xs text-ink2" title={g.reason}>{g.reason}</span> },
    {
      id: 'status',
      header: 'Status',
      cell: (g) => (
        <div className="flex flex-col items-start gap-1">
          <GrantStatusPill status={g.status} />
          {g.status === 'active' && g.expiresAt && (
            <span className="text-xs font-semibold whitespace-nowrap text-ink tabular-nums">Ends in {countdown(Date.parse(g.expiresAt), now)}</span>
          )}
          {g.status === 'active' && g.decidedBy && <span className="text-xs text-ink3">Granted by {g.decidedBy}</span>}
          {g.status === 'revoked' && g.revokedBy && <span className="text-xs text-ink3">By {g.revokedBy}</span>}
        </div>
      ),
    },
    { id: 'asked', header: 'Asked', cell: (g) => <span className="whitespace-nowrap">{formatWhen(g.requestedAt)}</span> },
    {
      id: 'ends',
      header: 'Ends',
      cell: (g) =>
        g.expiresAt ? (
          <span className="whitespace-nowrap">{formatWhen(g.revokedAt ?? g.endedAt ?? g.expiresAt)}</span>
        ) : g.status === 'pending' ? (
          <span className="text-xs whitespace-nowrap text-ink3">Lapses {formatWhen(g.requestExpiresAt)}</span>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
    {
      id: 'actions',
      header: 'Actions',
      hideable: false,
      cell: (g) => {
        const mine = g.requestedBy.id === user.id
        const canEnd = (mine || user.role === 'owner') && (g.status === 'pending' || g.status === 'active')
        if (!canEnd && !(mine && g.status === 'active')) return <span className="text-ink3">—</span>
        return (
          <div className="flex flex-wrap gap-2">
            {mine && g.status === 'active' && (
              <Button size="sm" onClick={() => openView(g)}>
                <Eye />
                Open support view
              </Button>
            )}
            {canEnd && (
              <Button size="sm" variant="outline" onClick={() => setEnding(g)}>
                {g.status === 'pending' ? 'Withdraw request' : 'End access'}
              </Button>
            )}
          </div>
        )
      },
    },
  ]

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-ink2">
          A support view shows one school read-only, for at most {SUPPORT_ACCESS_MAX_MINUTES} minutes, with the school’s consent. Everything viewed is recorded in the school’s audit log.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {user.role === 'owner' && (
            <Button variant="ghost" className="text-ink2" onClick={() => setBreaking(true)}>
              <KeyRound />
              Open without consent…
            </Button>
          )}
          <Button onClick={() => setRequesting(true)}>Request access</Button>
        </div>
      </div>
      {error && <p className="mb-4 rounded-card bg-paper p-4 text-sm text-bad ring-1 ring-line">{error}</p>}
      {grants === null && !error ? (
        <Skeleton className="h-80 w-full" />
      ) : (
        <DataTable
          label="Support access"
          // Below 768 px the table becomes cards: this one keeps every column that matters and the row's actions.
          mobileCard={(row: SupportGrantDto) => (
            <div className="flex flex-col gap-2 text-sm" data-testid="support-card">
              {columns.find((c) => c.id === 'school')?.cell?.(row)}
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
                {columns
                  .filter((c) => ['who', 'reason', 'status', 'asked', 'ends'].includes(c.id))
                  .map((c) => (
                    <Fragment key={c.id}>
                      <dt className="text-xs font-semibold text-ink3">{c.header}</dt>
                      <dd className="min-w-0 text-ink">{c.cell?.(row)}</dd>
                    </Fragment>
                  ))}
              </dl>
              <div>{columns.find((c) => c.id === 'actions')?.cell?.(row)}</div>
            </div>
          )}
          data={shown}
          columns={columns}
          getRowId={(g) => g.id}
          pageSize={25}
          toolbar={
            <FilterBar
              filters={[
                {
                  type: 'select',
                  id: 'school',
                  label: 'School',
                  allLabel: 'All schools',
                  options: [...new Map(rows.flatMap((g) => (g.school ? [[g.school.id, g.school.name] as const] : []))).entries()].map(([value, label]) => ({ value, label })),
                },
                { type: 'select', id: 'status', label: 'Status', allLabel: 'Any status', options: SUPPORT_GRANT_STATUSES.map((s) => ({ value: s, label: SUPPORT_GRANT_STATUS_LABEL[s] })) },
              ]}
              values={values}
              onChange={setValues}
            />
          }
          emptyState={
            rows.length ? (
              <EmptyState icon={Eye} title="Nothing for these filters" description="Clear the filters to see every request and access." action={{ label: 'Clear filters', onClick: () => setValues({}) }} />
            ) : (
              <EmptyState icon={Eye} title="No support access yet" description="When a school needs help that means looking at its data, request access: its admin approves it for a limited time." action={{ label: 'Request access', onClick: () => setRequesting(true) }} />
            )
          }
        />
      )}
      <RequestPanel open={requesting} onOpenChange={setRequesting} schools={schools} onDone={() => void load()} />
      <BreakGlassDialog open={breaking} onOpenChange={setBreaking} schools={schools} onDone={() => void load()} />
      <ConfirmDialog
        open={ending !== null}
        onOpenChange={(o) => !o && setEnding(null)}
        title={ending?.status === 'pending' ? 'Withdraw this request?' : 'End this access now?'}
        description={
          ending?.status === 'pending'
            ? `${ending.school?.name ?? 'The school'} will no longer be able to grant it.`
            : `The support view of ${ending?.school?.name ?? 'the school'} stops at once. To look again, a new request is needed.`
        }
        confirmLabel={ending?.status === 'pending' ? 'Withdraw request' : 'End access'}
        tone="destructive"
        onConfirm={() => ending && void end(ending)}
      />
    </>
  )
}
