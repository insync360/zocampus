import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { FilePlus2, ReceiptIndianRupee } from 'lucide-react'
import {
  BILLING_ROW_STATE_LABEL,
  NOT_BILLABLE_LABEL,
  type BillingMonth,
  type BillingMonthRow,
} from '@shared/billing'
import { formatPaise, isUsageMonth } from '@shared/usage'
import { formatMonthYear } from '@/lib/format'
import { ApiError } from '@/lib/api'
import { billingApi } from '@/lib/platformApi'
import { DataTable, EmptyState, SectionCard, Skeleton, StatTileLight, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { formatInstant } from '../platformUi'
import { BILLING_RULES, money, StandingPill } from './billingUi'
import { SchoolBillingPanel } from './SchoolBillingPanel'

const planText = (row: BillingMonthRow) =>
  row.plan && row.monthlyPricePaise !== null
    ? `${row.plan === 'annual' ? 'Annual prepay' : 'Monthly'} · ${formatPaise(row.monthlyPricePaise)} a month`
    : 'No plan'

/** What a row says about itself, always in words. */
function stateText(row: BillingMonthRow): string {
  if (row.state === 'not_billable' && row.notBillable) return NOT_BILLABLE_LABEL[row.notBillable]
  if (row.state === 'needs_draft' && row.draftChanged) return 'Draft out of date: prepare it again'
  if (row.state === 'draft' && row.draft?.blockers.length) return 'Draft: can’t be issued yet'
  return BILLING_ROW_STATE_LABEL[row.state]
}

/**
 * Billing → Month (Prompt 32): every school in one month. A month is invoiced from its closed usage record: drafts
 * are prepared for review (by the nightly job or the button), then each is opened, read and issued.
 */
export function BillingMonthTab({ owner, onOpenSupplier }: { owner: boolean; onOpenSupplier: () => void }) {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const asked = params.get('month')
  const month = asked && isUsageMonth(asked) ? asked : undefined
  const [data, setData] = useState<BillingMonth | null>(null)
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const [preparing, setPreparing] = useState(false)
  const [profile, setProfile] = useState<BillingMonthRow | null>(null)

  useEffect(() => {
    let live = true
    setData(null)
    setError(undefined)
    billingApi
      .month(month)
      .then((r) => live && setData(r))
      .catch((e: unknown) => live && setError(e instanceof ApiError ? e.message : 'Could not load billing.'))
    return () => {
      live = false
    }
  }, [month, attempt])

  const pick = useCallback(
    (next: string) => {
      const p = new URLSearchParams(params)
      p.set('month', next)
      setParams(p)
    },
    [params, setParams],
  )

  async function prepare() {
    if (!data) return
    setPreparing(true)
    try {
      setData(await billingApi.prepareDrafts(data.month))
      toast.success('Drafts prepared', { description: `${formatMonthYear(data.month, 'en')}: open each draft to read and issue it.` })
    } catch (e) {
      toast.error('Drafts not prepared', { description: e instanceof ApiError ? e.message : 'Try again.' })
    } finally {
      setPreparing(false)
    }
  }

  const open = useCallback(
    (row: BillingMonthRow, monthOf: string) => {
      if (row.state === 'draft' || row.state === 'needs_draft') navigate(`/platform/billing/drafts/${row.schoolId}/${monthOf}`)
      else if (row.invoices[0]) navigate(`/platform/billing/invoices/${row.invoices[0].id}`)
      else setProfile(row)
    },
    [navigate],
  )

  const columns: Column<BillingMonthRow>[] = useMemo(
    () => [
      {
        id: 'school',
        header: 'School',
        accessor: (r) => r.name,
        sortable: true,
        hideable: false,
        cell: (r) => (
          <div className="min-w-0">
            <p className="truncate font-semibold text-ink">{r.name}</p>
            <p className="text-xs text-ink3">{planText(r)}</p>
          </div>
        ),
      },
      {
        id: 'state',
        header: 'This month',
        accessor: (r) => stateText(r),
        hideable: false,
        cell: (r) => (
          <div className="min-w-0">
            <p className={r.state === 'not_billable' ? 'text-sm text-ink3' : 'text-sm font-semibold text-ink'}>{stateText(r)}</p>
            {r.state === 'draft' && r.draft && (
              <p className="text-xs text-ink3">
                {r.draft.blockers.length
                  ? `${r.draft.blockers.length} ${r.draft.blockers.length === 1 ? 'thing stops' : 'things stop'} it being issued`
                  : `Prepared ${formatInstant(r.draft.preparedAt)}`}
              </p>
            )}
            {r.invoices.map((i) => (
              <p key={i.id} className="text-xs text-ink2 tabular-nums">
                {i.invoiceNo}
                {r.invoices.length > 1 ? ` (revision ${i.revision})` : ''}
              </p>
            ))}
          </div>
        ),
      },
      {
        id: 'total',
        header: 'Total with GST',
        align: 'right',
        accessor: (r) => r.invoices[0]?.totalPaise ?? r.draft?.totalPaise ?? -1,
        sortable: true,
        cell: (r) =>
          r.state === 'invoiced' && r.invoices[0] ? (
            money(r.invoices[0].totalPaise)
          ) : r.draft ? (
            <div>
              {money(r.draft.totalPaise)}
              <p className="text-xs whitespace-nowrap text-ink3">Draft</p>
            </div>
          ) : (
            <span className="text-ink3">—</span>
          ),
      },
      {
        id: 'outstanding',
        header: 'Outstanding',
        align: 'right',
        accessor: (r) => r.invoices.reduce((n, i) => n + i.balance.outstandingPaise, 0),
        sortable: true,
        cell: (r) => (r.invoices.length ? money(r.invoices.reduce((n, i) => n + i.balance.outstandingPaise, 0)) : <span className="text-ink3">—</span>),
      },
      {
        id: 'standing',
        header: 'Payment',
        hideable: false,
        cell: (r) => (r.state === 'invoiced' && r.invoices[0] ? <StandingPill balance={r.invoices[0].balance} size="sm" /> : <span className="text-ink3">—</span>),
      },
      {
        id: 'actions',
        header: '',
        align: 'right',
        hideable: false,
        cell: (r) => (
          <Button
            variant="outline"
            size="sm"
            onClick={(e) => {
              e.stopPropagation()
              setProfile(r)
            }}
          >
            Plan
          </Button>
        ),
      },
    ],
    [],
  )

  if (error) {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-card bg-paper p-4 text-sm text-bad ring-1 ring-line">
        <span>{error}</span>
        <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </Button>
      </div>
    )
  }
  if (!data) return <Skeleton className="h-96 w-full" />

  const monthLabel = formatMonthYear(data.month, 'en')
  const toPrepare = data.rows.filter((r) => r.state === 'needs_draft').length
  const drafts = data.rows.filter((r) => r.state === 'draft').length

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Select value={data.month} onValueChange={pick}>
          <SelectTrigger className="w-48" aria-label="Month">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {data.months.map((m) => (
              <SelectItem key={m} value={m}>
                {formatMonthYear(m, 'en')}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {owner && data.usageStatus === 'closed' && toPrepare > 0 && (
          <Button disabled={preparing} onClick={() => void prepare()}>
            <FilePlus2 aria-hidden />
            Prepare drafts
          </Button>
        )}
      </div>

      <div className="space-y-2 rounded-card bg-paper p-4 text-sm text-ink2 ring-1 ring-line" data-testid="billing-status">
        {data.usageStatus === 'open' ? (
          <p>
            <strong className="font-semibold text-ink">{monthLabel} is still open in Usage &amp; cost.</strong> Invoices bill a closed month, so its
            figures can’t move after they are invoiced.{' '}
            <Link to={`/platform/usage?month=${data.month}`} className="font-semibold text-brand hover:underline">
              Open Usage &amp; cost to close it
            </Link>
            .
          </p>
        ) : (
          <p>
            <strong className="font-semibold text-ink">{monthLabel} is closed</strong>
            {data.usageClosedAt ? ` (${formatInstant(data.usageClosedAt)})` : ''}.{' '}
            {toPrepare > 0
              ? `${toPrepare} ${toPrepare === 1 ? 'school needs its draft prepared' : 'schools need their drafts prepared'}${owner ? ': press “Prepare drafts”.' : '.'}`
              : drafts > 0
                ? `${drafts} ${drafts === 1 ? 'draft waits' : 'drafts wait'} to be read and issued. A draft is not a tax invoice.`
                : 'Every school that is to be invoiced has its invoice.'}
          </p>
        )}
        {data.supplierMissing.length > 0 && (
          <p data-testid="supplier-missing">
            <strong className="font-semibold text-ink">Invoices can be drafted but not issued yet.</strong> Supplier details still to enter:{' '}
            {data.supplierMissing.join('; ')}.{' '}
            <button type="button" className="font-semibold text-brand hover:underline" onClick={onOpenSupplier}>
              Open Supplier details
            </button>
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTileLight label="Invoiced before GST" module="fin" icon={false} value={formatPaise(data.totals.taxablePaise)} sub={`${data.totals.invoices} ${data.totals.invoices === 1 ? 'invoice' : 'invoices'} for ${monthLabel}`} />
        <StatTileLight label="GST" module="rep" icon={false} value={formatPaise(data.totals.taxPaise)} sub="CGST, SGST and IGST on those invoices" />
        <StatTileLight label="Invoiced with GST" module="fin" icon={false} value={formatPaise(data.totals.totalPaise)} sub="Before credit notes" />
        <StatTileLight label="Outstanding" module="hr" icon={false} value={formatPaise(data.totals.outstandingPaise)} sub="After credit notes and payments" />
      </div>

      <DataTable
        label={`Schools and their invoices, ${monthLabel}`}
        data={data.rows}
        columns={columns}
        getRowId={(r) => r.schoolId}
        onRowClick={(r) => open(r, data.month)}
        pagination={false}
        controls={false}
        mobileCard={(r) => (
          <div className="space-y-2">
            <div>
              <p className="font-semibold text-ink">{r.name}</p>
              <p className="text-xs text-ink3">{planText(r)}</p>
            </div>
            <p className="text-sm text-ink">{stateText(r)}</p>
            {r.invoices[0] && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm text-ink tabular-nums">
                  {r.invoices[0].invoiceNo} · {formatPaise(r.invoices[0].totalPaise)}
                </span>
                <StandingPill balance={r.invoices[0].balance} size="sm" />
              </div>
            )}
          </div>
        )}
        emptyState={<EmptyState icon={ReceiptIndianRupee} title="No schools yet" description="Schools appear here once they are onboarded." />}
      />

      <SectionCard title="How an invoice is worked out" aside="The rules this page follows">
        <dl className="grid gap-x-8 gap-y-4 p-4 text-sm lg:grid-cols-2" data-testid="billing-rules">
          {BILLING_RULES.map((rule) => (
            <div key={rule.title}>
              <dt className="font-semibold text-ink">{rule.title}</dt>
              <dd className="mt-0.5 text-ink2">{rule.text}</dd>
            </div>
          ))}
        </dl>
        {!owner && <p className="border-t border-line p-4 text-sm text-ink2">Only a platform owner prepares drafts, issues invoices and records payments.</p>}
      </SectionCard>

      {profile && (
        <SchoolBillingPanel
          schoolId={profile.schoolId}
          canEdit={owner}
          onClose={() => setProfile(null)}
          onSaved={() => setAttempt((n) => n + 1)}
        />
      )}
    </div>
  )
}
