import { useCallback, useEffect, useState } from 'react'
import { CircleAlert, CircleCheck, Circle, PartyPopper, Rocket } from 'lucide-react'
import { HANDOVER_ITEM_HINT, HANDOVER_ITEM_LABEL, type HandoverView } from '@shared/handover'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { handoverApi } from '@/lib/handoverApi'
import { refreshSchoolStatus, useSchoolStatus } from '@/lib/schoolStatus'
import { formatDate, parseISODate } from '@/lib/format'
import { cn } from '@/lib/utils'
import { Dialog, EmptyState, Skeleton, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

/** The IST calendar day of an instant ("2026-10-02T20:00:00Z" → "2026-10-03"). */
const istDay = (iso: string) => new Date(Date.parse(iso) + 5.5 * 3600_000).toISOString().slice(0, 10)

/**
 * Prompt 11 (PLAT-6): the handover, for a signed-in admin or principal. The School OS team ticks the go-live checklist;
 * then the school's admin signs off here, which records the date and the signer, makes the school live and starts
 * billing. Only the admin can sign (the API and the database check it); the principal sees the checklist.
 */
export function HandoverSignOff() {
  const status = useSchoolStatus()
  const [view, setView] = useState<HandoverView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)

  const load = useCallback(() => {
    setError(null)
    handoverApi
      .view()
      .then(setView)
      .catch((e: unknown) => setError(e instanceof ApiError ? e.message : 'Could not load the handover.'))
  }, [])
  useEffect(load, [load])

  if (error) return <EmptyState icon={CircleAlert} title="Could not load the handover" description={error} action={{ label: 'Try again', onClick: load }} />
  if (!view) return <Skeleton className="h-72 w-full" />

  if (view.signedAt) {
    return (
      <section className="rounded-panel border border-line bg-paper px-6 py-10 text-center" aria-labelledby="handover-done">
        <span className="mx-auto flex size-14 items-center justify-center rounded-full bg-good/10" aria-hidden>
          <PartyPopper className="size-7 text-good" />
        </span>
        <h2 id="handover-done" className="mt-4 text-2xl font-extrabold text-ink">
          {status?.name ?? 'The school'} is live
        </h2>
        <p className="mx-auto mt-2 max-w-xl text-sm text-ink2">
          Handover signed {view.signedBy?.name ? `by ${view.signedBy.name} ` : ''}on {formatDate(parseISODate(istDay(view.signedAt)), { year: true })}. Billing starts{' '}
          {view.billingStartsOn ? formatDate(parseISODate(view.billingStartsOn), { year: true }) : 'on the handover date'}.
        </p>
      </section>
    )
  }

  const ticked = view.items.filter((i) => i.ticked).length
  const canSign = view.problems.length === 0
  return (
    <section className="rounded-card border border-line bg-paper p-5" aria-labelledby="handover-title">
      <h2 id="handover-title" className="text-lg font-bold text-ink">
        Handover
      </h2>
      <p className="mt-0.5 text-sm text-ink2">
        The School OS team ticks each item with you ({ticked} of {view.items.length} done). Then the school's admin signs off, and the school goes live with real messages and real payments.
      </p>
      <ul className="mt-4 flex flex-col divide-y divide-line" aria-label="Go-live checklist">
        {view.items.map((item) => (
          <li key={item.item} data-item={item.item} className="flex items-start gap-3 py-3">
            {item.ticked ? <CircleCheck className="mt-0.5 size-5 shrink-0 text-good" aria-hidden /> : <Circle className="mt-0.5 size-5 shrink-0 text-ink3" aria-hidden />}
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-ink">
                {HANDOVER_ITEM_LABEL[item.item]} <span className="sr-only">({item.ticked ? 'done' : 'not yet'})</span>
              </p>
              <p className="text-sm text-ink2">{item.note ?? HANDOVER_ITEM_HINT[item.item]}</p>
            </div>
            {item.tickedAt && <span className="shrink-0 text-xs text-ink3">{formatDate(parseISODate(istDay(item.tickedAt)))}</span>}
          </li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
        {!canSign && (
          <p className="mr-auto text-sm text-ink2" data-testid="handover-problems">
            {view.problems.join(' ')}
          </p>
        )}
        <Button disabled={!canSign} onClick={() => setOpen(true)}>
          <Rocket />
          Sign off and go live
        </Button>
      </div>
      <SignOffDialog
        open={open}
        onOpenChange={setOpen}
        schoolName={status?.name ?? ''}
        onSigned={() => {
          load()
          void refreshSchoolStatus()
        }}
      />
    </section>
  )
}

function SignOffDialog({ open, onOpenChange, schoolName, onSigned }: { open: boolean; onOpenChange: (open: boolean) => void; schoolName: string; onSigned: () => void }) {
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  // One key per dialog opening, so a retry after a network error can't sign twice.
  const [key, setKey] = useState(newIdempotencyKey)
  useEffect(() => {
    if (open) {
      setTyped('')
      setProblem(null)
      setKey(newIdempotencyKey())
    }
  }, [open])
  const matches = typed.trim().toLowerCase() === schoolName.trim().toLowerCase() && schoolName !== ''

  async function sign() {
    setBusy(true)
    setProblem(null)
    try {
      await handoverApi.signOff(typed, key)
      toast.success('Signed off: the school is live')
      onOpenChange(false)
      onSigned()
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Could not sign off. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Sign off and go live"
      description="You confirm the school's data is right and it is ready for real messages and real payments. Your name and today's date are recorded, and billing starts today."
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!matches || busy} onClick={() => void sign()}>
            <Rocket />
            Sign off and go live
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <Label htmlFor="handover-confirm">Type the school's name to confirm</Label>
        <Input id="handover-confirm" value={typed} placeholder={schoolName} autoComplete="off" onChange={(e) => setTyped(e.target.value)} aria-invalid={problem ? true : undefined} />
        {problem && <p className={cn('text-sm text-bad')}>{problem}</p>}
      </div>
    </Dialog>
  )
}
