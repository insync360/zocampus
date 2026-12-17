import { useState } from 'react'
import { ROLLCALL_NOTE_MAX, ROLLCALL_REASON_MAX, SENT_MARKS, type ApiRollcall, type ApiRollcallBoarder, type SentMark } from '@shared/hostel-rollcall'
import { LoadGate } from '@/data/LoadGate'
import { fromQuery } from '@/data/loader'
import { useCorrectRollcall, useRollcallRegister } from '@/data/hostel/rollcall-hooks'
import { istDateTime, markLabel, markVariant, markWord } from '@/data/hostel/rollcall-view'
import { hostelErrorText } from '@/data/hostel/view'
import { formatDate, parseISODate } from '@/lib/format'
import { EmptyState, SidePanel, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'

interface Props {
  buildingId: string | null
  night: string
  /** The admin (hostel.rollcall.correct): Correct marks, with a reason. */
  canCorrect: boolean
  onClose: () => void
}

/** One building's register for a night: every boarder's mark by floor, the corrections, and the admin's Correct. */
export function RollcallRegisterPanel({ buildingId, night, canCorrect, onClose }: Props) {
  const query = useRollcallRegister(buildingId, night)
  const [correcting, setCorrecting] = useState(false)
  const close = () => {
    setCorrecting(false)
    onClose()
  }
  const r = query.data
  return (
    <SidePanel
      open={buildingId !== null}
      onOpenChange={(o) => !o && close()}
      size="wide"
      title={r ? `${r.buildingName}: roll call` : 'Roll call'}
      description={`Night of ${formatDate(parseISODate(night), { year: true })}`}
    >
      <LoadGate loader={fromQuery(query)}>
        {r &&
          (correcting ? (
            <CorrectForm key={`${r.buildingId}-${r.night}`} rollcall={r} onDone={() => setCorrecting(false)} />
          ) : (
            <RollcallRegister rollcall={r} canCorrect={canCorrect} onCorrect={() => setCorrecting(true)} />
          ))}
      </LoadGate>
    </SidePanel>
  )
}

export function RollcallRegister({ rollcall: r, canCorrect, onCorrect }: { rollcall: ApiRollcall; canCorrect: boolean; onCorrect: () => void }) {
  const boarders = r.floors.flatMap((f) => f.boarders)
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2 text-sm text-ink2">
        <StatusPill variant={r.status === 'submitted' ? 'good' : r.status === 'open' ? 'warn' : 'neutral'}>
          {r.status === 'submitted' ? 'Sent' : r.status === 'open' ? 'Started, not sent' : 'Not taken'}
        </StatusPill>
        {r.corrected && <StatusPill variant="warn">Corrected</StatusPill>}
        {r.submittedAt && (
          <span>
            {r.submittedByName ? `${r.submittedByName}, ` : ''}
            {istDateTime(r.submittedAt)}
          </span>
        )}
        {canCorrect && boarders.length > 0 && (
          <Button className="ml-auto" variant="outline" onClick={onCorrect}>
            Correct marks
          </Button>
        )}
      </div>
      {boarders.length === 0 ? (
        <EmptyState compact module="hos" title="No boarders that night" description="Allot beds on the Boarders tab. Boarders show here from the night they move in." />
      ) : (
        r.floors.map((f) => (
          <section key={f.floorId} aria-label={f.name}>
            <h3 className="mb-2 text-sm font-semibold text-ink">{f.name}</h3>
            <ul className="divide-y divide-line rounded-card ring-1 ring-line">
              {f.boarders.map((b) => (
                <li key={b.studentId} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-ink">{b.name}</p>
                    <p className="text-xs text-ink3">
                      {b.classLabel ? `${b.classLabel} · ` : ''}room {b.roomNumber}, bed {b.bedLabel}
                      {b.note ? ` · ${b.note}` : ''}
                    </p>
                  </div>
                  {b.syncedLate && (
                    <StatusPill size="sm" variant="neutral">
                      Synced late
                    </StatusPill>
                  )}
                  <StatusPill size="sm" variant={markVariant(b)}>
                    {markLabel(b)}
                  </StatusPill>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
      <History rollcall={r} />
    </div>
  )
}

function History({ rollcall: r }: { rollcall: ApiRollcall }) {
  const list = r.corrections ?? []
  if (list.length === 0) return null
  return (
    <section aria-label="Corrections">
      <h3 className="mb-2 text-sm font-semibold text-ink">Corrections</h3>
      <ul className="space-y-2">
        {list.map((c, i) => (
          <li key={`${c.studentId}-${c.correctedAt}-${i}`} className="rounded-control bg-paper2 px-3 py-2 text-sm">
            <p className="text-ink">
              <span className="font-semibold">{c.name}</span>: {markWord(c.beforeMark)} → {markWord(c.afterMark)}
            </p>
            <p className="text-xs text-ink3">
              {c.reason} · {c.correctedByName}, {istDateTime(c.correctedAt)}
            </p>
          </li>
        ))}
      </ul>
    </section>
  )
}

const SENT_LABEL: Record<SentMark, string> = { present: 'Present', absent: 'Absent', away_permitted: 'Away with permission' }

type Choice = { mark: SentMark; note: string }
const pickOf = (b: ApiRollcallBoarder): Choice | null =>
  b.mark && b.mark !== 'on_leave' ? { mark: b.mark, note: b.note ?? '' } : null

/** The admin's correction: change any boarders' marks, give a reason; one correction row per boarder changed. */
function CorrectForm({ rollcall: r, onDone }: { rollcall: ApiRollcall; onDone: () => void }) {
  const correct = useCorrectRollcall()
  const boarders = r.floors.flatMap((f) => f.boarders)
  const [picks, setPicks] = useState<Record<string, Choice>>({})
  const [reason, setReason] = useState('')
  const [tried, setTried] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const changed = boarders.filter((b) => {
    const p = picks[b.studentId]
    const was = pickOf(b)
    return p && (!was || was.mark !== p.mark || (p.mark === 'away_permitted' && was.note !== p.note.trim()))
  })
  const noteMissing = changed.some((b) => picks[b.studentId]!.mark === 'away_permitted' && !picks[b.studentId]!.note.trim())
  const reasonMissing = !reason.trim()

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault()
        setTried(true)
        if (changed.length === 0 || noteMissing || reasonMissing) return
        setError(null)
        const marks = changed.map((b) => {
          const p = picks[b.studentId]!
          return { studentId: b.studentId, mark: p.mark, ...(p.mark === 'away_permitted' ? { note: p.note.trim() } : {}) }
        })
        correct.mutate(
          { buildingId: r.buildingId, night: r.night, body: { marks, reason: reason.trim() } },
          {
            onSuccess: () => {
              toast.success('Correction saved', { description: `${marks.length} ${marks.length === 1 ? 'boarder' : 'boarders'} changed` })
              onDone()
            },
            onError: (e) => setError(hostelErrorText(e)),
          },
        )
      }}
    >
      <p className="text-sm text-ink2">Change the marks that are wrong. Parents of a boarder newly marked absent are told. Every change is kept with your reason.</p>
      <ul className="divide-y divide-line rounded-card ring-1 ring-line">
        {boarders.map((b) => {
          const p = picks[b.studentId] ?? pickOf(b)
          const id = `rc-fix-${b.studentId}`
          return (
            <li key={b.studentId} className="space-y-2 px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <Label htmlFor={id} className="truncate text-sm font-semibold text-ink">
                    {b.name}
                  </Label>
                  <p className="text-xs text-ink3">
                    Room {b.roomNumber}, bed {b.bedLabel} · now {markLabel(b)}
                  </p>
                </div>
                <Select value={p?.mark ?? ''} onValueChange={(v) => setPicks((all) => ({ ...all, [b.studentId]: { mark: v as SentMark, note: p?.note ?? '' } }))}>
                  <SelectTrigger id={id} className="w-52 bg-paper">
                    <SelectValue placeholder="Not marked" />
                  </SelectTrigger>
                  <SelectContent>
                    {SENT_MARKS.map((m) => (
                      <SelectItem key={m} value={m}>
                        {SENT_LABEL[m]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {p?.mark === 'away_permitted' && (
                <Input
                  aria-label={`Why ${b.name} is away`}
                  placeholder="Why they are away"
                  maxLength={ROLLCALL_NOTE_MAX}
                  value={p.note}
                  onChange={(e) => setPicks((all) => ({ ...all, [b.studentId]: { mark: 'away_permitted', note: e.target.value } }))}
                  aria-invalid={tried && !p.note.trim()}
                />
              )}
              {b.onLeave && <p className="text-xs text-ink3">On approved leave that night: absent or away is kept as On leave.</p>}
            </li>
          )
        })}
      </ul>
      <div className="space-y-1.5">
        <Label htmlFor="rc-reason" className="text-ink2">
          Reason
        </Label>
        <Textarea
          id="rc-reason"
          rows={2}
          maxLength={ROLLCALL_REASON_MAX}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          aria-invalid={tried && reasonMissing}
          aria-describedby={tried && reasonMissing ? 'rc-reason-err' : undefined}
        />
        {tried && reasonMissing && (
          <p id="rc-reason-err" className="text-xs text-bad">
            Give a reason for the correction.
          </p>
        )}
      </div>
      {tried && changed.length === 0 && <p className="text-xs text-bad">Change at least one mark first.</p>}
      {tried && noteMissing && <p className="text-xs text-bad">Say why each boarder is away with permission.</p>}
      {error && (
        <p role="alert" className="rounded-control bg-bad/10 px-3 py-2 text-sm text-bad">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={correct.isPending}>
          Save correction{changed.length ? ` (${changed.length})` : ''}
        </Button>
      </div>
    </form>
  )
}
