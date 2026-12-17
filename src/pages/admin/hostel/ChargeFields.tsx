import { CHARGE_REASON_MAX } from '@shared/hostel'
import { formatRupeesFromPaise } from '@/lib/format'
import type { ChargeCheck, ChargeDraft } from '@/data/hostel/view'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

interface Props {
  /** Prefix for the inputs' ids (one form per panel). */
  id: string
  /** What the website offers: the room's category amount, a move's difference, or null (no category). */
  offeredPaise: number | null
  /** What the offer is, in words: "Room category amount", "Difference to the dearer room". */
  offerLabel: string
  /** Said instead of the offer when the offer is 0 for a reason (this year's hostel fee is on the account already). */
  note?: string | null
  value: ChargeDraft
  onChange: (next: ChargeDraft) => void
  check: ChargeCheck
  /** Show the field errors (after a first try to submit). */
  showErrors: boolean
}

/**
 * The hostel fee on an allotment, a move or a stay: the amount (pre-filled with the offer), the due date (15 days from
 * today), and a reason, shown as soon as the amount differs from the offer (the server refuses without one).
 */
export function ChargeFields({ id, offeredPaise, offerLabel, note, value, onChange, check, showErrors }: Props) {
  const err = showErrors ? check.errors : {}
  return (
    <fieldset className="space-y-3 rounded-control border border-line px-4 py-3.5">
      <legend className="px-1 text-sm font-bold text-ink">Hostel fee</legend>
      <p className="text-sm text-ink2">
        {note ? (
          `${note} Charging more needs a reason.`
        ) : offeredPaise === null ? (
          'This room has no fee category, so nothing is offered. Pick a category on the room, or charge an amount with a reason.'
        ) : (
          <>
            {offerLabel}: <span className="font-semibold text-ink tabular-nums">{formatRupeesFromPaise(offeredPaise)}</span>
          </>
        )}
      </p>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-amount`} className="text-ink2">
            Amount (₹)
          </Label>
          <Input
            id={`${id}-amount`}
            inputMode="decimal"
            value={value.amount}
            onChange={(e) => onChange({ ...value, amount: e.target.value })}
            aria-invalid={Boolean(err.amount)}
            aria-describedby={err.amount ? `${id}-amount-err` : undefined}
          />
          {err.amount && (
            <p id={`${id}-amount-err`} className="text-xs text-bad">
              {err.amount}
            </p>
          )}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-due`} className="text-ink2">
            Due on
          </Label>
          <Input
            id={`${id}-due`}
            type="date"
            value={value.dueOn}
            onChange={(e) => onChange({ ...value, dueOn: e.target.value })}
            aria-invalid={Boolean(err.dueOn)}
            aria-describedby={err.dueOn ? `${id}-due-err` : undefined}
          />
          {err.dueOn && (
            <p id={`${id}-due-err`} className="text-xs text-bad">
              {err.dueOn}
            </p>
          )}
        </div>
      </div>
      {check.needsReason && (
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-reason`} className="text-ink2">
            Reason for this amount
          </Label>
          <Textarea
            id={`${id}-reason`}
            rows={2}
            maxLength={CHARGE_REASON_MAX}
            placeholder="For example: staff ward, joins mid-year"
            value={value.reason}
            onChange={(e) => onChange({ ...value, reason: e.target.value })}
            aria-invalid={Boolean(err.reason)}
            aria-describedby={err.reason ? `${id}-reason-err` : undefined}
          />
          {err.reason && (
            <p id={`${id}-reason-err`} className="text-xs text-bad">
              {err.reason}
            </p>
          )}
        </div>
      )}
    </fieldset>
  )
}
