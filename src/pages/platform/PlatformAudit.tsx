import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ScrollText } from 'lucide-react'
import type { PlatformAuditEntry, PlatformSchoolRow } from '@shared/platform'
import { formatPaise } from '@shared/usage'
import { ApiError } from '@/lib/api'
import { platformApi, type PlatformAuditQuery } from '@/lib/platformApi'
import { DataTable, EmptyState, FilterBar, PageHeader, Skeleton, type Column, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { formatInstant } from './platformUi'

const ACTIONS = [
  { value: 'school.*', label: 'Lifecycle and offboarding' },
  { value: 'auth.*', label: 'Sign-ins and sign-outs' },
  { value: 'auth.sign_in_failed', label: 'Failed sign-ins' },
  { value: 'platform.*', label: 'Team accounts and enrolment links' },
  { value: 'usage.*', label: 'Usage and cost' },
  { value: 'billing.*', label: 'Billing and invoices' },
  { value: 'support.*', label: 'Support access' },
]

const ACTION_LABEL: Record<string, string> = {
  'school.lifecycle_changed': 'Lifecycle changed',
  // Prompt 35: offboarding.
  'school.export_started': 'Offboarding export started',
  'school.export_link': 'Offboarding export download link issued',
  'school.deletion_scheduled': 'Deletion date recorded',
  'school.deletion_started': 'Deletion started',
  'school.data_deleted': 'School data deleted',
  'auth.sign_in': 'Signed in',
  'auth.sign_out': 'Signed out',
  'auth.sign_in_failed': 'Sign-in failed',
  'auth.lockout': 'Locked out',
  'auth.totp_enabled': 'Authenticator enrolled',
  'auth.enrolment_password_set': 'Enrolment: password set',
  'auth.enrolment_totp_issued': 'Enrolment: authenticator key shown',
  'auth.enrolment_completed': 'Enrolment completed',
  'auth.enrolment_failed': 'Enrolment refused',
  'platform.owner_created': 'Owner created (ops)',
  'platform.enrolment_issued': 'Enrolment link issued (ops)',
  'platform.enrolment_revoked': 'Enrolment link revoked (ops)',
  'usage.cost_changed': 'Platform cost entered',
  'usage.month_closed': 'Usage month closed',
  'billing.settings_changed': 'Supplier details changed',
  'billing.school_plan_changed': 'School plan changed',
  'billing.invoice_issued': 'Invoice issued',
  'billing.credit_note_issued': 'Credit note issued',
  'billing.payment_recorded': 'Payment recorded',
  'billing.payment_reversed': 'Payment reversed',
  'billing.invoice_sent': 'Invoice sent',
  'billing.reminder_sent': 'Reminder sent',
  // Prompt 33: support access. What was viewed is in the school's own audit log.
  'support.access_requested': 'Support access requested',
  'support.break_glass': 'Support access opened without consent',
  'support.request_withdrawn': 'Support request withdrawn',
  'support.access_ended': 'Support access ended',
  'support.view_opened': 'Support view opened',
}

/** "state: draft → setup" for a before/after pair. */
function change(e: PlatformAuditEntry): string {
  const keys = [...new Set([...Object.keys(e.before ?? {}), ...Object.keys(e.after ?? {})])]
  if (!keys.length) {
    const reason = e.detail && typeof e.detail.reason === 'string' ? e.detail.reason : null
    return reason ? `Reason: ${reason.replaceAll('_', ' ')}` : ''
  }
  // Amounts are paise in the audit; show them as rupees.
  const show = (k: string, v: unknown) => (v === undefined || v === null ? '—' : k.endsWith('Paise') && typeof v === 'number' ? formatPaise(v) : String(v))
  return keys.map((k) => `${k.replace(/Paise$/, '')}: ${show(k, e.before?.[k])} → ${show(k, e.after?.[k])}`).join(' · ')
}

/** /platform/audit (spec §10.7): every platform action, newest first, filterable. */
export default function PlatformAudit() {
  const [values, setValues] = useState<FilterValues>({})
  const [schools, setSchools] = useState<PlatformSchoolRow[]>([])
  const [entries, setEntries] = useState<PlatformAuditEntry[] | null>(null)
  const [cursor, setCursor] = useState<string | null>(null)
  const [error, setError] = useState<string>()
  const [loadingMore, setLoadingMore] = useState(false)

  useEffect(() => {
    platformApi
      .schools({ pageSize: 100 })
      .then((r) => setSchools(r.schools))
      .catch(() => undefined)
  }, [])

  const query: PlatformAuditQuery = useMemo(
    () => ({
      school: (values.school as string | undefined) || undefined,
      action: (values.action as string | undefined) || undefined,
      realm: values.realm === 'school' || values.realm === 'platform' ? values.realm : undefined,
      limit: 50,
    }),
    [values],
  )

  useEffect(() => {
    let live = true
    setEntries(null)
    platformApi
      .audit(query)
      .then((page) => {
        if (!live) return
        setEntries(page.entries)
        setCursor(page.nextCursor)
        setError(undefined)
      })
      .catch((e: unknown) => live && setError(e instanceof ApiError ? e.message : 'Could not load the audit.'))
    return () => {
      live = false
    }
  }, [query])

  // The filters the list shows: an older page that arrives after the filters changed is dropped.
  const current = useRef(query)
  current.current = query

  async function more() {
    if (!cursor) return
    const asked = query
    setLoadingMore(true)
    try {
      const page = await platformApi.audit({ ...asked, cursor })
      if (current.current !== asked) return
      setEntries((prev) => [...(prev ?? []), ...page.entries])
      setCursor(page.nextCursor)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not load more.')
    } finally {
      setLoadingMore(false)
    }
  }

  const columns: Column<PlatformAuditEntry>[] = [
    { id: 'time', header: 'When', cell: (e) => <span className="whitespace-nowrap">{formatInstant(e.occurredAt)}</span> },
    {
      id: 'actor',
      header: 'Who',
      cell: (e) => (
        <span>
          {e.actor.name ?? (e.actor.type === 'system' ? 'System' : 'Unknown')}
          <span className="text-ink3"> · {e.actor.type === 'platform' ? 'Platform team' : e.actor.type === 'user' ? 'School user' : 'System'}</span>
        </span>
      ),
    },
    { id: 'action', header: 'Action', cell: (e) => ACTION_LABEL[e.action] ?? e.action },
    {
      id: 'school',
      header: 'School',
      cell: (e) =>
        e.school ? (
          <Link to={`/platform/schools/${e.school.id}`} className="font-semibold text-brand hover:underline" onClick={(ev) => ev.stopPropagation()}>
            {e.school.name}
          </Link>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
    { id: 'change', header: 'Change', cell: (e) => <span className="text-ink2">{change(e)}</span> },
    { id: 'reason', header: 'Reason', cell: (e) => (e.reason ? `“${e.reason}”` : <span className="text-ink3">—</span>) },
  ]

  return (
    <>
      <PageHeader title="Audit" subtitle="Every action in the platform console, newest first" />
      {error && <p className="mb-4 rounded-card bg-paper p-4 text-sm text-bad ring-1 ring-line">{error}</p>}
      {entries === null && !error ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <>
          <DataTable
            label="Platform audit"
            data={entries ?? []}
            columns={columns}
            getRowId={(e) => e.id}
            pagination={false}
            toolbar={
              <FilterBar
                filters={[
                  {
                    type: 'select',
                    id: 'school',
                    label: 'School',
                    allLabel: 'All schools',
                    options: schools.map((s) => ({ value: s.id, label: s.name })),
                  },
                  { type: 'select', id: 'action', label: 'Action', allLabel: 'All actions', options: ACTIONS },
                  {
                    type: 'select',
                    id: 'realm',
                    label: 'Who',
                    allLabel: 'Everyone',
                    options: [
                      { value: 'platform', label: 'Platform team' },
                      { value: 'school', label: 'Before a school was known' },
                    ],
                  },
                ]}
                values={values}
                onChange={setValues}
              />
            }
            emptyState={
              <EmptyState
                icon={ScrollText}
                title="Nothing recorded for these filters"
                description="Clear the filters to see every platform action."
                action={{ label: 'Clear filters', onClick: () => setValues({}) }}
              />
            }
          />
          {cursor && (
            <div className="mt-4 flex justify-center">
              <Button variant="outline" disabled={loadingMore} onClick={() => void more()}>
                Load older entries
              </Button>
            </div>
          )}
        </>
      )}
    </>
  )
}
