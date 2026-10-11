import { useCallback, useEffect, useMemo, useRef, useState, Fragment } from 'react'
import { useOutletContext } from 'react-router-dom'
import { Activity, ExternalLink, Info, TriangleAlert, Wrench } from 'lucide-react'
import type { PlatformSchoolRow } from '@shared/platform'
import {
  INCIDENT_IMPACTS,
  NOTICE_BODY_MAX,
  NOTICE_FINISHED,
  NOTICE_STATUS_LABEL,
  NOTICE_TITLE_MAX,
  overallStatus,
  type CreateNoticeRequest,
  type IncidentImpact,
  type NoticeKind,
  type NoticeStatus,
  type PlatformNoticeDto,
} from '@shared/support'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { noticesApi, statusPageUrl } from '@/lib/noticesApi'
import { platformApi } from '@/lib/platformApi'
import { cn } from '@/lib/utils'
import { DataTable, Dialog, EmptyState, SidePanel, Skeleton, toast, type Column } from '@/components/app'
import { Callout } from '@/components/support/supportUi'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { formatIst, IMPACT_LABEL, NoticeStatusPill, noticeWhen, OVERALL } from '@/pages/status/statusUi'
import type { PlatformOutletContext } from '../PlatformShell'

// Support → Status (Prompt 33, BILL-6): incidents and planned maintenance. Both roles read; only the owner posts
// (the API answers 403 to anyone else). A notice for every school shows on the public status page and as a banner in
// every school; one for selected schools shows as a banner in those schools only.

const message = (e: unknown) => (e instanceof ApiError ? e.message : 'Try again.')
const MAX_SCHOOLS = 50

const IMPACT_HELP: Record<IncidentImpact, string> = {
  degraded: 'School OS works, but something is slow or not working.',
  outage: 'People can’t use School OS at all.',
}

/** What an open notice can move to next. */
function nextStatuses(n: Pick<PlatformNoticeDto, 'kind' | 'status'>): NoticeStatus[] {
  if (NOTICE_FINISHED.includes(n.status)) return []
  if (n.kind === 'maintenance') {
    return n.status === 'scheduled' ? ['scheduled', 'in_progress', 'cancelled'] : ['in_progress', 'completed']
  }
  return ['investigating', 'identified', 'monitoring', 'resolved']
}

const DEFAULT_TEXT: Partial<Record<NoticeStatus, string>> = {
  in_progress: 'The maintenance has started.',
  completed: 'The maintenance is complete and everything is working normally.',
  cancelled: 'This maintenance has been cancelled.',
  resolved: 'This has been fixed and everything is working normally.',
}

const VERB: Record<NoticeStatus, string> = {
  investigating: 'Update posted',
  identified: 'Update posted',
  monitoring: 'Update posted',
  resolved: 'Incident resolved',
  scheduled: 'Update posted',
  in_progress: 'Maintenance started',
  completed: 'Maintenance completed',
  cancelled: 'Maintenance cancelled',
}

type Audience = 'all' | 'schools'

function AudienceField({
  id,
  audience,
  onAudience,
  schools,
  chosen,
  onChosen,
}: {
  id: string
  audience: Audience
  onAudience: (a: Audience) => void
  schools: PlatformSchoolRow[]
  chosen: string[]
  onChosen: (ids: string[]) => void
}) {
  const option = (value: Audience, label: string, help: string) => {
    const checked = audience === value
    return (
      <label
        className={cn(
          'flex cursor-pointer items-start gap-3 rounded-control border p-3 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-role',
          checked ? 'border-role bg-role-tint' : 'border-line bg-paper hover:bg-paper2',
        )}
      >
        <input type="radio" name={id} className="sr-only" checked={checked} onChange={() => onAudience(value)} />
        <span className={cn('mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border-2', checked ? 'border-role' : 'border-ink3')} aria-hidden>
          {checked && <span className="size-2 rounded-full bg-role" />}
        </span>
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-ink">{label}</span>
          <span className="block text-xs text-ink2">{help}</span>
        </span>
      </label>
    )
  }
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1.5 text-sm font-medium text-ink2">Who is it for</legend>
      {option('all', 'Every school', 'Shows on the public status page and as a banner in every school.')}
      {option('schools', 'Selected schools', 'A banner in those schools only; never on the public page.')}
      {audience === 'schools' && (
        <div className="max-h-56 overflow-y-auto rounded-control border border-line bg-paper p-2" role="group" aria-label="Schools">
          {schools.length === 0 && <p className="p-2 text-sm text-ink3">No schools to choose from.</p>}
          {schools.map((s) => {
            const on = chosen.includes(s.id)
            const full = !on && chosen.length >= MAX_SCHOOLS
            return (
              <label key={s.id} className="flex cursor-pointer items-center gap-2.5 rounded-control px-2 py-1.5 text-sm hover:bg-paper2">
                <Checkbox
                  checked={on}
                  disabled={full}
                  onCheckedChange={(v) => onChosen(v === true ? [...chosen, s.id] : chosen.filter((x) => x !== s.id))}
                />
                <span className="min-w-0 truncate text-ink">{s.name}</span>
                <span className="text-xs text-ink3">{s.subdomain}</span>
              </label>
            )
          })}
        </div>
      )}
      {audience === 'schools' && (
        <p className="text-xs text-ink3">
          {chosen.length ? `${chosen.length} selected` : 'Choose at least one school.'} (at most {MAX_SCHOOLS})
        </p>
      )}
    </fieldset>
  )
}

function TextField({ id, label, value, onChange, max, hint }: { id: string; label: string; value: string; onChange: (v: string) => void; max: number; hint: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="text-ink2">
        {label}
      </Label>
      <Textarea id={id} rows={4} maxLength={max} value={value} onChange={(e) => onChange(e.target.value)} aria-describedby={`${id}-hint`} />
      <p id={`${id}-hint`} className="flex justify-between gap-3 text-xs text-ink3">
        <span>{hint}</span>
        <span>
          {value.trim().length} of {max}
        </span>
      </p>
    </div>
  )
}

/** YYYY-MM-DD and HH:mm in India, `hours` from now (rounded up to the hour). */
function istParts(hoursAhead: number): { date: string; time: string } {
  const at = new Date(Math.ceil((Date.now() + hoursAhead * 3_600_000) / 3_600_000) * 3_600_000 + 5.5 * 3_600_000)
  const iso = at.toISOString()
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) }
}
const istIso = (date: string, time: string) => `${date}T${time}:00+05:30`

/** Report an incident, or schedule maintenance. */
function CreatePanel({
  kind,
  onOpenChange,
  schools,
  onDone,
}: {
  kind: NoticeKind | null
  onOpenChange: (open: boolean) => void
  schools: PlatformSchoolRow[]
  onDone: () => void
}) {
  const open = kind !== null
  const [shown, setShown] = useState<NoticeKind>('incident')
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [impact, setImpact] = useState<IncidentImpact>('degraded')
  const [audience, setAudience] = useState<Audience>('all')
  const [chosen, setChosen] = useState<string[]>([])
  const [start, setStart] = useState(istParts(24))
  const [end, setEnd] = useState(istParts(26))
  const [busy, setBusy] = useState(false)
  const [key, setKey] = useState(newIdempotencyKey)
  useEffect(() => {
    if (!kind) return
    setShown(kind)
    setTitle('')
    setBody('')
    setImpact('degraded')
    setAudience('all')
    setChosen([])
    setStart(istParts(24))
    setEnd(istParts(26))
    setKey(newIdempotencyKey())
  }, [kind])

  const incident = shown === 'incident'
  const startsAt = istIso(start.date, start.time)
  const endsAt = istIso(end.date, end.time)
  const windowProblem = incident
    ? undefined
    : !start.date || !start.time || !end.date || !end.time
      ? 'Give the start and the end.'
      : Date.parse(endsAt) <= Date.parse(startsAt)
        ? 'The end must be after the start.'
        : Date.parse(endsAt) <= Date.now()
          ? 'The end must be in the future.'
          : undefined
  const ready = title.trim().length > 0 && body.trim().length > 0 && !windowProblem && (audience === 'all' || chosen.length > 0)

  async function submit() {
    setBusy(true)
    const request: CreateNoticeRequest = {
      kind: shown,
      title: title.trim(),
      body: body.trim(),
      audience,
      ...(audience === 'schools' ? { schoolIds: chosen } : {}),
      ...(incident ? { impact } : { startsAt, endsAt }),
    }
    try {
      await noticesApi.create(request, key)
      toast.success(incident ? 'Incident reported' : 'Maintenance scheduled', {
        description: audience === 'all' ? 'It is on the public status page and in every school.' : 'The selected schools see it as a banner.',
      })
      onOpenChange(false)
      onDone()
    } catch (e) {
      toast.error(incident ? 'Incident not reported' : 'Maintenance not scheduled', { description: message(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={incident ? 'Report an incident' : 'Schedule maintenance'}
      description={incident ? 'Tell schools that something is wrong, starting now.' : 'Tell schools ahead of a planned window.'}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!ready || busy} onClick={() => void submit()}>
            {incident ? 'Report incident' : 'Schedule maintenance'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="notice-title" className="text-ink2">
            Title
          </Label>
          <Input id="notice-title" maxLength={NOTICE_TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={incident ? 'Fee receipts are slow to open' : 'Database upgrade'} />
          <p className="text-xs text-ink3">Schools read this as written. Never name a school or a person.</p>
        </div>
        {incident ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="notice-impact" className="text-ink2">
              Impact
            </Label>
            <Select value={impact} onValueChange={(v) => setImpact(v as IncidentImpact)}>
              <SelectTrigger id="notice-impact" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INCIDENT_IMPACTS.map((i) => (
                  <SelectItem key={i} value={i}>
                    {IMPACT_LABEL[i]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-ink3">{IMPACT_HELP[impact]}</p>
          </div>
        ) : (
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1.5 text-sm font-medium text-ink2">Window (India Standard Time, IST)</legend>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="notice-start-date" className="text-ink2">
                  Starts on
                </Label>
                <Input id="notice-start-date" type="date" value={start.date} onChange={(e) => setStart({ ...start, date: e.target.value })} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="notice-start-time" className="text-ink2">
                  At (IST)
                </Label>
                <Input id="notice-start-time" type="time" value={start.time} onChange={(e) => setStart({ ...start, time: e.target.value })} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="notice-end-date" className="text-ink2">
                  Ends on
                </Label>
                <Input id="notice-end-date" type="date" value={end.date} onChange={(e) => setEnd({ ...end, date: e.target.value })} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="notice-end-time" className="text-ink2">
                  At (IST)
                </Label>
                <Input id="notice-end-time" type="time" value={end.time} onChange={(e) => setEnd({ ...end, time: e.target.value })} />
              </div>
            </div>
            {windowProblem ? (
              <p role="alert" className="text-xs font-semibold text-bad">
                {windowProblem}
              </p>
            ) : (
              <p className="text-xs text-ink3">Schools see a banner from 48 hours before the start. Avoid 7:30–10:00 AM on school days.</p>
            )}
          </fieldset>
        )}
        <TextField
          id="notice-body"
          label={incident ? 'First update' : 'What to tell people'}
          value={body}
          onChange={setBody}
          max={NOTICE_BODY_MAX}
          hint={incident ? 'What is wrong and what you are doing about it.' : 'What will happen and what they may notice.'}
        />
        <AudienceField id="notice-audience" audience={audience} onAudience={setAudience} schools={schools} chosen={chosen} onChosen={setChosen} />
      </div>
    </SidePanel>
  )
}

/** A new status for an open notice, with what to tell people. */
function UpdateDialog({
  target,
  onOpenChange,
  onDone,
}: {
  target: { notice: PlatformNoticeDto; status?: NoticeStatus } | null
  onOpenChange: (open: boolean) => void
  onDone: () => void
}) {
  const notice = target?.notice
  const options = useMemo(() => (notice ? nextStatuses(notice) : []), [notice])
  const [status, setStatus] = useState<NoticeStatus>('investigating')
  const [body, setBody] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [key, setKey] = useState(newIdempotencyKey)
  useEffect(() => {
    if (!target) return
    const first = target.status ?? (options.includes(target.notice.status) ? target.notice.status : options[0]) ?? target.notice.status
    setStatus(first)
    setBody(target.status ? (DEFAULT_TEXT[target.status] ?? '') : '')
    setConfirmed(false)
    setKey(newIdempotencyKey())
  }, [target, options])

  const final = NOTICE_FINISHED.includes(status)
  const ready = body.trim().length > 0 && (!final || confirmed)

  async function submit() {
    if (!notice) return
    setBusy(true)
    try {
      await noticesApi.update(notice.id, { status, body: body.trim() }, key)
      toast.success(VERB[status])
      onOpenChange(false)
    } catch (e) {
      toast.error('Update not posted', { description: message(e) })
    } finally {
      setBusy(false)
      onDone()
    }
  }

  return (
    <Dialog
      open={target !== null}
      onOpenChange={onOpenChange}
      title="Post update"
      description={notice?.title}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant={status === 'cancelled' ? 'destructive' : 'default'} disabled={!ready || busy} onClick={() => void submit()}>
            Post update
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="notice-update-status" className="text-ink2">
            Status
          </Label>
          <Select
            value={status}
            onValueChange={(v) => {
              setStatus(v as NoticeStatus)
              setConfirmed(false)
            }}
          >
            <SelectTrigger id="notice-update-status" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((s) => (
                <SelectItem key={s} value={s}>
                  {NOTICE_STATUS_LABEL[s]}
                  {notice && s === notice.status ? ' (no change)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <TextField id="notice-update-body" label="What to tell people" value={body} onChange={setBody} max={NOTICE_BODY_MAX} hint="Shown with the notice, newest first." />
        {final && (
          <label className="flex cursor-pointer items-start gap-2.5 rounded-control border border-line bg-paper2 p-3 text-sm text-ink">
            <Checkbox checked={confirmed} onCheckedChange={(v) => setConfirmed(v === true)} className="mt-0.5" />
            <span>
              This finishes the notice: its banner goes away and it takes no more updates.
              {status === 'cancelled' ? ' Schools are no longer told about this maintenance.' : ''}
            </span>
          </label>
        )}
      </div>
    </Dialog>
  )
}

/** Support → Status: what schools are being told, and the owner's ways to tell them. */
export function StatusTab() {
  const { user } = useOutletContext<PlatformOutletContext>()
  const owner = user.role === 'owner'
  const [notices, setNotices] = useState<PlatformNoticeDto[] | null>(null)
  const [error, setError] = useState<string>()
  const [schools, setSchools] = useState<PlatformSchoolRow[]>([])
  const [creating, setCreating] = useState<NoticeKind | null>(null)
  const [updating, setUpdating] = useState<{ notice: PlatformNoticeDto; status?: NoticeStatus } | null>(null)
  const live = useRef(true)

  const load = useCallback(async () => {
    try {
      const list = await noticesApi.list()
      if (!live.current) return
      setNotices(list.notices)
      setError(undefined)
    } catch (e) {
      if (live.current) setError(e instanceof ApiError ? e.message : 'Could not load the notices.')
    }
  }, [])

  useEffect(() => {
    live.current = true
    void load()
    if (owner) {
      platformApi
        .schools({ pageSize: 100 })
        .then((list) => live.current && setSchools(list.schools.filter((s) => s.lifecycleState !== 'draft' && s.lifecycleState !== 'offboarded')))
        .catch(() => undefined)
    }
    const onFocus = () => void load()
    window.addEventListener('focus', onFocus)
    return () => {
      live.current = false
      window.removeEventListener('focus', onFocus)
    }
  }, [load, owner])

  // The public page's headline, worked out the way the server does: open notices for every school.
  const overall = useMemo(() => {
    const open = (notices ?? []).filter((n) => n.audience === 'all' && (n.kind === 'incident' || n.status === 'in_progress'))
    return OVERALL[overallStatus(open)]
  }, [notices])
  const OverallIcon = overall.icon

  const columns: Column<PlatformNoticeDto>[] = [
    {
      id: 'title',
      header: 'Notice',
      hideable: false,
      cell: (n) => (
        <div className="flex min-w-0 items-start gap-2">
          {n.kind === 'incident' ? <TriangleAlert className="mt-0.5 size-4 shrink-0 text-bad" aria-hidden /> : <Wrench className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />}
          <div className="min-w-0">
            <p className="truncate font-semibold text-ink">{n.title}</p>
            <p className="text-xs text-ink3">
              {n.kind === 'incident' ? 'Incident' : 'Planned maintenance'}
              {n.impact ? ` · ${IMPACT_LABEL[n.impact]}` : ''}
            </p>
          </div>
        </div>
      ),
    },
    { id: 'status', header: 'Status', cell: (n) => <NoticeStatusPill status={n.status} /> },
    {
      id: 'audience',
      header: 'For',
      cell: (n) =>
        n.audience === 'all' ? (
          <span>Every school</span>
        ) : (
          <span className="line-clamp-2 max-w-52" title={n.schools.map((s) => s.name).join(', ')}>
            {n.schools.map((s) => s.name).join(', ') || 'Selected schools'}
          </span>
        ),
    },
    { id: 'when', header: 'When', cell: (n) => <span className="text-xs text-ink2">{noticeWhen(n)}</span> },
    {
      id: 'update',
      header: 'Last update',
      cell: (n) =>
        n.updates[0] ? (
          <div className="max-w-xs">
            <p className="line-clamp-2 text-ink2" title={n.updates[0].body}>
              {n.updates[0].body}
            </p>
            <p className="text-xs text-ink3">{formatIst(n.updates[0].at)}</p>
          </div>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
    { id: 'by', header: 'Posted by', cell: (n) => n.createdBy },
    {
      id: 'actions',
      header: 'Actions',
      hideable: false,
      cell: (n) => {
        if (!owner || NOTICE_FINISHED.includes(n.status)) return <span className="text-ink3">—</span>
        return (
          <div className="flex flex-wrap gap-2">
            {n.kind === 'maintenance' && n.status === 'scheduled' && (
              <Button size="sm" onClick={() => setUpdating({ notice: n, status: 'in_progress' })}>
                Start now
              </Button>
            )}
            {n.kind === 'maintenance' && n.status === 'in_progress' && (
              <Button size="sm" onClick={() => setUpdating({ notice: n, status: 'completed' })}>
                Mark completed
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => setUpdating({ notice: n })}>
              Post update
            </Button>
            {n.kind === 'maintenance' && n.status === 'scheduled' && (
              <Button size="sm" variant="outline" onClick={() => setUpdating({ notice: n, status: 'cancelled' })}>
                Cancel
              </Button>
            )}
          </div>
        )
      },
    },
  ]

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-paper p-4">
        <div className="flex min-w-0 items-center gap-3">
          <OverallIcon className={cn('size-6 shrink-0', overall.tone)} aria-hidden />
          <div className="min-w-0">
            <p className="text-xs font-semibold text-ink3">The public status page says</p>
            <p className="text-base font-bold text-ink">{overall.label}</p>
          </div>
        </div>
        <a
          href={statusPageUrl()}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-role underline-offset-2 hover:underline"
        >
          Open the public status page
          <ExternalLink className="size-3.5" aria-hidden />
        </a>
      </div>

      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <Callout icon={<Info className="size-4" aria-hidden />}>
            <p>
              <span className="font-semibold text-ink">Every school:</span> shows on the public status page and as a banner in every school.{' '}
              <span className="font-semibold text-ink">Selected schools:</span> a banner in those schools only; never on the public page.
            </p>
            {!owner && <p className="mt-1 font-semibold text-ink">Only the platform owner can post or update a notice.</p>}
          </Callout>
        </div>
        {owner && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={() => setCreating('maintenance')}>
              <Wrench />
              Schedule maintenance
            </Button>
            <Button onClick={() => setCreating('incident')}>
              <TriangleAlert />
              Report an incident
            </Button>
          </div>
        )}
      </div>

      {error && <p className="mb-4 rounded-card bg-paper p-4 text-sm text-bad ring-1 ring-line">{error}</p>}
      {notices === null && !error ? (
        <Skeleton className="h-80 w-full" />
      ) : (
        <DataTable
          label="Status and maintenance notices"
          // Below 768 px the table becomes cards: this one keeps every column that matters and the row's actions.
          mobileCard={(row: PlatformNoticeDto) => (
            <div className="flex flex-col gap-2 text-sm" data-testid="support-card">
              {columns.find((c) => c.id === 'title')?.cell?.(row)}
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
                {columns
                  .filter((c) => ['status', 'audience', 'when', 'update'].includes(c.id))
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
          data={notices ?? []}
          columns={columns}
          getRowId={(n) => n.id}
          pageSize={25}
          emptyState={
            <EmptyState
              icon={Activity}
              title="No notices yet"
              description={
                owner
                  ? 'When something is wrong, or before planned maintenance, post a notice: schools see it as a banner, and the public status page shows it.'
                  : 'The platform owner posts incidents and planned maintenance here.'
              }
              action={owner ? { label: 'Schedule maintenance', onClick: () => setCreating('maintenance') } : undefined}
            />
          }
        />
      )}
      <CreatePanel kind={creating} onOpenChange={(o) => !o && setCreating(null)} schools={schools} onDone={() => void load()} />
      <UpdateDialog target={updating} onOpenChange={(o) => !o && setUpdating(null)} onDone={() => void load()} />
    </>
  )
}
