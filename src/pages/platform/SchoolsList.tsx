import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { School } from 'lucide-react'
import { LIFECYCLE_LABEL, LIFECYCLE_STATES, isLifecycleState } from '@shared/lifecycle'
import type { PlatformSchoolList, PlatformSchoolRow } from '@shared/platform'
import { formatINRPaise, formatNumber } from '@/lib/format'
import { ApiError } from '@/lib/api'
import { platformApi } from '@/lib/platformApi'
import { DataTable, EmptyState, FilterBar, PageHeader, Skeleton, type Column, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { formatDay, formatInstant, StatePill } from './platformUi'

const PAGE_SIZE = 50

/** /platform/schools (PLAT-2): every school with its state, plan, students, activity and go-live date. */
export default function SchoolsList() {
  const navigate = useNavigate()
  const [values, setValues] = useState<FilterValues>({})
  const [query, setQuery] = useState<{ q?: string; state?: string }>({})
  const [page, setPage] = useState(1)
  const [data, setData] = useState<PlatformSchoolList | null>(null)
  const [error, setError] = useState<string>()

  // Search as you type, a moment after the last key.
  useEffect(() => {
    const id = window.setTimeout(() => {
      const next = { q: (values.q as string | undefined)?.trim() || undefined, state: values.state as string | undefined }
      setQuery((prev) => {
        if (prev.q === next.q && prev.state === next.state) return prev
        setPage(1)
        return next
      })
    }, 250)
    return () => window.clearTimeout(id)
  }, [values])

  useEffect(() => {
    let live = true
    const state = query.state && isLifecycleState(query.state) ? query.state : undefined
    platformApi
      .schools({ q: query.q, state, page, pageSize: PAGE_SIZE })
      .then((r) => {
        if (!live) return
        setData(r)
        setError(undefined)
      })
      .catch((e: unknown) => live && setError(e instanceof ApiError ? e.message : 'Could not load the schools.'))
    return () => {
      live = false
    }
  }, [query, page])

  const columns: Column<PlatformSchoolRow>[] = useMemo(
    () => [
      {
        id: 'name',
        header: 'School',
        accessor: (s) => s.name,
        sortable: true,
        cell: (s) => (
          <div className="min-w-0">
            <p className="flex items-center gap-2 font-semibold text-ink">
              <span className="truncate">{s.name}</span>
              {s.isDemo && (
                <span className="rounded-full bg-role-tint px-2 py-0.5 text-[11px] font-bold text-role">Demo</span>
              )}
            </p>
            <p className="text-xs text-ink3">{s.subdomain}</p>
          </div>
        ),
      },
      {
        id: 'state',
        header: 'State',
        accessor: (s) => LIFECYCLE_STATES.indexOf(s.lifecycleState),
        sortable: true,
        cell: (s) => <StatePill state={s.lifecycleState} size="sm" />,
      },
      {
        id: 'plan',
        header: 'Plan',
        accessor: (s) => s.monthlyPricePaise ?? -1,
        sortable: true,
        cell: (s) =>
          s.plan && s.monthlyPricePaise !== null ? (
            <span className="whitespace-nowrap">
              {formatINRPaise(s.monthlyPricePaise)}
              <span className="text-ink3"> / month · {s.plan === 'annual' ? 'Annual' : 'Monthly'}</span>
            </span>
          ) : (
            <span className="text-ink3">{s.isDemo ? 'Demo' : 'Not recorded'}</span>
          ),
      },
      {
        id: 'students',
        header: 'Students',
        align: 'right',
        accessor: (s) => s.students,
        sortable: true,
        cell: (s) => <span className="tabular-nums">{formatNumber(s.students)}</span>,
      },
      {
        id: 'active',
        header: 'Active users (7 days)',
        align: 'right',
        accessor: (s) => s.activeUsers7d,
        sortable: true,
        cell: (s) => <span className="tabular-nums">{formatNumber(s.activeUsers7d)}</span>,
      },
      {
        id: 'activity',
        header: 'Last activity',
        accessor: (s) => s.lastActivityAt ?? '',
        sortable: true,
        cell: (s) => (s.lastActivityAt ? formatInstant(s.lastActivityAt) : <span className="text-ink3">None yet</span>),
      },
      {
        id: 'golive',
        header: 'Go-live',
        accessor: (s) => s.goLiveOn ?? '',
        sortable: true,
        cell: (s) => (s.goLiveOn ? formatDay(s.goLiveOn) : <span className="text-ink3">Not live yet</span>),
      },
    ],
    [],
  )

  const counts = data?.stateCounts
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1

  return (
    <>
      <PageHeader title="Schools" subtitle={data ? `${formatNumber(data.total)} schools` : 'Every school on School OS'} />
      {error && <p className="mb-4 rounded-card bg-paper p-4 text-sm text-bad ring-1 ring-line">{error}</p>}
      {!data && !error ? (
        <Skeleton className="h-96 w-full" />
      ) : data ? (
        <>
          <DataTable
            label="Schools"
            data={data.schools}
            columns={columns}
            getRowId={(s) => s.id}
            onRowClick={(s) => navigate(`/platform/schools/${s.id}`)}
            pagination={false}
            toolbar={
              <FilterBar
                filters={[
                  { type: 'search', id: 'q', label: 'Search', placeholder: 'Search name or subdomain' },
                  {
                    type: 'select',
                    id: 'state',
                    label: 'State',
                    allLabel: 'All states',
                    options: LIFECYCLE_STATES.map((s) => ({
                      value: s,
                      label: `${LIFECYCLE_LABEL[s]}${counts ? ` (${counts[s]})` : ''}`,
                    })),
                  },
                ]}
                values={values}
                onChange={setValues}
              />
            }
            emptyState={
              <EmptyState
                icon={School}
                title="No schools match"
                description="Try another name or subdomain, or show every state."
                action={{ label: 'Clear filters', onClick: () => setValues({}) }}
              />
            }
          />
          {pages > 1 && (
            <div className="mt-4 flex items-center justify-end gap-2 text-sm text-ink2">
              <span>
                Page {page} of {pages}
              </span>
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                Previous
              </Button>
              <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>
                Next
              </Button>
            </div>
          )}
        </>
      ) : null}
    </>
  )
}
