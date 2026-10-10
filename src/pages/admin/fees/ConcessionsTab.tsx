import { useState } from 'react'
import { Check, X } from 'lucide-react'
import { formatDate, formatINR, parseISODate } from '@/lib/format'
import { instalmentRemaining } from '@/lib/fees'
import {
  fullName,
  getConcessionRegister,
  getConcessionRequests,
  getConcessionRules,
  getFeeAccount,
  getStaff,
  getStudent,
  sectionLabel,
  type ConcessionRegisterRow,
  type ConcessionRequest,
  type ConcessionRule,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import { useCan } from '@/lib/permissions'
import { LoadGate } from '@/data/LoadGate'
import { useDataSource } from '@/data/source'
import { actionErrorMessage } from '@/data/people/actions'
import { useConcessionActions, useConcessionsLoader } from '@/data/fees/concessions'
import { Avatar, ConfirmDialog, DataTable, EmptyState, SectionCard, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'

const dateOf = (iso: string) => formatDate(parseISODate(iso))

function ruleValue(r: ConcessionRule): string {
  if (r.kind === 'percent') return `${r.value}% of ${r.appliesTo === 'Tuition' ? 'tuition' : 'all heads'}${r.cap ? `, up to ${formatINR(r.cap)}` : ''}`
  if (r.kind === 'fixed') return `${formatINR(r.value)} a year`
  return 'Amount set per request'
}

/**
 * Concessions: approval queue, rules and the register of every concession on an account. In an API session (Prompt 18)
 * it reads GET /fees/concessions; approving needs Finance approve and switching a rule Finance edit.
 */
export function ConcessionsTab() {
  const loader = useConcessionsLoader()
  return (
    <LoadGate loader={loader}>
      <ConcessionsTabBody />
    </LoadGate>
  )
}

function ConcessionsTabBody() {
  useLiveData()
  const user = useSession((s) => s.currentUser)
  const rules = getConcessionRules()
  const { decideConcession: decide, toggleConcessionRule: toggleRule } = useConcessionActions()
  const source = useDataSource()
  const approve = useCan('finance.approve')
  const edit = useCan('finance.edit')
  // A mock session keeps the demo's controls; an API session shows them to whoever the server would let use them.
  const canDecide = source !== 'api' || approve
  const canSwitch = source !== 'api' || edit
  const [saving, setSaving] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<ConcessionRequest | null>(null)

  async function run(id: string, action: () => Promise<void>, done: () => void, failed: string) {
    if (saving) return
    setSaving(id)
    try {
      await action()
      done()
    } catch (error) {
      toast.error(failed, { description: actionErrorMessage(error) })
    } finally {
      setSaving(null)
    }
  }

  const requests = getConcessionRequests()
  const pending = requests.filter((r) => r.status === 'pending')
  const decided = requests.filter((r) => r.status !== 'pending')
  const register = getConcessionRegister()
  const ruleOf = (id: string) => rules.find((r) => r.id === id)

  const confirmStudent = confirm ? getStudent(confirm.studentId) : undefined
  const confirmAccount = confirm ? getFeeAccount(confirm.studentId) : undefined
  // Plan instalments only: a concession never comes off a late fee or a balance brought forward.
  const unpaidTerms =
    confirmAccount?.instalments.filter((i) => (i.kind ?? 'instalment') === 'instalment' && instalmentRemaining(i) > 0).map((i) => i.name) ?? []

  const ruleColumns: Column<ConcessionRule>[] = [
    { id: 'name', header: 'Rule', accessor: (r) => r.name, hideable: false, cell: (r) => <span className="font-semibold text-ink">{r.name}</span> },
    { id: 'value', header: 'Concession', accessor: (r) => ruleValue(r) },
    { id: 'eligibility', header: 'Who qualifies', cell: (r) => <span className="text-ink2">{r.eligibility}</span> },
    { id: 'approver', header: 'Approved by', accessor: (r) => r.approver },
    {
      id: 'students',
      header: 'Students',
      align: 'right',
      accessor: (r) => register.filter((x) => x.name === r.name).length,
      cell: (r) => <span className="tabular-nums">{register.filter((x) => x.name === r.name).length}</span>,
    },
    {
      id: 'active',
      header: 'Active',
      align: 'center',
      hideable: false,
      cell: (r) => (
        <Switch
          checked={r.active}
          aria-label={`${r.name} active`}
          disabled={!canSwitch || saving === r.id}
          onCheckedChange={() =>
            void run(
              r.id,
              () => toggleRule(r.id),
              () =>
                toast.success(r.active ? 'Rule paused' : 'Rule resumed', {
                  description: r.active ? `No new ${r.name} requests can be raised.` : `${r.name} can be requested again.`,
                }),
              r.active ? 'Could not pause the rule' : 'Could not resume the rule',
            )
          }
        />
      ),
    },
  ]

  const registerColumns: Column<ConcessionRegisterRow>[] = [
    {
      id: 'student',
      header: 'Student',
      accessor: (r) => fullName(r.student),
      sortable: true,
      hideable: false,
      cell: (r) => (
        <span className="flex items-center gap-2.5">
          <Avatar name={fullName(r.student)} size="sm" />
          <span>
            <span className="block font-semibold text-ink">{fullName(r.student)}</span>
            <span className="block text-xs text-ink3">{r.student.admissionNo}</span>
          </span>
        </span>
      ),
    },
    { id: 'class', header: 'Class', accessor: (r) => sectionLabel(r.student.sectionId), sortable: true },
    { id: 'concession', header: 'Concession', accessor: (r) => r.name, sortable: true },
    { id: 'amount', header: 'Amount', align: 'right', accessor: (r) => r.amount, sortable: true, cell: (r) => <span className="font-semibold text-fin tabular-nums">−{formatINR(r.amount)}</span> },
    { id: 'approvedBy', header: 'Approved by', accessor: (r) => getStaff(r.approvedBy)?.name ?? r.approvedBy },
    { id: 'approvedOn', header: 'Date', accessor: (r) => r.approvedOn, sortable: true, cell: (r) => dateOf(r.approvedOn) },
  ]

  return (
    <div className="flex flex-col gap-6">
      <div id="concession-queue" className="scroll-mt-4">
      <SectionCard title="Waiting for approval" aside={pending.length ? `${pending.length} requests` : undefined}>
        {pending.length === 0 && decided.length === 0 ? (
          <EmptyState compact module="fin" title="Nothing to approve" description="New concession requests from the office and class teachers appear here." />
        ) : (
          <ul className="divide-y divide-line">
            {pending.length === 0 && (
              <li className="px-5 py-4 text-sm text-ink3">All caught up. New requests from the office and class teachers appear here.</li>
            )}
            {[...pending, ...decided].map((req) => {
              const s = getStudent(req.studentId)
              const rule = ruleOf(req.ruleId)
              if (!s) return null
              return (
                <li key={req.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4">
                  <Avatar name={fullName(s)} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold text-ink">
                      {fullName(s)} <span className="font-medium text-ink3">· {sectionLabel(s.sectionId)} · Roll {s.rollNo}</span>
                    </p>
                    <p className="text-sm text-ink2">
                      <span className="font-semibold text-fin">
                        {rule?.name ?? 'Concession'} · {formatINR(req.amount)} off
                      </span>{' '}
                      · {req.reason}
                    </p>
                    <p className="text-xs text-ink3">
                      Requested by {getStaff(req.requestedBy)?.name ?? req.requestedBy} · {dateOf(req.requestedOn)}
                    </p>
                  </div>
                  {req.status === 'pending' ? (
                    canDecide && (
                      <div className="flex items-center gap-2">
                        <Button
                          variant="outline"
                          disabled={saving === req.id}
                          onClick={() =>
                            void run(
                              req.id,
                              () => decide(req.id, 'rejected', user?.id ?? ''),
                              () => toast.info('Concession rejected', { description: `${rule?.name} for ${fullName(s)}` }),
                              'Could not reject the concession',
                            )
                          }
                        >
                          <X />
                          Reject
                        </Button>
                        <Button disabled={saving === req.id} onClick={() => setConfirm(req)}>
                          <Check />
                          Approve
                        </Button>
                      </div>
                    )
                  ) : (
                    <StatusPill variant={req.status === 'approved' ? 'good' : 'neutral'}>
                      {req.status === 'approved' ? 'Approved' : 'Rejected'} by {getStaff(req.decidedBy ?? '')?.name ?? req.decidedBy ?? 'you'}
                    </StatusPill>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </SectionCard>
      </div>

      <section aria-labelledby="rules-title" className="flex flex-col gap-2">
        <h2 id="rules-title" className="text-base font-bold text-ink">
          Concession rules
        </h2>
        <DataTable label="Concession rules" data={rules} columns={ruleColumns} getRowId={(r) => r.id} pagination={false} controls={false} />
      </section>

      <section aria-labelledby="register-title" className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between">
          <h2 id="register-title" className="text-base font-bold text-ink">
            Concession register
          </h2>
          <span className="text-sm text-ink3">
            {register.length} concessions · {formatINR(register.reduce((s, r) => s + r.amount, 0))} a year
          </span>
        </div>
        <DataTable
          label="Concession register"
          data={register}
          columns={registerColumns}
          getRowId={(r) => r.id}
          defaultDensity="dense"
          footerRow={{ student: 'Total', amount: <span className="text-fin tabular-nums">−{formatINR(register.reduce((s, r) => s + r.amount, 0))}</span> }}
          emptyState={
            <EmptyState
              compact
              module="fin"
              title="No concessions yet"
              description="Approved concessions are listed here with who approved them."
              action={pending.length ? { label: `Review ${pending.length} ${pending.length === 1 ? 'request' : 'requests'}`, onClick: () => document.getElementById('concession-queue')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) } : undefined}
            />
          }
        />
      </section>

      <ConfirmDialog
        open={Boolean(confirm)}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm && confirmStudent ? `Approve ${ruleOf(confirm.ruleId)?.name} for ${fullName(confirmStudent)}?` : 'Approve concession?'}
        description={
          confirm && confirmStudent
            ? `${formatINR(confirm.amount)} comes off ${confirmStudent.firstName}'s unpaid fees${unpaidTerms.length ? ` (${unpaidTerms.join(', ')})` : ''}. The parent portal shows the new amount straight away.`
            : undefined
        }
        confirmLabel="Approve concession"
        onConfirm={() => {
          if (!confirm || !confirmStudent) return
          const req = confirm
          const student = confirmStudent
          void run(
            req.id,
            () => decide(req.id, 'approved', user?.id ?? ''),
            () => {
              // What came off (never more than was unpaid), as the request now records it.
              const applied = getConcessionRequests().find((r) => r.id === req.id)?.amount ?? req.amount
              toast.success('Concession approved', { description: `${formatINR(applied)} off for ${fullName(student)}` })
            },
            'Could not approve the concession',
          )
        }}
      />
    </div>
  )
}
