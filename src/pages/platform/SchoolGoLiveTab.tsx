import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { CircleAlert, FlaskConical, GraduationCap, MessageSquare, RotateCcw, Send } from 'lucide-react'
import { HANDOVER_ITEM_HINT, HANDOVER_ITEM_LABEL, type HandoverItemState } from '@shared/handover'
import type { PlatformSchoolDetail } from '@shared/platform'
import { MESSAGE_STATUS_LABEL, TEST_MODE_LABEL, type MessageLogPage, type MessageStatus } from '@shared/uat'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { platformApi } from '@/lib/platformApi'
import { formatNumber } from '@/lib/format'
import { ConfirmDialog, DataTable, Dialog, EmptyState, SectionCard, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { formatDay, formatInstant } from './platformUi'

const STATUS_VARIANT: Record<MessageStatus, 'good' | 'warn' | 'bad'> = {
  delivered: 'good',
  suppressed_uat: 'warn',
  suppressed_channel_off: 'warn',
  suppressed_cap: 'warn',
  suppressed_staging: 'warn',
  suppressed_consent: 'warn',
  failed: 'bad',
}
const message = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback)

/**
 * /platform/schools/:id → Go-live (Prompt 11; PLAT-3, PLAT-6, PLAT-7, COM-5): test mode and the UAT test message with
 * the message log, the go-live checklist the team ticks before the school admin signs off, the training sandbox, and
 * (for the demo school) the reset from the mock data. Owners act; support reads.
 */
export function SchoolGoLiveTab({ data, canEdit, onChanged }: { data: PlatformSchoolDetail; canEdit: boolean; onChanged: () => void }) {
  const { school } = data
  return (
    <div className="space-y-6">
      <TestModeCard data={data} canEdit={canEdit} />
      {!school.isTraining && !school.isDemo && <ChecklistCard data={data} canEdit={canEdit} onChanged={onChanged} />}
      {!school.isDemo && <SandboxCard data={data} canEdit={canEdit} onChanged={onChanged} />}
      {school.isDemo && <DemoResetCard schoolId={school.id} canEdit={canEdit} onChanged={onChanged} />}
    </div>
  )
}

function TestModeCard({ data, canEdit }: { data: PlatformSchoolDetail; canEdit: boolean }) {
  const id = data.school.id
  const [log, setLog] = useState<MessageLogPage | null>(null)
  const [status, setStatus] = useState<MessageStatus | undefined>()
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => {
    platformApi
      .messages(id, { status, limit: 50 })
      .then(setLog)
      .catch((e: unknown) => toast.error('Could not load the message log', { description: message(e, 'Try again.') }))
  }, [id, status])
  useEffect(load, [load])

  async function send() {
    setBusy(true)
    try {
      const r = await platformApi.testMessage(id)
      toast.success('Test message sent', {
        description: [
          `${formatNumber(r.delivered)} delivered (whitelist)`,
          `${formatNumber(r.suppressedUat)} suppressed (UAT)`,
          ...(r.suppressedChannelOff ? [`${formatNumber(r.suppressedChannelOff)} on a channel that is off`] : []),
          ...(r.suppressedCap ? [`${formatNumber(r.suppressedCap)} over the monthly cap`] : []),
        ].join(' · ') + ` of ${formatNumber(r.recipients)}`,
      })
      load()
    } catch (e) {
      toast.error('Test message not sent', { description: message(e, 'Try again.') })
    } finally {
      setBusy(false)
    }
  }

  const mode = data.testMode
  return (
    <SectionCard
      title="Test mode and messages"
      aside={mode ? `${TEST_MODE_LABEL[mode]}: messages go only to the whitelist; payments ${data.payment.effective}` : `Not in test mode: real messages; payments ${data.payment.effective}`}
      action={
        canEdit && (
          <Button size="sm" disabled={!mode || busy} onClick={() => setConfirm(true)} title={mode ? undefined : 'Only in UAT, Handover or a training sandbox'}>
            <Send />
            Send test message to all staff and guardians
          </Button>
        )
      }
    >
      <div className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by status">
          <Button size="sm" variant={status ? 'outline' : 'default'} onClick={() => setStatus(undefined)}>
            All
          </Button>
          {(Object.keys(MESSAGE_STATUS_LABEL) as MessageStatus[]).map((s) => (
            <Button key={s} size="sm" variant={status === s ? 'default' : 'outline'} onClick={() => setStatus(s)}>
              {MESSAGE_STATUS_LABEL[s]} {log ? `(${formatNumber(log.counts[s])})` : ''}
            </Button>
          ))}
        </div>
        <DataTable
          label="Message log"
          data={log?.entries ?? []}
          getRowId={(m) => m.id}
          pageSize={10}
          controls={false}
          columns={[
            { id: 'at', header: 'When', cell: (m) => formatInstant(m.at) },
            { id: 'channel', header: 'Channel', cell: (m) => m.channel.toUpperCase() },
            { id: 'purpose', header: 'What', cell: (m) => m.purpose.replaceAll('_', ' ') },
            { id: 'to', header: 'To', cell: (m) => <span className="font-mono">{m.recipient}</span> },
            { id: 'status', header: 'Status', cell: (m) => <StatusPill variant={STATUS_VARIANT[m.status]}>{MESSAGE_STATUS_LABEL[m.status]}</StatusPill> },
          ]}
          emptyState={<EmptyState icon={MessageSquare} title="No messages yet" description="Codes, invites and test messages appear here with what the gateway did with each." compact />}
        />
      </div>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Send a test message to everyone at the school?"
        description="Every staff member and guardian gets one message through the gateway. It goes only on channels the school has on (SMS only if switched on, else email), within the monthly cap, and in test mode only to the whitelist; everyone else is logged as suppressed with the reason."
        confirmLabel="Send test message"
        onConfirm={() => void send()}
      />
    </SectionCard>
  )
}

function ChecklistCard({ data, canEdit, onChanged }: { data: PlatformSchoolDetail; canEdit: boolean; onChanged: () => void }) {
  const h = data.handover
  const open = (h.state === 'uat' || h.state === 'handover') && !h.signedAt
  const [noting, setNoting] = useState<HandoverItemState | null>(null)
  const [busy, setBusy] = useState(false)

  async function save(item: HandoverItemState, ticked: boolean, note: string | null) {
    setBusy(true)
    try {
      await platformApi.setHandoverItem(data.school.id, item.item, { ticked, ...(note ? { note } : {}) })
      toast.success(ticked ? `${HANDOVER_ITEM_LABEL[item.item]}: ticked` : `${HANDOVER_ITEM_LABEL[item.item]}: unticked`)
      onChanged()
    } catch (e) {
      toast.error('Checklist not saved', { description: message(e, 'Try again.') })
    } finally {
      setBusy(false)
    }
  }

  return (
    <SectionCard
      title="Go-live checklist"
      aside={
        h.signedAt
          ? `Signed off by ${h.signedBy?.name ?? 'the school admin'} · ${formatInstant(h.signedAt)} · billing from ${h.billingStartsOn ? formatDay(h.billingStartsOn) : '—'}`
          : `${h.items.filter((i) => i.ticked).length} of ${h.items.length} ticked · then the school admin signs off in the app`
      }
    >
      {!open && !h.signedAt && <p className="px-4 pt-4 text-sm text-ink2">The checklist opens when the school is in UAT or Handover.</p>}
      <ul className="divide-y divide-line px-4" aria-label="Go-live checklist">
        {h.items.map((item) => (
          <li key={item.item} className="flex items-start gap-3 py-3" data-item={item.item}>
            <Checkbox
              id={`hc-${item.item}`}
              className="mt-0.5"
              checked={item.ticked}
              disabled={!canEdit || !open || busy}
              onCheckedChange={(v) => void save(item, v === true, item.note)}
              aria-label={HANDOVER_ITEM_LABEL[item.item]}
            />
            <div className="min-w-0 flex-1 text-sm">
              <label htmlFor={`hc-${item.item}`} className="font-semibold text-ink">
                {HANDOVER_ITEM_LABEL[item.item]}
              </label>
              <p className="text-ink2">{item.note ?? HANDOVER_ITEM_HINT[item.item]}</p>
              {item.tickedAt && (
                <p className="text-xs text-ink3">
                  Ticked by {item.tickedBy?.name ?? 'the platform team'} · {formatInstant(item.tickedAt)}
                </p>
              )}
            </div>
            {canEdit && open && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setNoting(item)}>
                {item.note ? 'Edit note' : 'Add note'}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {noting && (
        <NoteDialog
          item={noting}
          onClose={() => setNoting(null)}
          onSave={(note) => {
            void save(noting, noting.ticked, note)
            setNoting(null)
          }}
        />
      )}
    </SectionCard>
  )
}

function NoteDialog({ item, onClose, onSave }: { item: HandoverItemState; onClose: () => void; onSave: (note: string) => void }) {
  const [note, setNote] = useState(item.note ?? '')
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Note: ${HANDOVER_ITEM_LABEL[item.item]}`}
      description="Shown to the school with the checklist. Kept out of the audit log."
      size="sm"
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => onSave(note.trim())}>Save note</Button>
        </>
      }
    >
      <Label htmlFor="hc-note" className="sr-only">
        Note
      </Label>
      <Textarea id="hc-note" rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
    </Dialog>
  )
}

function SandboxCard({ data, canEdit, onChanged }: { data: PlatformSchoolDetail; canEdit: boolean; onChanged: () => void }) {
  const { training, school } = data
  const [confirm, setConfirm] = useState<'create' | 'reset' | null>(null)
  const [busy, setBusy] = useState(false)
  // One id per page view, so a retried Create finds the same sandbox.
  const [sandboxId] = useState(newIdempotencyKey)
  const target = school.isTraining ? school : training.sandbox

  async function run() {
    setBusy(true)
    try {
      if (confirm === 'create') {
        const r = await platformApi.createSandbox(school.id, sandboxId)
        toast.success('Training sandbox created', { description: `${r.subdomain} · ${formatNumber(r.people.students)} sample students` })
      } else if (target) {
        const r = await platformApi.resetSandbox(target.id)
        toast.success('Training sandbox reset', { description: `${formatNumber(r.loaded.students)} new sample students` })
      }
      onChanged()
    } catch (e) {
      toast.error(confirm === 'create' ? 'Sandbox not created' : 'Sandbox not reset', { description: message(e, 'Try again.') })
    } finally {
      setBusy(false)
    }
  }

  const canCreate = canEdit && !school.isTraining && !training.sandbox && school.lifecycleState !== 'offboarded'
  return (
    <SectionCard
      title="Training sandbox"
      aside="A separate school with the same settings and sample people, to train staff who join mid-year"
      action={
        canEdit &&
        (canCreate ? (
          <Button size="sm" disabled={busy} onClick={() => setConfirm('create')}>
            <GraduationCap />
            Create training sandbox
          </Button>
        ) : target ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm('reset')}>
            <RotateCcw />
            Reset sandbox
          </Button>
        ) : null)
      }
    >
      <div className="p-4 text-sm text-ink2">
        {school.isTraining ? (
          <p>
            <FlaskConical className="mr-1 inline size-4 text-warn" aria-hidden />
            This is the training sandbox of{' '}
            {training.parent ? (
              <Link className="font-semibold text-role" to={`/platform/schools/${training.parent.id}`}>
                {training.parent.name}
              </Link>
            ) : (
              'a school'
            )}
            . It never goes live and is never billed; messages go only to its whitelist and payments run in test mode.
          </p>
        ) : training.sandbox ? (
          <p>
            Sandbox:{' '}
            <Link className="font-semibold text-role" to={`/platform/schools/${training.sandbox.id}`}>
              {training.sandbox.name}
            </Link>{' '}
            at <span className="font-mono">{training.sandbox.subdomain}</span>. Invite its admin from its Settings tab; Reset replaces its sample people.
          </p>
        ) : (
          <p>No sandbox yet. It copies this school's settings and classes, never its people.</p>
        )}
      </div>
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm === 'create' ? `Create ${school.subdomain}-training?` : 'Reset the training sandbox?'}
        description={
          confirm === 'create'
            ? 'A new school with this school’s settings, classes and subjects, filled with sample people. No real student, guardian or staff member is copied.'
            : 'Its sample students, guardians and staff are replaced with new ones. Trainees who have signed in keep their access.'
        }
        confirmLabel={confirm === 'create' ? 'Create training sandbox' : 'Reset sandbox'}
        tone={confirm === 'reset' ? 'destructive' : 'default'}
        onConfirm={() => void run()}
      />
    </SectionCard>
  )
}

function DemoResetCard({ schoolId, canEdit, onChanged }: { schoolId: string; canEdit: boolean; onChanged: () => void }) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  async function run() {
    setBusy(true)
    try {
      const r = await platformApi.resetDemo(schoolId)
      toast.success('Demo school reset', { description: `${formatNumber(r.counts.students ?? 0)} students reloaded from the mock data` })
      onChanged()
    } catch (e) {
      toast.error('Demo school not reset', { description: message(e, 'Try again.') })
    } finally {
      setBusy(false)
    }
  }
  return (
    <SectionCard
      title="Reset demo school"
      aside="Reloads Aarambh from the mock data, as db:seed does"
      action={
        canEdit && (
          <Button size="sm" variant="outline" className="text-bad" disabled={busy} onClick={() => setConfirm(true)}>
            <RotateCcw />
            Reset demo school
          </Button>
        )
      }
    >
      <p className="flex items-start gap-2 p-4 text-sm text-ink2">
        <CircleAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
        Every change made in the demo school since the last reset is replaced by the mock data. Its audit log stays, and the demo people keep their sign-ins.
      </p>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Reset the demo school?"
        description="Students, guardians, staff and their files are deleted and loaded again from the mock data."
        confirmLabel="Reset demo school"
        tone="destructive"
        onConfirm={() => void run()}
      />
    </SectionCard>
  )
}
