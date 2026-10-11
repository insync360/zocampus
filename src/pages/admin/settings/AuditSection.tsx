import { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ArrowRight, FileSpreadsheet } from 'lucide-react'
import { ApiError } from '@/lib/api'
import { formatDateTime } from '@/lib/format'
import { settingsApi } from '@/lib/settingsApi'
import { getAuditLog, TODAY_ISO, type AuditEntry } from '@/mock'
import { useSession } from '@/store'
import { DataTable, EmptyState, FilterBar, Skeleton, toast, type Column, type FilterDef, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { toAuditRow } from './auditRows'
import { SectionHeading } from './shared'

type Loaded = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; log: AuditEntry[]; more: boolean }

/** Signed in: the school's audit log from the API (newest first). Dev switcher: the mock store's, as before. */
function useAuditLog(): Loaded & { retry: () => void } {
  const server = useSession((s) => s.source === 'server')
  const [remote, setRemote] = useState<Loaded>({ status: 'loading' })
  const load = useCallback(() => {
    setRemote({ status: 'loading' })
    settingsApi
      .recentAudit()
      .then(({ entries, more }) => setRemote({ status: 'ready', log: entries.map(toAuditRow), more }))
      .catch((e: unknown) => setRemote({ status: 'error', message: e instanceof ApiError ? e.message : 'Could not load the audit log.' }))
  }, [])
  useEffect(() => {
    if (server) load()
  }, [server, load])
  if (!server) return { status: 'ready', log: getAuditLog(), more: false, retry: load }
  return { ...remote, retry: load }
}

/** Every recorded change: time, user, action, item, before → after. */
export function AuditSection() {
  const loaded = useAuditLog()
  const log = loaded.status === 'ready' ? loaded.log : []
  // ?area= opens the log on one area (Settings → Support access links here with "Support access").
  const [params] = useSearchParams()
  const [values, setValues] = useState<FilterValues>(() => ({ area: params.get('area') ?? undefined }))
  const users = [...new Set(log.map((e) => e.user))].sort()
  const areas = [...new Set([...log.map((e) => e.area), ...(typeof values.area === 'string' ? [values.area] : [])])].sort()
  const FILTERS: FilterDef[] = [
    { type: 'search', id: 'q', placeholder: 'Search action, item or person' },
    { type: 'select', id: 'user', label: 'User', options: users.map((u) => ({ value: u, label: u })) },
    { type: 'select', id: 'area', label: 'Area', options: areas.map((a) => ({ value: a, label: a })) },
  ]
  const q = typeof values.q === 'string' ? values.q.trim().toLowerCase() : ''
  const rows = log.filter(
    (e) =>
      (!q || [e.action, e.entity, e.user, e.before, e.after].some((x) => x?.toLowerCase().includes(q))) &&
      (!values.user || e.user === values.user) &&
      (!values.area || e.area === values.area),
  )

  const columns: Column<AuditEntry>[] = [
    { id: 'at', header: 'Time', accessor: (e) => e.at, sortable: true, hideable: false, cell: (e) => <span className="whitespace-nowrap">{formatDateTime(e.at, TODAY_ISO)}</span> },
    { id: 'user', header: 'User', accessor: (e) => e.user, sortable: true },
    { id: 'area', header: 'Area', accessor: (e) => e.area, sortable: true },
    { id: 'action', header: 'Action', accessor: (e) => e.action, sortable: true, cell: (e) => <span className="font-semibold text-ink">{e.action}</span> },
    { id: 'entity', header: 'Item', accessor: (e) => e.entity },
    {
      id: 'change',
      header: 'Before → after',
      cell: (e) =>
        e.before || e.after ? (
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="text-ink3">{e.before ?? '—'}</span>
            <ArrowRight className="size-3.5 text-ink3" aria-label="changed to" />
            <span className="font-medium text-ink">{e.after ?? '—'}</span>
          </span>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
  ]

  const heading = (
    <SectionHeading
      title="Audit log"
      description={`${loaded.status === 'ready' && loaded.more ? `The newest ${log.length.toLocaleString('en-IN')}` : log.length.toLocaleString('en-IN')} changes recorded, newest first. Settings, modules, permissions, users and integrations all write here.`}
    />
  )
  if (loaded.status === 'loading') {
    return (
      <>
        {heading}
        <Skeleton className="h-96 w-full rounded-card" />
      </>
    )
  }
  if (loaded.status === 'error') {
    return (
      <>
        {heading}
        <EmptyState compact title="Couldn't load the audit log" description={loaded.message} action={{ label: 'Try again', onClick: loaded.retry }} />
      </>
    )
  }

  return (
    <>
      {heading}
      <DataTable
        label="Audit log"
        data={rows}
        columns={columns}
        getRowId={(e) => e.id}
        defaultDensity="dense"
        pageSize={15}
        toolbar={
          <FilterBar
            filters={FILTERS}
            values={values}
            onChange={setValues}
            actions={
              <Button variant="outline" onClick={() => toast.success('Audit log exported', { description: `audit-log-${TODAY_ISO}.xlsx · ${rows.length} ${rows.length === 1 ? 'entry' : 'entries'}` })}>
                <FileSpreadsheet />
                Export
              </Button>
            }
          />
        }
        emptyState={<EmptyState compact title={q ? `No changes match "${String(values.q).trim()}"` : 'No changes match these filters'} description="Clear the filters to see the whole log." action={{ label: 'Clear filters', onClick: () => setValues({}) }} />}
      />
    </>
  )
}
