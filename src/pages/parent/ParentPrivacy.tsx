import { useCallback, useEffect, useState } from 'react'
import { Download, FileText, Plus, ShieldCheck } from 'lucide-react'
import {
  REQUEST_KINDS,
  REQUEST_TEXT_MAX,
  isChildPurpose,
  requestClosed,
  type ConsentPurpose,
  type ConsentState,
  type ChildConsentView,
  type MyPrivacy,
  type PrivacyRequest,
  type RequestKind,
} from '@shared/privacy'
import { currentNotice, noticeLanguage } from '@shared/privacy-notice'
import { useLang, useT } from '@/i18n'
import { consentEffectLines } from '@/components/parent/consentEffect'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { formatDate } from '@/lib/format'
import { privacyApi } from '@/lib/privacyApi'
import { openFetchedLink } from '@/data/openLink'
import { useIsRealParent, useMyPrivacy, useSetMyPrivacy } from '@/data/privacy'
import { Dialog, EmptyState, PageHeader, SidePanel, Skeleton, StatusPill, toast } from '@/components/app'
import { GrievanceContact } from '@/components/app/GrievanceContact'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

const STATUS_VARIANT = { open: 'warn', in_progress: 'warn', completed: 'good', rejected: 'neutral', withdrawn: 'neutral' } as const
const POLL_MS = 5_000

function day(iso: string, lang: 'en' | 'hi' | 'kn' | 'te'): string {
  return formatDate(new Date(iso), { year: true, lang })
}

/** One optional use: what it is, the parent's answer in words, and the button that changes it. */
function ConsentRow({
  purpose,
  state,
  effect,
  onChange,
  busy,
}: {
  purpose: ConsentPurpose
  state: ConsentState | undefined
  /** For a use about a child: whether it is on, counting every parent, and what is missing. */
  effect?: ChildConsentView
  onChange: (granted: boolean) => void
  busy: boolean
}) {
  const t = useT('privacy')
  const lang = useLang()
  const text = currentNotice().text[noticeLanguage(lang)].purposes[purpose]
  const agreed = state?.decision === 'granted'
  const answered = state?.decision != null
  return (
    <li className="flex flex-wrap items-start justify-between gap-3 border-t border-line py-3 first:border-t-0">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-ink">{text.label}</p>
        <p className="text-sm text-ink2">{text.body}</p>
        <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink3">
          <StatusPill variant={agreed ? 'good' : answered ? 'neutral' : 'warn'} size="sm">
            {agreed ? t('consent.agreed') : answered ? t('consent.notAgreed') : t('consent.notAnswered')}
          </StatusPill>
          {state?.decidedAt && <span>{t('consent.since', { date: day(state.decidedAt, lang) })}</span>}
          {state?.method === 'paper' && <span>{t('consent.onPaper')}</span>}
        </p>
        {effect && <p className="mt-1 text-xs text-ink2">{consentEffectLines(t, effect, state).join(' ')}</p>}
      </div>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => onChange(!agreed)}>
        {agreed ? t('consent.withdraw') : t('consent.agree')}
      </Button>
    </li>
  )
}

function megabytes(bytes: number): string {
  return (Math.max(bytes, 1024) / (1024 * 1024)).toFixed(bytes < 104_858 ? 2 : 1)
}

/** A request, with the school's answer, the export to download (a request to see data) or what an erasure kept. */
function RequestCard({ request, onChanged }: { request: PrivacyRequest; onChanged: (r: PrivacyRequest) => void }) {
  const t = useT('privacy')
  const lang = useLang()
  const [busy, setBusy] = useState(false)
  const file = request.export
  const outcome = request.erasure?.outcome
  return (
    <li className="rounded-card border border-line bg-paper p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-bold text-ink">
          {request.ref} · {t(`kind.${request.kind}`)}
        </p>
        <StatusPill variant={STATUS_VARIANT[request.status]}>{t(`status.${request.status}`)}</StatusPill>
      </div>
      <p className="mt-0.5 text-xs text-ink3">
        {request.student ? t('requests.about', { name: request.student.name }) : t('requests.family')} · {day(request.raisedAt, lang)}
      </p>
      {request.details && <p className="mt-2 text-sm whitespace-pre-wrap text-ink2">{request.details}</p>}
      {!requestClosed(request.status) && (
        <p className="mt-2 text-xs text-ink3">
          {request.overdue ? t('requests.overdue') : t('requests.due', { date: day(`${request.dueOn}T00:00:00`, lang) })}
        </p>
      )}
      {request.response && (
        <div className="mt-3 rounded-control bg-paper2 p-3">
          <p className="text-xs font-bold text-ink3">{t('requests.answer')}</p>
          <p className="mt-0.5 text-sm whitespace-pre-wrap text-ink">{request.response}</p>
        </div>
      )}
      {file && (file.status === 'queued' || file.status === 'running') && (
        <p className="mt-3 text-sm text-ink2" role="status">
          {t('export.preparing')}
        </p>
      )}
      {file?.status === 'failed' && <p className="mt-3 text-sm text-ink2">{t('export.failed')}</p>}
      {file?.status === 'expired' && <p className="mt-3 text-sm text-ink2">{t('export.expired')}</p>}
      {file?.status === 'ready' && (
        <div className="mt-3 space-y-2">
          <p className="text-sm font-semibold text-ink">{t('export.ready')}</p>
          {file.parts.map((part, index) => (
            <Button
              key={part.name}
              variant="outline"
              size="sm"
              onClick={() =>
                openFetchedLink(
                  async () => (await privacyApi.myExportLink(request.id, index)).url,
                  () => toast.error(t('export.linkFailed')),
                )
              }
            >
              <Download />
              {t('export.download', { name: part.name })} · {t('export.size', { size: megabytes(part.sizeBytes) })}
            </Button>
          ))}
          {file.expiresAt && <p className="text-xs text-ink3">{t('export.expires', { date: day(file.expiresAt, lang) })}</p>}
        </div>
      )}
      {outcome && (
        <div className="mt-3 space-y-2 text-sm">
          <p className="font-semibold text-ink">{t('erasure.done')}</p>
          <p className="text-xs font-bold text-ink3">{t('erasure.kept')}</p>
          <ul className="list-disc space-y-1 pl-5 text-ink2">
            {outcome.kept.map((k) => (
              <li key={k.key}>
                <span className="font-semibold text-ink">{k.label}</span> ({t('erasure.records', { count: k.count })}): {k.why}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!requestClosed(request.status) && request.kind !== 'access' && !request.erasure?.startedAt && (
        <Button
          className="mt-3"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            try {
              onChanged(await privacyApi.withdraw(request.id))
              toast.success(t('requests.withdrawn'))
            } catch (e) {
              toast.error(e instanceof ApiError ? e.message : t('requests.failed'))
            } finally {
              setBusy(false)
            }
          }}
        >
          {t('requests.withdraw')}
        </Button>
      )}
    </li>
  )
}

function NewRequestPanel({
  open,
  onOpenChange,
  me,
  onRaised,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  me: MyPrivacy
  onRaised: (r: PrivacyRequest) => void
}) {
  const t = useT('privacy')
  const [kind, setKind] = useState<RequestKind>('access')
  const [studentId, setStudentId] = useState('')
  const [details, setDetails] = useState('')
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [key, setKey] = useState(() => newIdempotencyKey())
  const needChild = kind === 'erasure' && !studentId
  const needDetails = (kind === 'correction' || kind === 'grievance') && !details.trim()

  const submit = async () => {
    setTried(true)
    if (needChild || needDetails) return
    setBusy(true)
    try {
      const raised = await privacyApi.raise(
        { kind, ...(studentId ? { studentId } : {}), ...(details.trim() ? { details: details.trim() } : {}) },
        key,
      )
      onRaised(raised)
      toast.success(t('requests.raised'))
      setKey(newIdempotencyKey())
      setDetails('')
      setTried(false)
      onOpenChange(false)
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : t('requests.failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={t('form.title')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('form.cancel')}
          </Button>
          <Button onClick={submit} disabled={busy}>
            {t('form.send')}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <fieldset>
          <legend className="text-sm font-semibold text-ink2">{t('form.kind')}</legend>
          <div className="mt-2 space-y-2">
            {REQUEST_KINDS.map((k) => (
              <label key={k} className="flex cursor-pointer items-start gap-3 rounded-card border border-line p-3 has-[:checked]:border-role">
                <input type="radio" name="request-kind" className="mt-1" checked={kind === k} onChange={() => setKind(k)} />
                <span>
                  <span className="block text-sm font-semibold text-ink">{t(`kind.${k}`)}</span>
                  <span className="block text-sm text-ink2">{t(`kindHelp.${k}`)}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {me.children.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="request-child" className="text-ink2">
              {t('form.child')}
            </Label>
            <select
              id="request-child"
              className="h-control rounded-control border border-line bg-paper px-3 text-sm text-ink"
              value={studentId}
              onChange={(e) => setStudentId(e.target.value)}
              aria-invalid={tried && needChild}
            >
              <option value="">{kind === 'erasure' ? '' : t('form.allChildren')}</option>
              {me.children.map((c) => (
                <option key={c.studentId} value={c.studentId}>
                  {c.name}
                </option>
              ))}
            </select>
            {tried && needChild && <p className="text-xs font-medium text-bad">{t('form.needChild')}</p>}
          </div>
        )}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="request-details" className="text-ink2">
            {t('form.details')}
          </Label>
          <Textarea
            id="request-details"
            rows={5}
            maxLength={REQUEST_TEXT_MAX}
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            aria-invalid={tried && needDetails}
          />
          {tried && needDetails ? (
            <p className="text-xs font-medium text-bad">{t('form.needDetails')}</p>
          ) : (
            <p className="text-xs text-ink3">{t('form.detailsHint')}</p>
          )}
        </div>
      </div>
    </SidePanel>
  )
}

/**
 * /parent/privacy, "My data and privacy" (Prompt 35; CMP-1, CMP-2): the parent's consent choices (change any, at any
 * time), their requests to the school with the export to download, the privacy notice, and the grievance officer.
 * Reached from the user menu. A demo (mock) session has nothing to show here.
 */
export default function ParentPrivacy() {
  const t = useT('privacy')
  const lang = useLang()
  const real = useIsRealParent()
  const { data: me, isError, refetch } = useMyPrivacy()
  const setMe = useSetMyPrivacy()
  const [requests, setRequests] = useState<PrivacyRequest[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [raising, setRaising] = useState(false)
  const [notice, setNotice] = useState(false)
  const text = currentNotice().text[noticeLanguage(lang)]

  const load = useCallback(async () => {
    try {
      setRequests((await privacyApi.myRequests()).requests)
    } catch {
      setRequests((current) => current ?? [])
    }
  }, [])

  useEffect(() => {
    if (real) void load()
  }, [real, load])

  // While an export is being prepared, look again every few seconds until it is ready.
  const waiting = (requests ?? []).some((r) => r.export && (r.export.status === 'queued' || r.export.status === 'running'))
  useEffect(() => {
    if (!waiting) return
    const timer = window.setInterval(() => void load(), POLL_MS)
    return () => window.clearInterval(timer)
  }, [waiting, load])

  if (!real) {
    return (
      <>
        <PageHeader title={t('title')} subtitle={t('subtitle')} />
        <EmptyState icon={ShieldCheck} title={t('title')} description={t('consent.none')} />
      </>
    )
  }
  if (isError) {
    return (
      <>
        <PageHeader title={t('title')} subtitle={t('subtitle')} />
        <EmptyState icon={ShieldCheck} title={t('loadFailed')} description={t('loadFailed')} action={{ label: t('retry'), onClick: () => void refetch() }} />
      </>
    )
  }
  if (!me) return <Skeleton className="h-64 w-full" />

  const change = async (purpose: ConsentPurpose, granted: boolean, studentId?: string) => {
    setBusy(true)
    try {
      const next = await privacyApi.answer({
        noticeVersion: me.notice.version,
        language: noticeLanguage(lang),
        answers: [{ purpose, granted, ...(studentId ? { studentId } : {}) }],
      })
      setMe(next)
      toast.success(t('consent.updated'))
    } catch (e) {
      toast.error(e instanceof ApiError && e.status === 409 ? t('gate.changed') : t('gate.failed'))
    } finally {
      setBusy(false)
    }
  }

  const childPurposes = me.purposes.filter(isChildPurpose)
  const ownPurposes = me.purposes.filter((p) => !isChildPurpose(p))
  const merge = (r: PrivacyRequest) => setRequests((current) => [r, ...(current ?? []).filter((x) => x.id !== r.id)])

  return (
    <>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <Button variant="outline" onClick={() => setNotice(true)}>
            <FileText />
            {t('notice.read')}
          </Button>
        }
      />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="space-y-5">
          <section className="rounded-card border border-line bg-paper p-5" aria-labelledby="privacy-choices">
            <h2 id="privacy-choices" className="text-sm font-bold text-ink">
              {t('consent.title')}
            </h2>
            <p className="mt-0.5 text-sm text-ink2">{t('consent.help')}</p>
            {me.purposes.length === 0 && <p className="mt-3 text-sm text-ink2">{t('consent.none')}</p>}
            {childPurposes.length > 0 &&
              me.children.map((child) => (
                <div key={child.studentId} className="mt-4">
                  <h3 className="text-xs font-bold tracking-wide text-ink3 uppercase">{t('gate.child', { name: child.name })}</h3>
                  <ul>
                    {childPurposes.map((purpose) => (
                      <ConsentRow
                        key={purpose}
                        purpose={purpose}
                        state={child.consents[purpose]}
                        effect={child.effect[purpose]}
                        busy={busy}
                        onChange={(granted) => void change(purpose, granted, child.studentId)}
                      />
                    ))}
                  </ul>
                </div>
              ))}
            {ownPurposes.length > 0 && (
              <div className="mt-4">
                <h3 className="text-xs font-bold tracking-wide text-ink3 uppercase">{t('consent.you')}</h3>
                <ul>
                  {ownPurposes.map((purpose) => (
                    <ConsentRow
                      key={purpose}
                      purpose={purpose}
                      state={me.mine[purpose]}
                      busy={busy}
                      onChange={(granted) => void change(purpose, granted)}
                    />
                  ))}
                </ul>
              </div>
            )}
          </section>

          <section aria-labelledby="privacy-requests">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 id="privacy-requests" className="text-sm font-bold text-ink">
                  {t('requests.title')}
                </h2>
                <p className="mt-0.5 text-sm text-ink2">{t('requests.help')}</p>
                <p className="mt-0.5 text-xs text-ink3">{t('requests.target', { days: me.responseTargetDays })}</p>
              </div>
              <Button onClick={() => setRaising(true)}>
                <Plus />
                {t('requests.new')}
              </Button>
            </div>
            {requests === null ? (
              <Skeleton className="h-24 w-full" />
            ) : requests.length === 0 ? (
              <EmptyState
                icon={ShieldCheck}
                title={t('requests.empty')}
                description={t('requests.emptyHelp')}
                action={{ label: t('requests.new'), onClick: () => setRaising(true), icon: Plus }}
              />
            ) : (
              <ul className="space-y-3">
                {requests.map((r) => (
                  <RequestCard key={r.id} request={r} onChanged={merge} />
                ))}
              </ul>
            )}
          </section>
        </div>
        <div className="space-y-5">
          <GrievanceContact />
        </div>
      </div>

      <NewRequestPanel open={raising} onOpenChange={setRaising} me={me} onRaised={merge} />

      <Dialog
        open={notice}
        onOpenChange={setNotice}
        size="lg"
        title={text.title}
        description={t('notice.version', { version: me.notice.version })}
        footer={<Button onClick={() => setNotice(false)}>{t('help.close')}</Button>}
      >
        <div className="space-y-3 text-sm text-ink2">
          {me.notice.status === 'draft' && (
            <p className="rounded-control border border-warn bg-paper2 px-3 py-2 text-xs font-bold text-ink">{text.draftLabel}</p>
          )}
          <p>{text.intro}</p>
          <p>{text.always}</p>
          <h3 className="font-bold text-ink">{text.optionalHeading}</h3>
          <ul className="list-disc space-y-1 pl-5">
            {me.purposes.map((purpose) => (
              <li key={purpose}>
                <span className="font-semibold text-ink">{text.purposes[purpose].label}:</span> {text.purposes[purpose].body}
              </li>
            ))}
          </ul>
          <p>{text.rights}</p>
          <p>{text.withdraw}</p>
        </div>
      </Dialog>
    </>
  )
}
