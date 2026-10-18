import { useEffect, useState } from 'react'
import { FilePlus2, Search } from 'lucide-react'
import {
  CONSENT_PURPOSE_LABEL,
  PAPER_FORM_MAX_BYTES,
  PAPER_FORM_TYPES,
  isChildPurpose,
  type ConsentOverview,
  type ConsentPurpose,
  type StudentConsentRow,
} from '@shared/privacy'
import { newIdempotencyKey } from '@/lib/api'
import { formatNumber } from '@/lib/format'
import { privacyApi } from '@/lib/privacyApi'
import { EmptyState, SidePanel, Skeleton, StatTileLight, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Field, Panel } from '../shared'
import { ConsentPill, message } from './privacyUi'

type Filter = 'all' | 'waiting' | 'refused'
const PAGE = 25

/** Records a signed paper form for one guardian: the answers on the form, the day it was signed, and the form itself. */
function PaperPanel({
  row,
  purposes,
  onClose,
  onRecorded,
}: {
  row: StudentConsentRow | null
  purposes: ConsentPurpose[]
  onClose: () => void
  onRecorded: () => void
}) {
  const [guardianId, setGuardianId] = useState('')
  const [signedOn, setSignedOn] = useState('')
  const [answers, setAnswers] = useState<Partial<Record<ConsentPurpose, boolean>>>({})
  const [file, setFile] = useState<File | null>(null)
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [key, setKey] = useState(() => newIdempotencyKey())

  useEffect(() => {
    setGuardianId(row?.guardians[0]?.guardianId ?? '')
    setSignedOn('')
    setAnswers({})
    setFile(null)
    setTried(false)
    setKey(newIdempotencyKey())
  }, [row])

  const fileProblem = !file
    ? 'Attach the signed form (PDF, JPEG or PNG).'
    : !(PAPER_FORM_TYPES as readonly string[]).includes(file.type)
      ? 'The form must be a PDF, JPEG or PNG.'
      : file.size > PAPER_FORM_MAX_BYTES
        ? 'The form must be 10 MB or smaller.'
        : ''
  const answered = purposes.filter((p) => answers[p] !== undefined)
  const problems = {
    guardian: guardianId ? '' : 'Choose the guardian who signed.',
    signedOn: signedOn ? '' : 'Enter the day the form was signed.',
    answers: answered.length ? '' : 'Record at least one answer from the form.',
    file: fileProblem,
  }

  const submit = async () => {
    setTried(true)
    if (!row || !file || Object.values(problems).some(Boolean)) return
    setBusy(true)
    try {
      const form = { fileName: file.name, contentType: file.type, sizeBytes: file.size }
      const ticket = await privacyApi.paperForm(form)
      const put = await fetch(ticket.url, { method: 'PUT', headers: ticket.headers, body: file })
      if (!put.ok) throw new Error('upload')
      await privacyApi.recordPaper(
        {
          guardianId,
          signedOn,
          answers: answered.map((purpose) => ({
            purpose,
            granted: answers[purpose] === true,
            ...(isChildPurpose(purpose) ? { studentId: row.studentId } : {}),
          })),
          form: { uploadId: ticket.uploadId, ...form },
        },
        key,
      )
      toast.success('Paper consent recorded')
      onRecorded()
      onClose()
    } catch (e) {
      toast.error(message(e, 'The form could not be recorded. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SidePanel
      open={row !== null}
      onOpenChange={(open) => !open && onClose()}
      title="Record paper consent"
      description={row ? `${row.name} · ${row.admissionNo}` : undefined}
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={busy}>
            Record paper consent
          </Button>
        </>
      }
    >
      {row && (
        <div className="space-y-5">
          <Field id="paper-guardian" label="Guardian who signed" error={tried ? problems.guardian : ''}>
            <select
              id="paper-guardian"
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
          <Field id="paper-signed" label="Signed on" error={tried ? problems.signedOn : ''}>
            <Input id="paper-signed" type="date" value={signedOn} onChange={(e) => setSignedOn(e.target.value)} />
          </Field>
          <fieldset>
            <legend className="text-sm font-semibold text-ink2">Answers on the form</legend>
            <p className="text-xs text-ink3">Leave a line untouched if the form says nothing about it.</p>
            <ul className="mt-2 space-y-2">
              {purposes.map((purpose) => (
                <li key={purpose} className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line p-2.5">
                  <span className="text-sm font-semibold text-ink">{CONSENT_PURPOSE_LABEL[purpose]}</span>
                  <span className="flex gap-2" role="radiogroup" aria-label={CONSENT_PURPOSE_LABEL[purpose]}>
                    {([true, false] as const).map((value) => (
                      <Button
                        key={String(value)}
                        type="button"
                        size="sm"
                        role="radio"
                        aria-checked={answers[purpose] === value}
                        variant={answers[purpose] === value ? 'default' : 'outline'}
                        onClick={() => setAnswers((a) => ({ ...a, [purpose]: value }))}
                      >
                        {answers[purpose] === value ? '✓ ' : ''}
                        {value ? 'Agreed' : 'Did not agree'}
                      </Button>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
            {tried && problems.answers && <p className="mt-1 text-xs font-medium text-bad">{problems.answers}</p>}
          </fieldset>
          <Field id="paper-file" label="The signed form" hint="PDF, JPEG or PNG, up to 10 MB. It is kept as the record of this consent." error={tried ? problems.file : ''}>
            <input
              id="paper-file"
              type="file"
              accept={PAPER_FORM_TYPES.join(',')}
              className="text-sm text-ink2"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </Field>
        </div>
      )}
    </SidePanel>
  )
}

/** Who has answered what: each student's guardians and their answers, with search and a filter for gaps and refusals. */
export function ConsentsPanel() {
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<ConsentOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [paperFor, setPaperFor] = useState<StudentConsentRow | null>(null)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    let current = true
    const timer = window.setTimeout(() => {
      privacyApi
        .consents({ q: q.trim() || undefined, filter, page, pageSize: PAGE })
        .then((r) => {
          if (!current) return
          setData(r)
          setError(null)
        })
        .catch((e: unknown) => current && setError(message(e, 'The consents could not be loaded.')))
    }, 250)
    return () => {
      current = false
      window.clearTimeout(timer)
    }
  }, [q, filter, page, version])

  if (error && !data) {
    return <EmptyState title="The consents could not be loaded" description={error} action={{ label: 'Try again', onClick: () => setVersion((v) => v + 1) }} />
  }
  if (!data) return <Skeleton className="h-72 w-full" />

  const pages = Math.max(1, Math.ceil(data.total / data.pageSize))
  return (
    <div className="space-y-5">
      {data.notice.status === 'draft' && (
        <p className="rounded-card border border-warn bg-paper p-3 text-sm text-ink">
          <span className="font-bold">Draft: needs lawyer review.</span> Parents are shown notice version{' '}
          <span className="font-mono">{data.notice.version}</span>, written by the product team as a placeholder. A lawyer’s
          version replaces it before the school goes live.
        </p>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTileLight label="Students" value={formatNumber(data.summary.students)} module="stu" compact />
        <StatTileLight label="With an answer" value={formatNumber(data.summary.answered)} module="stu" compact />
        <StatTileLight label="Waiting for an answer" value={formatNumber(data.summary.waiting)} module="stu" compact />
        <StatTileLight label="Consents withdrawn" value={formatNumber(data.summary.withdrawn)} module="stu" compact />
      </div>
      <Panel
        title="Consent by student"
        description="A photograph of a child is shown only when at least one parent has agreed and no parent has said no; a paid message goes only to a parent who agreed to that channel. No answer counts as no. A parent answers in the app at sign-in, or on a paper form you record here."
      >
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="relative min-w-56 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink3" aria-hidden />
            <Input
              aria-label="Search by student name or admission number"
              placeholder="Search by student name or admission number"
              className="pl-9"
              value={q}
              onChange={(e) => {
                setQ(e.target.value)
                setPage(1)
              }}
            />
          </div>
          <div className="flex gap-1" role="group" aria-label="Show">
            {(
              [
                ['all', 'All'],
                ['waiting', 'No answer yet'],
                ['refused', 'Declined or withdrawn'],
              ] as const
            ).map(([value, label]) => (
              <Button
                key={value}
                size="sm"
                variant={filter === value ? 'default' : 'outline'}
                aria-pressed={filter === value}
                onClick={() => {
                  setFilter(value)
                  setPage(1)
                }}
              >
                {label}
              </Button>
            ))}
          </div>
        </div>
        {data.rows.length === 0 ? (
          <EmptyState
            compact
            title={q.trim() ? `No student matches “${q.trim()}”` : 'No student in this list'}
            description="Clear the search or choose All to see every student."
            action={{
              label: 'Clear filters',
              onClick: () => {
                setQ('')
                setFilter('all')
              },
            }}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="text-xs text-ink3">
                <tr className="border-b border-line">
                  <th className="py-2 pr-3 font-semibold">Student</th>
                  <th className="py-2 pr-3 font-semibold">Guardian and answers</th>
                  <th className="py-2 pr-3 font-semibold">In effect</th>
                  <th className="py-2 font-semibold">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row) => (
                  <tr key={row.studentId} className="border-b border-line align-top">
                    <td className="py-3 pr-3">
                      <p className="font-semibold text-ink">{row.name}</p>
                      <p className="text-xs text-ink3">
                        {row.admissionNo}
                        {row.section ? ` · ${row.section}` : ''}
                      </p>
                    </td>
                    <td className="py-3 pr-3">
                      <ul className="space-y-2">
                        {row.guardians.map((g) => (
                          <li key={g.guardianId}>
                            <p className="text-ink">
                              {g.name} <span className="text-xs text-ink3">({g.relation})</span>
                            </p>
                            <p className="mt-1 flex flex-wrap gap-1.5">
                              {data.purposes.map((purpose) => (
                                <ConsentPill key={purpose} purpose={purpose} state={g.consents[purpose]} />
                              ))}
                            </p>
                          </li>
                        ))}
                      </ul>
                    </td>
                    <td className="py-3 pr-3">
                      <p className="flex flex-col gap-1.5">
                        {data.purposes.filter(isChildPurpose).map((purpose) => (
                          <StatusPill key={purpose} size="sm" variant={row.allowed[purpose] ? 'good' : 'neutral'}>
                            {CONSENT_PURPOSE_LABEL[purpose]}: {row.allowed[purpose] ? 'on' : 'off'}
                          </StatusPill>
                        ))}
                      </p>
                    </td>
                    <td className="py-3 text-right">
                      <Button size="sm" variant="outline" onClick={() => setPaperFor(row)}>
                        <FilePlus2 />
                        Record paper consent
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {pages > 1 && (
          <div className="mt-3 flex items-center justify-between text-sm text-ink2">
            <span>
              Page {data.page} of {pages} · {formatNumber(data.total)} students
            </span>
            <span className="flex gap-2">
              <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </span>
          </div>
        )}
      </Panel>
      <PaperPanel row={paperFor} purposes={data.purposes} onClose={() => setPaperFor(null)} onRecorded={() => setVersion((v) => v + 1)} />
    </div>
  )
}
