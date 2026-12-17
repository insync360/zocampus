import { useState, type FormEvent } from 'react'
import type { ApiHostelLayout, ApiStayFee } from '@shared/hostel'
import {
  allotErrorText,
  allotOffer,
  chargeDraft,
  checkCharge,
  findBed,
  moveByDifference,
  moveOffer,
  moveTargets,
  placeText,
  waitingForAccount,
  WAITING_TEXT,
  type ChargeDraft,
} from '@/data/hostel/view'
import { useMove } from '@/data/hostel/hooks'
import { feesToday } from '@/data/fees/counter-read'
import { SidePanel, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ChargeFields } from './ChargeFields'

/** The boarder to move: their current allotment and bed. */
export interface MoveTarget {
  allotmentId: string
  bedId: string
  name: string
  /** The stay's hostel fee as the server reads it (the offer follows it); undefined while it loads. */
  fee?: ApiStayFee
}

/** Move a boarder to another free bed from today. A dearer room's difference is offered as the hostel fee. */
export function MovePanel({ layout, target, onClose }: { layout: ApiHostelLayout; target: MoveTarget | null; onClose: () => void }) {
  return (
    <SidePanel
      open={target !== null}
      onOpenChange={(o) => !o && onClose()}
      title={target ? `Move ${target.name}` : 'Move boarder'}
      description="To another free bed from today. The old bed is freed today."
    >
      {target && <MoveForm key={target.allotmentId} layout={layout} target={target} today={feesToday()} onDone={onClose} />}
    </SidePanel>
  )
}

function MoveForm({ layout, target, today, onDone }: { layout: ApiHostelLayout; target: MoveTarget; today: string; onDone: () => void }) {
  const move = useMove()
  const from = findBed(layout, target.bedId)
  const options = moveTargets(layout, target.bedId)
  const [bedId, setBedId] = useState('')
  const to = options.find((o) => o.bed.id === bedId) ?? null
  // The server's offer: the rooms' categories this year (resolved by name, as the API charges it), and whether the
  // stay holds this year's fee (the difference) or none (the new room in full).
  const byDifference = moveByDifference(target.fee)
  const offered = from && to ? moveOffer(from.room, to.room, target.fee) : 0
  const [draft, setDraft] = useState<{ bedId: string; value: ChargeDraft }>({ bedId: '', value: chargeDraft(0, today) })
  const value = draft.bedId === bedId ? draft.value : chargeDraft(offered, today)
  const check = checkCharge(offered, value)
  const [showErrors, setShowErrors] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A cheaper room: nothing is refunded; the accountant sees a note on the account.
  const was = from ? allotOffer(from.room) : null
  const now = to ? allotOffer(to.room) : null
  const cheaper = byDifference && was !== null && now !== null && now < was

  function submit(ev: FormEvent) {
    ev.preventDefault()
    setShowErrors(true)
    if (!to) return
    // A dearer room sends the fee fields; otherwise nothing is charged (no charge needs no reason when 0 is offered).
    if (offered > 0 && !check.body) return
    const charge = offered > 0 ? check.body! : undefined
    setError(null)
    move.mutate(
      { id: target.allotmentId, body: { bedId: to.bed.id, ...(charge ? { charge } : {}) } },
      {
        onSuccess: (allotment) => {
          toast.success('Boarder moved', {
            description: charge && waitingForAccount(allotment, charge.amountPaise) ? WAITING_TEXT : `${target.name} · ${placeText(to)}`,
          })
          onDone()
        },
        onError: (e) => setError(allotErrorText(e)),
      },
    )
  }

  return (
    <form className="space-y-5" onSubmit={submit} noValidate>
      {from && (
        <p className="rounded-control bg-paper2 px-3 py-2.5 text-sm text-ink">
          <span className="font-semibold">Now in:</span> {placeText(from)}
        </p>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="mv-bed" className="text-ink2">
          Move to
        </Label>
        {options.length === 0 ? (
          <p className="text-sm text-ink3">No free beds to move to. Free a bed, or add rooms in the layout designer.</p>
        ) : (
          <Select value={bedId} onValueChange={setBedId}>
            <SelectTrigger id="mv-bed" className="w-full bg-paper" aria-invalid={showErrors && !to}>
              <SelectValue placeholder="Choose a free bed" />
            </SelectTrigger>
            <SelectContent>
              {options.map((o) => (
                <SelectItem key={o.bed.id} value={o.bed.id}>
                  {placeText(o)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {showErrors && !to && options.length > 0 && <p className="text-xs text-bad">Choose a bed.</p>}
      </div>
      {to &&
        (offered > 0 ? (
          <ChargeFields
            id="mv"
            offeredPaise={offered}
            offerLabel={byDifference ? "The dearer room's difference for the year" : "The new room's yearly hostel fee (none is on the account yet)"}
            value={value}
            onChange={(next) => setDraft({ bedId, value: next })}
            check={check}
            showErrors={showErrors}
          />
        ) : (
          <p className="rounded-control border border-line px-3 py-2.5 text-sm text-ink2">
            {cheaper
              ? 'The new room costs less. Nothing is refunded: the accountant sees a note on the fee account to consider a concession.'
              : 'No hostel fee to add: the new room costs the same, or a room has no fee category.'}
          </p>
        ))}
      {error && (
        <p role="alert" className="rounded-control bg-bad/10 px-3 py-2 text-sm text-bad">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={move.isPending || options.length === 0}>
          Move boarder
        </Button>
      </div>
    </form>
  )
}
