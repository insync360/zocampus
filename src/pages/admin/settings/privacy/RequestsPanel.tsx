import { useEffect, useState } from 'react'
import { Download, Plus } from 'lucide-react'
import {
  REQUEST_KINDS,
  REQUEST_KIND_LABEL,
  REQUEST_STATUS_LABEL,
  REQUEST_TEXT_MAX,
  requestClosed,
  type ErasurePlan,
  type PrivacyRequest,
  type RequestKind,
  type StudentConsentRow,
} from '@shared/privacy'
import { newIdempotencyKey } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { privacyApi } from '@/lib/privacyApi'
import { openFetchedLink } from '@/data/openLink'
import { EmptyState, SidePanel, Skeleton, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Field, Panel } from '../shared'
import { dateOnly, day, megabytes, message, useLoad } from './privacyUi'

const STATUS_VARIANT = { open: 'warn', in_progress: 'warn', completed: 'good', rejected: 'neutral', withdrawn: 'neutral' } as const

/** What an erasure would delete and keep, with the reasons, and why it can't run yet if it can't. */
function ErasurePlanView({ plan }: { plan: ErasurePlan }) {
  return (
    <div className="space-y-4 text-sm">
      {plan.blockers.length > 0 && (
        <div className="rounded-control border border-bad bg-paper p-3">
          <p className="font-bold text-ink">This can’t run yet</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-ink2">
            {plan.blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <h4 className="font-bold text-ink">Will be deleted</h4>
        {plan.deletes.length === 0 ? (
          <p className="text-ink2">Nothing to delete.</p>
        ) : (
          <ul className="mt-1 divide-y divide-line rounded-control border border-line">
            {plan.deletes.map((d) => (
              <li key={d.key} className="flex items-center justify-between gap-3 px-3 py-1.5">
                <span className="text-ink">{d.label}</span>
                <span className="text-ink2 tabular-nums">{formatNumber(d.count)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h4 className="font-bold text-ink">Will be kept, and why</h4>
        <ul className="mt-1 space-y-2">
          {plan.kept.map((k) => (
            <li key={k.key} className="rounded-control border border-line p-3">
              <p className="flex items-center justify-between gap-3">
                <span className="font-semibold text-ink">{k.label}</span>
                <span className="text-ink2 tabular-nums">{formatNumber(k.count)}</span>
              </p>
              <p className="text-ink2">{k.what}.</p>
              <p className="mt-0.5 text-xs text-ink3">{k.why}</p>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-ink3">
          Whether the law requires, allows or limits keeping these records, and for how long, is a question for the school’s
          lawyer. School OS keeps them because it has no way to delete them.
        </p>
      </div>
      {plan.guardians.length > 0 && (
        <div>
          <h4 className="font-bold text-ink">Guardians</h4>
          <ul className="mt-1 space-y-1">
            {plan.guardians.map((g) => (
              <li key={g.id} className="text-ink2">
                <span className="font-semibold text-ink">{g.name}</span>:{' '}
                {g.action === 'delete' ? 'deleted' : g.action === 'anonymise' ? 'details replaced' : 'kept'}. {g.why}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

/** One request, opened: what was asked, the answer, the export, and for an erasure the review and the run. */
function RequestDetail({ request, onChanged }: { request: PrivacyRequest; onChanged: (r: PrivacyRequest) => void }) {
  const [response, setResponse] = useState(request.response ?? '')
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [plan, setPlan] = useState<ErasurePlan | null>(null)
  const [planError, setPlanError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState('')
  const [runKey] = useState(() => newIdempotencyKey())
  const closed = requestClosed(request.status)
  const erasure = request.kind === 'erasure'

  useEffect(() => {
    if (!erasure || closed) return
    let current = true
    privacyApi
      .erasurePlan(request.id)
      .then((p) => current && setPlan(p))
      .catch((e: unknown) => current && setPlanError(message(e, 'The plan could not be loaded.')))
    return () => {
      current = false
    }
  }, [erasure, closed, request.id, request.status])

  const act = async (work: () => Promise<PrivacyRequest>, done: string) => {
    setBusy(true)
    try {
      onChanged(await work())
      toast.success(done)
    } catch (e) {
      toast.error(message(e, 'That could not be done. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  const close = (status: 'completed' | 'rejected') => {
    setTried(true)
    if (!response.trim()) return
    void act(() => privacyApi.decide(request.id, { status, response: response.trim() }), status === 'completed' ? 'Request completed' : 'Request declined')
  }

  const file = request.export
  const outcome = request.erasure?.outcome
  return (
    <div className="space-y-5 text-sm">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
        <div>
          <dt className="text-xs text-ink3">Asked by</dt>
          <dd className="text-ink">
            {request.guardian?.name ?? request.raisedByName}
            {request.raisedVia === 'school' ? ` (logged by ${request.raisedByName})` : ' (in the app)'}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-ink3">About</dt>
          <dd className="text-ink">{request.student ? `${request.student.name} · ${request.student.admissionNo}` : 'The whole family'}</dd>
        </div>
        <div>
          <dt className="text-xs text-ink3">Raised</dt>
          <dd className="text-ink">{day(request.raisedAt)}</dd>
        </div>
        <div>
          <dt className="text-xs text-ink3">Due by the school’s target</dt>
          <dd className="text-ink">
            {dateOnly(request.dueOn)}
            {request.overdue ? ' (overdue)' : ''}
          </dd>
        </div>
      </dl>
      {request.details && (
        <div>
          <p className="text-xs font-bold text-ink3">In their words</p>
          <p className="mt-0.5 whitespace-pre-wrap text-ink">{request.details}</p>
        </div>
      )}

      {request.kind === 'access' && (
        <Panel title="The family’s export" description="Prepared automatically when the request was raised. The parent downloads it from “My data”; you can download it too (it is recorded).">
          {!file ? (
            <p className="text-ink2">No export yet.</p>
          ) : file.status === 'ready' ? (
            <div className="space-y-2">
              {file.parts.map((part, index) => (
                <Button
                  key={part.name}
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    openFetchedLink(
                      async () => (await privacyApi.requestExportLink(request.id, index)).url,
                      (e) => toast.error(message(e, 'The download could not start. Try again.')),
                    )
                  }
                >
                  <Download />
                  Download {part.name} ({megabytes(part.sizeBytes)})
                </Button>
              ))}
              {file.expiresAt && <p className="text-xs text-ink3">Available until {day(file.expiresAt)}.</p>}
            </div>
          ) : (
            <p className="text-ink2">
              {file.status === 'expired' ? 'The file was removed after 7 days.' : file.status === 'failed' ? 'The export failed.' : 'Being prepared…'}
            </p>
          )}
          {(!file || file.status === 'expired' || file.status === 'failed') && (
            <Button className="mt-3" size="sm" disabled={busy} onClick={() => void act(() => privacyApi.prepareExport(request.id), 'Export started')}>
              Prepare the export again
            </Button>
          )}
        </Panel>
      )}

      {erasure && !closed && (
        <Panel
          title="Erasure: review, then run"
          description="Two steps by two people. One reviews this list; a different admin or the principal runs it. Nothing is deleted until the second step."
        >
          {planError ? <p className="text-ink2">{planError}</p> : !plan ? <Skeleton className="h-40 w-full" /> : <ErasurePlanView plan={plan} />}
          {plan && (
            <div className="mt-4 space-y-3 border-t border-line pt-4">
              <p className="text-ink2">
                Step 1:{' '}
                {request.erasure?.reviewedAt
                  ? `reviewed by ${request.erasure.reviewedByName} on ${day(request.erasure.reviewedAt)}.`
                  : 'not reviewed yet.'}
              </p>
              {!request.erasure?.reviewedAt && (
                <Button
                  disabled={busy || plan.blockers.length > 0}
                  onClick={() => void act(() => privacyApi.reviewErasure(request.id), 'Erasure reviewed')}
                >
                  Mark as reviewed
                </Button>
              )}
              {request.erasure?.startedAt && (
                <p className="text-ink">
                  The erasure began on {day(request.erasure.startedAt)} and did not finish. It can’t be declined or withdrawn
                  now: run step 2 again to finish it.
                </p>
              )}
              {request.erasure?.reviewedAt && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || plan.blockers.length > 0}
                  onClick={() => void act(() => privacyApi.reviewErasure(request.id), 'Erasure reviewed')}
                >
                  Review again (if the list above has changed)
                </Button>
              )}
              {request.erasure?.reviewedAt && (
                <>
                  <Field
                    id="erasure-confirm"
                    label={`Step 2: type the admission number ${plan.student.admissionNo} to run the erasure`}
                    hint={
                      plan.reviewedByYou
                        ? 'You reviewed it, so you can’t run it: another admin or the principal does.'
                        : 'The person who reviewed it can’t run it. This can’t be undone.'
                    }
                  >
                    <Input id="erasure-confirm" autoComplete="off" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
                  </Field>
                  <Button
                    variant="destructive"
                    disabled={
                      busy ||
                      plan.reviewedByYou === true ||
                      plan.blockers.length > 0 ||
                      confirm.trim().toLowerCase() !== plan.student.admissionNo.toLowerCase()
                    }
                    onClick={() => void act(() => privacyApi.runErasure(request.id, confirm.trim(), runKey), 'Student’s data erased')}
                  >
                    Erase this student’s data
                  </Button>
                </>
              )}
            </div>
          )}
        </Panel>
      )}

      {outcome && (
        <Panel title="What the erasure did" description={`Reviewed by ${request.erasure?.reviewedByName}, run by ${request.erasure?.executedByName}.`}>
          <p className="font-bold text-ink">Deleted</p>
          <p className="text-ink2">
            {Object.entries(outcome.deleted)
              .map(([key, n]) => `${key.replace(/_/g, ' ')}: ${formatNumber(n)}`)
              .join(' · ') || 'Nothing'}
            {outcome.files ? ` · files: ${formatNumber(outcome.files)}` : ''}
          </p>
          <p className="mt-2 font-bold text-ink">Kept</p>
          <ul className="list-disc space-y-1 pl-5 text-ink2">
            {outcome.kept.map((k) => (
              <li key={k.key}>
                {k.label} ({formatNumber(k.count)}): {k.why}
              </li>
            ))}
          </ul>
        </Panel>
      )}

      {!closed && request.kind !== 'access' && (
        <div className="space-y-3">
          <Field
            id="request-response"
            label="Your answer to the parent"
            hint="The parent reads this in “My data”. For a correction: make the change in the student’s record first, then say what you changed."
            error={tried && !response.trim() ? 'Write the answer the parent will see.' : ''}
          >
            <Textarea id="request-response" rows={4} maxLength={REQUEST_TEXT_MAX} value={response} onChange={(e) => setResponse(e.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-2">
            {request.status === 'open' && (
              <Button variant="outline" disabled={busy} onClick={() => void act(() => privacyApi.decide(request.id, { status: 'in_progress' }), 'Request started')}>
                Start work
              </Button>
            )}
            {!erasure && (
              <Button disabled={busy} onClick={() => close('completed')}>
                Complete request
              </Button>
            )}
            {!request.erasure?.startedAt && (
              <Button variant="outline" disabled={busy} onClick={() => close('rejected')}>
                Decline request
              </Button>
            )}
          </div>
        </div>
      )}
      {closed && request.response && (
        <div>
          <p className="text-xs font-bold text-ink3">The school’s answer{request.handledByName ? ` (${request.handledByName})` : ''}</p>
          <p className="mt-0.5 whitespace-pre-wrap text-ink">{request.response}</p>
        </div>
      )}
    </div>
  )
}

/** Logs a request a guardian made at the office: find the student, pick the guardian, say what they asked. */
function LogRequestPanel({ open, onOpenChange, onLogged }: { open: boolean; onOpenChange: (o: boolean) => void; onLogged: (r: PrivacyRequest) => void }) {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<StudentConsentRow[]>([])
  const [row, setRow] = useState<StudentConsentRow | null>(null)
  const [guardianId, setGuardianId] = useState('')
  const [kind, setKind] = useState<RequestKind>('correction')
  const [details, setDetails] = useState('')
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [key, setKey] = useState(() => newIdempotencyKey())

  useEffect(() => {
    if (q.trim().length < 2) {
      setRows([])
      return
    }
    let current = true
    const timer = window.setTimeout(() => {
      privacyApi
        .consents({ q: q.trim(), pageSize: 6, includeLeft: 'true' })
        .then((r) => current && setRows(r.rows))
        .catch(() => current && setRows([]))
    }, 250)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [q])

  const submit = async () => {
    setTried(true)
    if (!row || !guardianId || !details.trim()) return
    setBusy(true)
    try {
      onLogged(await privacyApi.logRequest({ guardianId, kind, studentId: row.studentId, details: details.trim() }, key))
      toast.success('Request logged')
      setKey(newIdempotencyKey())
      setRow(null)
      setQ('')
      setDetails('')
      setTried(false)
      onOpenChange(false)
    } catch (e) {
      toast.error(message(e, 'The request could not be logged. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Log a request"
      description="For a request a guardian made in person, by phone or in writing."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={busy}>
            Log request
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <Field id="log-student" label="Student" error={tried && !row ? 'Find and choose the student.' : ''}>
          {row ? (
            <p className="flex items-center justify-between gap-3 rounded-control border border-line px-3 py-2 text-sm">
              <span>
                <span className="font-semibold text-ink">{row.name}</span> <span className="text-xs text-ink3">{row.admissionNo}</span>
              </span>
              <Button size="sm" variant="outline" onClick={() => setRow(null)}>
                Change
              </Button>
            </p>
          ) : (
            <>
              <Input id="log-student" placeholder="Name or admission number" value={q} onChange={(e) => setQ(e.target.value)} />
              {rows.length > 0 && (
                <ul className="divide-y divide-line rounded-control border border-line">
                  {rows.map((r) => (
                    <li key={r.studentId}>
                      <button
                        type="button"
                        className="w-full px-3 py-2 text-left text-sm hover:bg-paper2"
                        onClick={() => {
                          setRow(r)
                          setGuardianId(r.guardians[0]?.guardianId ?? '')
                        }}
                      >
                        <span className="font-semibold text-ink">{r.name}</span> <span className="text-xs text-ink3">{r.admissionNo}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </Field>
        {row && (
          <Field id="log-guardian" label="Guardian who asked" error={tried && !guardianId ? 'Choose the guardian.' : ''}>
            <select
              id="log-guardian"
              className="h-control rounded-control border border-line bg-paper px-3 text-sm text-ink"
              value={guardianId}
              onChange={(e) => setGuardianId(e.target.value)}
            >
              {row.guardians.map((g) => (
                <option key={g.guardianId} value={g.guardianId}>
                  {g.name} ({g.relation})
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field id="log-kind" label="What they asked for">
          <select
            id="log-kind"
            className="h-control rounded-control border border-line bg-paper px-3 text-sm text-ink"
            value={kind}
            onChange={(e) => setKind(e.target.value as RequestKind)}
          >
            {REQUEST_KINDS.map((k) => (
              <option key={k} value={k}>
                {REQUEST_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </Field>
        <Field id="log-details" label="What they said" error={tried && !details.trim() ? 'Write what the guardian asked for.' : ''}>
          <Textarea id="log-details" rows={5} maxLength={REQUEST_TEXT_MAX} value={details} onChange={(e) => setDetails(e.target.value)} />
        </Field>
      </div>
    </SidePanel>
  )
}

/** The requests queue: open ones first, the most urgent on top. */
export function RequestsPanel() {
  const [show, setShow] = useState<'open' | 'closed'>('open')
  const { data, error, reload, set } = useLoad<{ requests: PrivacyRequest[] }>(() => privacyApi.requests())
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [logging, setLogging] = useState(false)

  const all = data?.requests ?? []
  const listed = all.filter((r) => (show === 'open' ? !requestClosed(r.status) : requestClosed(r.status)))
  const selected = all.find((r) => r.id === selectedId) ?? null
  const merge = (r: PrivacyRequest) => set({ requests: [r, ...all.filter((x) => x.id !== r.id)] })

  // An export being prepared: look again until it is ready.
  const waiting = all.some((r) => r.export && (r.export.status === 'queued' || r.export.status === 'running'))
  useEffect(() => {
    if (!waiting) return
    const timer = window.setInterval(reload, 5_000)
    return () => window.clearInterval(timer)
  }, [waiting, reload])

  if (error && !data) return <EmptyState title="The requests could not be loaded" description={error} action={{ label: 'Try again', onClick: reload }} />
  if (!data) return <Skeleton className="h-72 w-full" />

  const openCount = all.filter((r) => !requestClosed(r.status)).length
  return (
    <>
      <Panel
        title="Requests from parents"
        description="A parent raises a request in the app (“My data”), or you log one made at the office. A request to see data is answered by an export prepared automatically."
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-1" role="group" aria-label="Show">
            <Button size="sm" variant={show === 'open' ? 'default' : 'outline'} aria-pressed={show === 'open'} onClick={() => setShow('open')}>
              Open ({openCount})
            </Button>
            <Button size="sm" variant={show === 'closed' ? 'default' : 'outline'} aria-pressed={show === 'closed'} onClick={() => setShow('closed')}>
              Closed ({all.length - openCount})
            </Button>
          </div>
          <Button onClick={() => setLogging(true)}>
            <Plus />
            Log a request
          </Button>
        </div>
        {listed.length === 0 ? (
          <EmptyState
            compact
            title={show === 'open' ? 'No open request' : 'No closed request'}
            description={show === 'open' ? 'When a parent asks to see, correct or delete data, or raises a complaint, it appears here.' : 'Requests you complete or decline are listed here.'}
            action={show === 'open' ? { label: 'Log a request', onClick: () => setLogging(true), icon: Plus } : undefined}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="text-xs text-ink3">
                <tr className="border-b border-line">
                  <th className="py-2 pr-3 font-semibold">Request</th>
                  <th className="py-2 pr-3 font-semibold">About</th>
                  <th className="py-2 pr-3 font-semibold">Asked by</th>
                  <th className="py-2 pr-3 font-semibold">Due</th>
                  <th className="py-2 pr-3 font-semibold">Status</th>
                  <th className="py-2">
                    <span className="sr-only">Open</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {listed.map((r) => (
                  <tr key={r.id} className="border-b border-line">
                    <td className="py-2.5 pr-3">
                      <span className="font-semibold text-ink">{r.ref}</span> · {REQUEST_KIND_LABEL[r.kind]}
                    </td>
                    <td className="py-2.5 pr-3 text-ink2">{r.student?.name ?? 'The whole family'}</td>
                    <td className="py-2.5 pr-3 text-ink2">{r.guardian?.name ?? r.raisedByName}</td>
                    <td className="py-2.5 pr-3 text-ink2">
                      {dateOnly(r.dueOn)}
                      {r.overdue && (
                        <StatusPill size="sm" variant="bad" className="ml-2">
                          Overdue
                        </StatusPill>
                      )}
                    </td>
                    <td className="py-2.5 pr-3">
                      <StatusPill size="sm" variant={STATUS_VARIANT[r.status]}>
                        {REQUEST_STATUS_LABEL[r.status]}
                      </StatusPill>
                    </td>
                    <td className="py-2.5 text-right">
                      <Button size="sm" variant="outline" onClick={() => setSelectedId(r.id)}>
                        Open {r.ref}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      <SidePanel
        open={selected !== null}
        onOpenChange={(open) => !open && setSelectedId(null)}
        size="wide"
        title={selected ? `${selected.ref} · ${REQUEST_KIND_LABEL[selected.kind]}` : ''}
        description={selected ? REQUEST_STATUS_LABEL[selected.status] : undefined}
      >
        {selected && <RequestDetail key={`${selected.id}:${selected.status}`} request={selected} onChanged={merge} />}
      </SidePanel>
      <LogRequestPanel open={logging} onOpenChange={setLogging} onLogged={merge} />
    </>
  )
}
