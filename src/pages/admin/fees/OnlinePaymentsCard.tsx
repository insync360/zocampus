import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { GATEWAY_LIMITS, MISMATCH_LABEL, POSTABLE_KINDS, type ApiGatewayMismatch, type GatewayProvider } from '@shared/fee-online'
import { formatDateTime, formatINR } from '@/lib/format'
import { newIdempotencyKey } from '@/lib/api'
import { useCan } from '@/lib/permissions'
import { useDataSource } from '@/data/source'
import { actionErrorMessage } from '@/data/people/actions'
import { feesToday, istDateTime } from '@/data/fees/counter-read'
import { toRupees } from '@/data/fees/normalize'
import { useGatewayOfficeActions, useReconciliationLoader } from '@/data/fees/online'
import { Dialog, EmptyState, MoneyText, SectionCard, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

export const GATEWAY_NAME: Record<GatewayProvider, string> = {
  razorpay: 'Razorpay',
  simulated: 'Simulated gateway (no real money)',
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

type Resolving = { mismatch: ApiGatewayMismatch; action: 'post' | 'dismiss'; note: string; key: string; touched: boolean; failed?: string }

/**
 * Day-end's "Online payments" (Prompt 19, API sessions): the school's gateway and mode, "Reconcile now", and the
 * payments the gateway reports that don't match what the school recorded. A held payment is never on the account
 * until someone with Finance approve posts it, with a note; anything else is looked at and dismissed, with a note.
 * It loads beside the tab (never holding it); a role without Finance view sees nothing.
 */
export function OnlinePaymentsCard() {
  const source = useDataSource()
  const { data } = useReconciliationLoader()
  const { reconcileNow, resolveMismatch } = useGatewayOfficeActions()
  const canReconcile = useCan('finance.edit')
  const canResolve = useCan('finance.approve')
  const [running, setRunning] = useState(false)
  const [resolving, setResolving] = useState<Resolving | null>(null)
  const [saving, setSaving] = useState(false)

  if (source !== 'api' || !data) return null
  const { config, mismatches, runs } = data
  // Nothing to show for a school with no gateway and no history.
  if (!config.enabled && mismatches.length === 0 && runs.length === 0) return null

  const open = mismatches.filter((m) => !m.resolution)
  const resolvedCount = mismatches.length - open.length
  const lastRun = runs[0]
  const today = feesToday()
  const when = (iso: string) => formatDateTime(istDateTime(iso), today)

  async function reconcile() {
    if (running) return
    setRunning(true)
    try {
      const run = await reconcileNow()
      if (run.status === 'failed') {
        toast.error('Could not reconcile', { description: run.error ?? 'The gateway could not be reached. Try again.' })
      } else {
        toast.success('Reconciled', {
          description: `${plural(run.recovered, 'payment', 'payments')} recovered · ${run.held} held · ${plural(run.mismatches, 'mismatch', 'mismatches')}`,
        })
      }
    } catch (error) {
      toast.error('Could not reconcile', { description: actionErrorMessage(error) })
    } finally {
      setRunning(false)
    }
  }

  const noteError =
    resolving && resolving.note.trim().length < GATEWAY_LIMITS.minNote ? `Write a note of at least ${GATEWAY_LIMITS.minNote} characters.` : ''
  const shownError = resolving?.touched ? noteError || resolving.failed || '' : ''
  const posting = resolving?.action === 'post'

  async function confirmResolve() {
    if (!resolving || saving) return
    setResolving({ ...resolving, touched: true, failed: undefined })
    if (noteError) return
    setSaving(true)
    try {
      const result = await resolveMismatch(resolving.mismatch.id, resolving.action, resolving.note, resolving.key)
      if (resolving.action === 'post') {
        toast.success('Payment posted', { description: result.receipt?.receiptNo ?? result.mismatch.receiptNo ?? resolving.mismatch.student.name })
      } else {
        toast.success('Mismatch dismissed', { description: resolving.mismatch.student.name })
      }
      setResolving(null)
    } catch (error) {
      setResolving((r) => (r ? { ...r, touched: true, failed: actionErrorMessage(error) } : r))
      toast.error(resolving.action === 'post' ? 'Could not post the payment' : 'Could not dismiss the mismatch', {
        description: actionErrorMessage(error),
      })
    } finally {
      setSaving(false)
    }
  }

  const start = (mismatch: ApiGatewayMismatch, action: 'post' | 'dismiss') =>
    setResolving({ mismatch, action, note: '', key: newIdempotencyKey(), touched: false })

  return (
    <SectionCard
      title="Online payments"
      aside={open.length ? `${open.length} to check` : undefined}
      action={
        canReconcile ? (
          <Button variant="outline" size="sm" disabled={running} onClick={() => void reconcile()}>
            <RefreshCw className={running ? 'animate-spin' : undefined} />
            {running ? 'Reconciling…' : 'Reconcile now'}
          </Button>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-3 p-5 text-sm">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="font-semibold text-ink">{config.provider ? GATEWAY_NAME[config.provider] : 'No gateway connected'}</span>
          {config.enabled ? (
            <StatusPill variant={config.mode === 'live' ? 'good' : 'warn'} size="sm">
              {config.mode === 'live' ? 'Live' : 'Test mode'}
            </StatusPill>
          ) : (
            <StatusPill variant="neutral" size="sm">
              Switched off
            </StatusPill>
          )}
        </div>
        <p className="text-xs text-ink3">
          {lastRun ? (
            <>
              Last reconciled {when(lastRun.ranAt)} by {lastRun.triggeredBy === 'job' ? 'the scheduled job' : lastRun.runByName}
              {lastRun.status === 'failed' && <span className="font-semibold text-bad"> · failed{lastRun.error ? `: ${lastRun.error}` : ''}</span>}
            </>
          ) : (
            'Not reconciled yet'
          )}
        </p>
      </div>

      {open.length === 0 ? (
        <div className="border-t border-line">
          <EmptyState
            compact
            module="fin"
            title="Nothing to check"
            description="Online payments match the gateway."
            action={canReconcile ? { label: 'Reconcile now', onClick: () => void reconcile() } : undefined}
          />
        </div>
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {open.map((m) => (
            <li key={m.id} className="flex flex-col gap-2 px-5 py-4 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <p className="font-bold text-ink">
                  {m.student.name}
                  <span className="font-normal text-ink3">
                    {m.student.sectionLabel ? ` · ${m.student.sectionLabel}` : ''} · {m.student.admissionNo}
                  </span>
                </p>
                <StatusPill variant={m.held ? 'bad' : 'warn'} size="sm">
                  {m.held ? 'Held · not on the account' : 'To check'}
                </StatusPill>
              </div>
              <p className="font-medium text-ink2">{MISMATCH_LABEL[m.kind]}</p>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
                <div>
                  <dt className="text-ink3">Gateway</dt>
                  <dd>{m.gatewayAmountPaise === null ? <span className="text-ink3">Not listed</span> : <MoneyText amount={toRupees(m.gatewayAmountPaise)} />}</dd>
                </div>
                <div>
                  <dt className="text-ink3">Expected</dt>
                  <dd>{m.expectedAmountPaise === null ? <span className="text-ink3">—</span> : <MoneyText amount={toRupees(m.expectedAmountPaise)} />}</dd>
                </div>
              </dl>
              {m.detail && <p className="text-xs text-ink2">{m.detail}</p>}
              <p className="text-xs text-ink3">
                Found {when(m.foundAt)} by {m.foundBy === 'webhook' ? 'the gateway’s notification' : 'reconciliation'}
                {m.receiptNo ? ` · receipt ${m.receiptNo}` : ''} · <span className="break-all tabular-nums">{m.providerPaymentId}</span>
              </p>
              {canResolve && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {m.held && POSTABLE_KINDS.includes(m.kind) && (
                    <Button size="sm" onClick={() => start(m, 'post')}>
                      Post to account
                    </Button>
                  )}
                  <Button size="sm" variant="outline" onClick={() => start(m, 'dismiss')}>
                    Dismiss
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {resolvedCount > 0 && <p className="border-t border-line px-5 py-2.5 text-xs text-ink3">{resolvedCount} resolved</p>}

      <Dialog
        open={Boolean(resolving)}
        onOpenChange={(next) => !next && !saving && setResolving(null)}
        size="sm"
        title={posting ? 'Post this payment to the account?' : 'Dismiss this mismatch?'}
        description={
          resolving
            ? posting
              ? `${resolving.mismatch.student.name} · ${resolving.mismatch.gatewayAmountPaise === null ? '' : formatINR(toRupees(resolving.mismatch.gatewayAmountPaise))} as the gateway captured it. A receipt is issued from the school's series.`
              : `${resolving.mismatch.student.name} · ${MISMATCH_LABEL[resolving.mismatch.kind]}. ${resolving.mismatch.held ? 'The payment stays off the account.' : 'Nothing changes on the account.'}`
            : undefined
        }
        footer={
          <>
            <Button variant="outline" disabled={saving} onClick={() => setResolving(null)}>
              Cancel
            </Button>
            <Button disabled={saving} onClick={() => void confirmResolve()}>
              {posting ? (saving ? 'Posting…' : 'Post to account') : saving ? 'Dismissing…' : 'Dismiss'}
            </Button>
          </>
        }
      >
        {resolving && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="mismatch-note" className="text-ink2">
              Note
            </Label>
            <Textarea
              id="mismatch-note"
              rows={3}
              autoFocus
              value={resolving.note}
              onChange={(e) => setResolving({ ...resolving, note: e.target.value.slice(0, GATEWAY_LIMITS.note), failed: undefined })}
              placeholder={posting ? 'e.g. Checked with the bank statement; the parent paid this amount' : 'e.g. The gateway refunded it to the parent'}
              aria-invalid={Boolean(shownError)}
              aria-describedby="mismatch-note-hint"
            />
            {shownError ? (
              <p id="mismatch-note-hint" role="alert" className="text-xs font-medium text-bad">
                {shownError}
              </p>
            ) : (
              <p id="mismatch-note-hint" className="text-xs text-ink3">
                Kept with the mismatch, under your name.
              </p>
            )}
          </div>
        )}
      </Dialog>
    </SectionCard>
  )
}
