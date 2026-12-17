import { useState } from 'react'
import { Link } from 'react-router-dom'
import type { ApiAllotment, ApiHostelLayout, ApiHostelRoom } from '@shared/hostel'
import { formatDate, parseISODate } from '@/lib/format'
import { useBedAllotments, useChargeStay } from '@/data/hostel/hooks'
import { allotErrorText, chargeDraft, checkCharge, findBed, placeText, stayChargeOffer, stayFeeView, type ChargeDraft } from '@/data/hostel/view'
import { feesToday } from '@/data/fees/counter-read'
import { Dialog, SidePanel, Skeleton, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { ChargeFields } from './ChargeFields'
import type { MoveTarget } from './MovePanel'
import type { VacateTarget } from './VacateDialog'

interface Props {
  layout: ApiHostelLayout
  /** The filled bed to show, or null (closed). */
  bedId: string | null
  canAllot: boolean
  /** hostel.fees.edit (admin, accountant): may charge a stay that was never charged. */
  canFees: boolean
  onMove: (target: MoveTarget) => void
  onVacate: (target: VacateTarget) => void
  onClose: () => void
}

const day = (iso: string) => formatDate(parseISODate(iso), { year: true })

/** A filled bed: who sleeps there since when, whether the hostel fee was charged, and Move, Vacate, Charge. */
export function BoarderPanel({ layout, bedId, canAllot, canFees, onMove, onVacate, onClose }: Props) {
  const place = bedId ? findBed(layout, bedId) : null
  const boarder = place?.bed.current ?? null
  return (
    <SidePanel
      open={Boolean(place && boarder)}
      onOpenChange={(o) => !o && onClose()}
      title={boarder ? boarder.name : 'Boarder'}
      description={place ? placeText(place) : undefined}
    >
      {place && boarder && (
        <BoarderBody
          key={boarder.allotmentId}
          layout={layout}
          bedId={place.bed.id}
          canAllot={canAllot}
          canFees={canFees}
          onMove={onMove}
          onVacate={onVacate}
        />
      )}
    </SidePanel>
  )
}

function BoarderBody({ layout, bedId, canAllot, canFees, onMove, onVacate }: Omit<Props, 'bedId' | 'onClose'> & { bedId: string }) {
  const place = findBed(layout, bedId)!
  const boarder = place.bed.current!
  const history = useBedAllotments(bedId)
  const [charging, setCharging] = useState(false)
  const stays = history.data?.allotments ?? []
  const current = stays.find((a) => a.id === boarder.allotmentId) ?? null
  const earlier = stays.filter((a) => a.to !== null)

  return (
    <div className="space-y-5">
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div>
          <dt className="text-xs font-semibold text-ink3">Student</dt>
          <dd>
            <Link to={`/admin/students/${boarder.studentId}`} className="font-semibold text-stu underline-offset-2 hover:underline">
              {boarder.name}
            </Link>
            {boarder.classLabel && <span className="text-ink3"> · {boarder.classLabel}</span>}
          </dd>
        </div>
        <div>
          <dt className="text-xs font-semibold text-ink3">In this bed since</dt>
          <dd className="text-ink">{current ? day(current.from) : history.isPending ? '…' : '—'}</dd>
        </div>
      </dl>

      {history.isPending ? (
        <Skeleton className="h-10 w-full" />
      ) : history.isError ? (
        <p role="alert" className="text-sm text-bad">
          The stay did not load. <button type="button" className="font-semibold underline" onClick={() => void history.refetch()}>Try again</button>
        </p>
      ) : (
        current && <FeeLine stay={current} canFees={canFees} onCharge={() => setCharging(true)} />
      )}

      {canAllot && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => onMove({ allotmentId: boarder.allotmentId, bedId, name: boarder.name, fee: current?.fee })}>Move</Button>
          <Button
            variant="outline"
            onClick={() => onVacate({ allotmentId: boarder.allotmentId, name: boarder.name, bedLabel: place.bed.label, from: current?.from ?? null })}
          >
            Vacate bed
          </Button>
        </div>
      )}

      {earlier.length > 0 && (
        <section aria-labelledby="bed-history-h">
          <h3 id="bed-history-h" className="mb-2 text-sm font-bold text-ink">Earlier in this bed</h3>
          <ul className="divide-y divide-line rounded-control border border-line text-sm">
            {earlier.map((a) => (
              <li key={a.id} className="flex flex-wrap justify-between gap-2 px-3 py-2">
                <span className="font-semibold text-ink">{a.studentName}</span>
                <span className="text-ink3 tabular-nums">
                  {day(a.from)} to {day(a.to!)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {current && (
        <StayChargeDialog
          open={charging}
          onClose={() => setCharging(false)}
          stay={current}
          offeredRoom={place.room}
        />
      )}
    </div>
  )
}

/** The stay's hostel fee as the server reads it; "Charge hostel fee" only when none is on the account. */
function FeeLine({ stay, canFees, onCharge }: { stay: ApiAllotment; canFees: boolean; onCharge: () => void }) {
  // A school-wide reader always gets `fee`; without it, say only whether this stay was charged.
  const view = stay.fee
    ? stayFeeView(stay.fee)
    : { pill: { variant: stay.charged ? ('good' as const) : ('neutral' as const), label: stay.charged ? 'Charged' : 'Not charged' }, text: '', canCharge: false }
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line px-3 py-2.5">
      <p className="flex items-center gap-2 text-sm text-ink2">
        <StatusPill variant={view.pill.variant} size="sm">
          {view.pill.label}
        </StatusPill>
        {view.text}
      </p>
      {canFees && view.canCharge && (
        <Button size="sm" variant="outline" onClick={onCharge}>
          Charge hostel fee
        </Button>
      )}
    </div>
  )
}

/** Charge the hostel fee of a current stay never charged (the accountant or the admin). */
function StayChargeDialog({ open, onClose, stay, offeredRoom }: { open: boolean; onClose: () => void; stay: ApiAllotment; offeredRoom: Pick<ApiHostelRoom, 'category'> }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title="Charge hostel fee" description={`${stay.studentName}, on this year's fee account.`}>
      {open && <StayChargeForm stay={stay} room={offeredRoom} onDone={onClose} />}
    </Dialog>
  )
}

function StayChargeForm({ stay, room, onDone }: { stay: ApiAllotment; room: Pick<ApiHostelRoom, 'category'>; onDone: () => void }) {
  const charge = useChargeStay()
  const today = feesToday()
  // The server's offer: the room's category this year (resolved by name, as stay-charge checks it); 0 for a stay waived
  // as charged on last year's account.
  const { offeredPaise: offered, note } = stayChargeOffer(stay.fee, room)
  const [draft, setDraft] = useState<ChargeDraft | null>(null)
  const value = draft ?? chargeDraft(offered, today)
  const check = checkCharge(offered, value, 1)
  const [showErrors, setShowErrors] = useState(false)
  const [error, setError] = useState<string | null>(null)

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault()
        setShowErrors(true)
        if (!check.body) return
        setError(null)
        charge.mutate(
          { id: stay.id, body: check.body },
          {
            onSuccess: () => {
              toast.success('Hostel fee charged', { description: stay.studentName })
              onDone()
            },
            onError: (e) => setError(allotErrorText(e)),
          },
        )
      }}
    >
      <ChargeFields id="sc" offeredPaise={offered} offerLabel="The room's yearly hostel fee" note={note} value={value} onChange={setDraft} check={check} showErrors={showErrors} />
      {error && (
        <p role="alert" className="rounded-control bg-bad/10 px-3 py-2 text-sm text-bad">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={charge.isPending}>Charge hostel fee</Button>
      </div>
    </form>
  )
}
