import { useCallback, useEffect, useRef, useState } from 'react'
import { useOutletContext, useParams } from 'react-router-dom'
import { CheckCircle2, CircleAlert, History, Users } from 'lucide-react'
import { LIFECYCLE_LABEL } from '@shared/lifecycle'
import { MODULE_KEYS } from '@shared/modules'
import { planPrice, type PlatformSchoolDetail, type TransitionOption } from '@shared/platform'
import { cn } from '@/lib/utils'
import { MODULES } from '@/lib/design'
import { formatNumber } from '@/lib/format'
import { ApiError } from '@/lib/api'
import { platformApi } from '@/lib/platformApi'
import {
  DataTable,
  Dialog,
  EmptyState,
  PageHeader,
  SectionCard,
  Skeleton,
  StatTileLight,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
  useTabParam,
} from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { formatDay, formatInstant, StatePill } from './platformUi'
import { SchoolSettingsTab } from './SchoolSettingsTab'
import { SchoolGoLiveTab } from './SchoolGoLiveTab'
import { SchoolOffboardingTab } from './SchoolOffboardingTab'
import type { PlatformOutletContext } from './PlatformShell'

type Tab = 'overview' | 'golive' | 'timeline' | 'users' | 'settings' | 'offboarding'

/** /platform/schools/:id (PLAT-3): overview, lifecycle timeline, users, and a button for each allowed transition. */
export default function SchoolDetail() {
  const { id = '' } = useParams()
  const [tab, setTab] = useTabParam<Tab>('overview')
  const [data, setData] = useState<PlatformSchoolDetail | null>(null)
  const [error, setError] = useState<{ status: number; message: string }>()
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState<TransitionOption | null>(null)
  // Only an owner moves schools (the API refuses support with 403), so support isn't offered the buttons.
  const { user } = useOutletContext<PlatformOutletContext>()
  const canMove = user.role === 'owner'

  // The school being shown: a response for another id (the user moved on) is dropped.
  const shown = useRef(id)
  const load = useCallback(async () => {
    try {
      const detail = await platformApi.school(id)
      if (shown.current !== id) return
      setData(detail)
      setError(undefined)
    } catch (e) {
      if (shown.current !== id) return
      setError({
        status: e instanceof ApiError ? e.status : 0,
        message: e instanceof ApiError ? e.message : 'Could not load the school.',
      })
    }
  }, [id])

  useEffect(() => {
    shown.current = id
    setData(null)
    setError(undefined)
    void load()
  }, [id, load])

  async function move(option: TransitionOption, reason?: string, confirm?: string) {
    setBusy(true)
    try {
      const r = await platformApi.transition(id, { to: option.to, reason, confirm })
      toast.success(r.changed ? `Moved to ${LIFECYCLE_LABEL[option.to]}` : `Already ${LIFECYCLE_LABEL[option.to]}`)
      setConfirming(null)
      await load()
    } catch (e) {
      const reasons =
        e instanceof ApiError && Array.isArray((e.details as { reasons?: unknown } | undefined)?.reasons)
          ? ((e.details as { reasons: string[] }).reasons ?? [])
          : []
      toast.error(`Not moved to ${LIFECYCLE_LABEL[option.to]}`, {
        description: reasons.length ? reasons.join(' ') : e instanceof ApiError ? e.message : undefined,
      })
      await load()
    } finally {
      setBusy(false)
    }
  }

  if (error) {
    return (
      <>
        <PageHeader title="School" back={{ to: '/platform/schools', label: 'Schools' }} />
        <EmptyState
          icon={CircleAlert}
          title={error.status === 404 ? 'No such school' : 'Could not load the school'}
          description={error.status === 404 ? 'It may have been typed wrong. Go back to the list.' : error.message}
          action={{ label: 'Try again', onClick: () => void load() }}
        />
      </>
    )
  }
  if (!data) return <Skeleton className="h-96 w-full" />

  const { school, transitions } = data
  const blocked = transitions.filter((t) => !t.allowed)

  return (
    <>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            {school.name}
            <StatePill state={school.lifecycleState} />
          </span>
        }
        subtitle={`${school.subdomain}${school.isDemo ? ' · the demo school' : ''}${school.isTraining ? ' · training sandbox' : ''}${data.testMode ? ' · test mode' : ''}`}
        back={{ to: '/platform/schools', label: 'Schools' }}
        actions={(canMove ? transitions : []).map((t) => (
          <Button
            key={t.to}
            variant={t.to === 'offboarded' || t.to === 'suspended' ? 'outline' : 'default'}
            className={cn((t.to === 'offboarded' || t.to === 'suspended') && 'text-bad')}
            disabled={!t.allowed || busy}
            onClick={() => (t.confirm === 'none' ? void move(t) : setConfirming(t))}
          >
            {t.label}
          </Button>
        ))}
      />

      {canMove && blocked.length > 0 && (
        <section aria-label="Blocked transitions" className="mb-6 space-y-2 rounded-card bg-paper p-4 ring-1 ring-line">
          {blocked.map((t) => (
            <div key={t.to} className="flex items-start gap-2 text-sm" data-testid={`blocked-${t.to}`}>
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
              <p className="text-ink2">
                <span className="font-semibold text-ink">{t.label} is blocked: </span>
                {t.reasons.join(' ')}
              </p>
            </div>
          ))}
        </section>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="golive">{school.isDemo ? 'Demo' : school.isTraining ? 'Training' : 'UAT & go-live'}</TabsTrigger>
          <TabsTrigger value="timeline" count={data.timeline.length}>
            Lifecycle timeline
          </TabsTrigger>
          <TabsTrigger value="users" count={data.users.length}>
            Users
          </TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
          {!school.isDemo && <TabsTrigger value="offboarding">Offboarding</TabsTrigger>}
        </TabsList>

        <TabsContent value="overview" className="mt-6 space-y-6">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTileLight label="Students" value={formatNumber(school.students)} module="stu" />
            <StatTileLight label="Active users (7 days)" value={formatNumber(school.activeUsers7d)} module="com" />
            <StatTileLight
              label="Plan"
              value={planPrice(school)}
              sub={school.plan ? `${school.plan === 'annual' ? 'Annual' : 'Monthly'} · per month` : 'Not recorded'}
              module="fin"
            />
            <StatTileLight
              label="Go-live"
              value={school.goLiveOn ? formatDay(school.goLiveOn) : '—'}
              sub={school.lastActivityAt ? `Last activity ${formatInstant(school.lastActivityAt)}` : 'No activity yet'}
              module="rep"
            />
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <SectionCard title="School">
              <dl className="grid grid-cols-[140px_1fr] gap-x-4 gap-y-2 p-4 text-sm">
                <dt className="text-ink3">Board</dt>
                <dd className="text-ink">{school.board ?? '—'}</dd>
                <dt className="text-ink3">City</dt>
                <dd className="text-ink">{[school.city, school.region].filter(Boolean).join(', ') || '—'}</dd>
                <dt className="text-ink3">Created</dt>
                <dd className="text-ink">{formatInstant(school.createdAt)}</dd>
                <dt className="text-ink3">State since</dt>
                <dd className="text-ink">{school.lifecycleChangedAt ? formatInstant(school.lifecycleChangedAt) : '—'}</dd>
                <dt className="text-ink3">Authenticator</dt>
                <dd className="text-ink">
                  {data.settings.requireTotpForAdminAndAccountant ? 'Required for admin and accountant' : 'Optional'}
                </dd>
              </dl>
            </SectionCard>
            <SectionCard title="Readiness" aside="What the next stages check">
              <ul className="space-y-2 p-4 text-sm">
                <Fact ok={data.facts.planRecorded} text="Plan and monthly price recorded" />
                <Fact ok={data.facts.adminUsers > 0} text={`School admins who can sign in: ${data.facts.adminUsers}`} />
                <Fact ok={data.facts.activeStudents > 0} text={`Students: ${formatNumber(data.facts.activeStudents)}`} />
                <Fact
                  ok={data.facts.handoverSignedAt !== null}
                  text={data.facts.handoverSignedAt ? 'Handover signed' : 'Handover not signed yet: the school admin signs it in the app'}
                />
              </ul>
            </SectionCard>
          </div>
          <SectionCard title="Modules" aside={school.isDemo ? 'Demo school: v1.1 modules available' : 'v1.1 modules stay off'}>
            <ul className="flex flex-wrap gap-2 p-4">
              {MODULE_KEYS.map((k) => {
                const on = data.settings.modules[k]
                return (
                  <li
                    key={k}
                    className={cn(
                      'rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset',
                      on ? cn(MODULES[k].tint, MODULES[k].ring, 'text-ink') : 'bg-paper2 text-ink3 ring-line',
                    )}
                  >
                    {MODULES[k].name} · {on ? 'On' : 'Off'}
                  </li>
                )
              })}
            </ul>
          </SectionCard>
        </TabsContent>

        <TabsContent value="golive" className="mt-6">
          <SchoolGoLiveTab data={data} canEdit={canMove} onChanged={() => void load()} />
        </TabsContent>

        <TabsContent value="offboarding" className="mt-6">
          {tab === 'offboarding' && <SchoolOffboardingTab key={`${school.id}:${school.lifecycleState}`} schoolId={school.id} canEdit={canMove} />}
        </TabsContent>

        <TabsContent value="timeline" className="mt-6">
          {data.timeline.length === 0 ? (
            <EmptyState
              icon={History}
              title="No lifecycle changes yet"
              description="Each move between states appears here with who made it and why."
              compact
            />
          ) : (
            <ol className="space-y-3">
              {data.timeline.map((e) => (
                <li key={e.id} className="flex flex-wrap items-start gap-3 rounded-card bg-paper p-4 ring-1 ring-line">
                  <div className="flex items-center gap-2">
                    {e.from && <StatePill state={e.from} size="sm" />}
                    <span aria-hidden className="text-ink3">→</span>
                    {e.to && <StatePill state={e.to} size="sm" />}
                  </div>
                  <div className="min-w-0 flex-1 text-sm">
                    <p className="text-ink">
                      {e.actor.name ?? 'The platform'} <span className="text-ink3">· {formatInstant(e.at)}</span>
                    </p>
                    {e.reason && <p className="mt-0.5 text-ink2">“{e.reason}”</p>}
                  </div>
                </li>
              ))}
            </ol>
          )}
        </TabsContent>

        <TabsContent value="users" className="mt-6">
          <DataTable
            label="Staff accounts"
            data={data.users}
            getRowId={(u) => u.id}
            columns={[
              { id: 'name', header: 'Name', accessor: (u) => u.name, sortable: true },
              { id: 'roles', header: 'Roles', cell: (u) => u.roles.map(roleLabel).join(', ') },
              {
                id: 'status',
                header: 'Status',
                cell: (u) => (u.disabled ? <span className="text-ink3">Disabled</span> : 'Active'),
              },
            ]}
            toolbar={
              <p className="text-sm text-ink3">
                {formatNumber(data.users.length)} staff accounts · {formatNumber(data.parentUsers)} parent accounts
              </p>
            }
            emptyState={
              <EmptyState
                icon={Users}
                title="No staff accounts yet"
                description="The school's first admin is invited during onboarding; resend the invite from Settings."
                action={{ label: 'Open Settings', onClick: () => setTab('settings') }}
                compact
              />
            }
          />
        </TabsContent>

        <TabsContent value="settings" className="mt-6">
          <SchoolSettingsTab schoolId={school.id} canEdit={canMove} hasAdmin={data.facts.adminUsers > 0} lifecycleState={school.lifecycleState} onInvited={() => void load()} />
        </TabsContent>
      </Tabs>

      {confirming && (
        <ConfirmTransition
          option={confirming}
          schoolName={school.name}
          subdomain={school.subdomain}
          busy={busy}
          onCancel={() => setConfirming(null)}
          onConfirm={(reason, confirm) => void move(confirming, reason, confirm)}
        />
      )}
    </>
  )
}

const ROLE_LABEL: Record<string, string> = {
  admin: 'Admin',
  principal: 'Principal',
  accountant: 'Accountant',
  teacher: 'Teacher',
  staff: 'Non-teaching staff',
  front_office: 'Front office',
  counsellor: 'Counsellor',
  parent: 'Parent',
}
const roleLabel = (role: string) => ROLE_LABEL[role] ?? role

function Fact({ ok, text }: { ok: boolean; text: string }) {
  return (
    <li className="flex items-center gap-2">
      {ok ? (
        <CheckCircle2 className="size-4 shrink-0 text-good" aria-label="Done" />
      ) : (
        <CircleAlert className="size-4 shrink-0 text-warn" aria-label="Not yet" />
      )}
      <span className="text-ink2">{text}</span>
    </li>
  )
}

/** Suspend and Offboard: a reason (kept in the platform audit), and for Offboard the subdomain typed again. */
function ConfirmTransition({
  option,
  schoolName,
  subdomain,
  busy,
  onCancel,
  onConfirm,
}: {
  option: TransitionOption
  schoolName: string
  subdomain: string
  busy: boolean
  onCancel: () => void
  onConfirm: (reason: string, confirm?: string) => void
}) {
  const [reason, setReason] = useState('')
  const [typed, setTyped] = useState('')
  const [tried, setTried] = useState(false)
  const offboard = option.confirm === 'subdomain'
  const reasonMissing = !reason.trim()
  const typedWrong = offboard && typed.trim().toLowerCase() !== subdomain
  const submit = () => {
    setTried(true)
    if (reasonMissing || typedWrong) return
    onConfirm(reason.trim(), offboard ? typed.trim() : undefined)
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onCancel()}
      title={`${option.label} ${schoolName}?`}
      description={
        offboard
          ? 'Nobody at the school can sign in once it is offboarded, and it can never come back. Its data is then exported for the school and deleted on a date agreed with it, from the Offboarding tab.'
          : 'Everyone at the school keeps read access, but nothing can be saved until it is resumed.'
      }
      footer={
        <>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={busy} onClick={submit}>
            {option.label}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="transition-reason">Reason</Label>
          <Textarea
            id="transition-reason"
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
            placeholder={offboard ? 'For example: contract ended on 31 March' : 'For example: invoice unpaid after the grace period'}
            aria-invalid={tried && reasonMissing}
          />
          {tried && reasonMissing && <p className="text-xs text-bad">Give a reason; it is kept in the platform audit.</p>}
        </div>
        {offboard && (
          <div className="space-y-1.5">
            <Label htmlFor="transition-confirm">
              Type <span className="font-mono font-bold">{subdomain}</span> to confirm
            </Label>
            <Input
              id="transition-confirm"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              aria-invalid={tried && typedWrong}
            />
            {tried && typedWrong && <p className="text-xs text-bad">That isn't the school's subdomain.</p>}
          </div>
        )}
      </div>
    </Dialog>
  )
}
