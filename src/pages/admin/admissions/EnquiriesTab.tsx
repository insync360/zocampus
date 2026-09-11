import { useState } from 'react'
import { Plus } from 'lucide-react'
import { formatDate, formatDayMonth, formatTime, parseISODate } from '@/lib/format'
import { COUNSELLOR_IDS, enquiryReceivedOn, getEnquiries, getStaff, isFollowUpOverdue, type Enquiry } from '@/mock'
import { DataTable, EmptyState, FilterBar, StatusPill, type Column, type FilterDef, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { CLASS_OPTIONS, classLabel, SOURCE_META, STAGE_LABEL } from './meta'

const FILTERS: FilterDef[] = [
  { type: 'search', id: 'q', placeholder: 'Child or parent name' },
  { type: 'select', id: 'source', label: 'Source', options: Object.entries(SOURCE_META).map(([value, s]) => ({ value, label: s.label })) },
  { type: 'select', id: 'counsellor', label: 'Counsellor', options: COUNSELLOR_IDS.map((id) => ({ value: id, label: getStaff(id)?.name ?? id })) },
  { type: 'select', id: 'class', label: 'Class', options: CLASS_OPTIONS.map((c) => ({ value: c, label: classLabel(c) })) },
  { type: 'toggle', id: 'overdue', label: 'Overdue follow-ups' },
]

/** Every enquiry in a table, with filters and "New enquiry". A row opens the detail panel. */
export function EnquiriesTab({ onOpen, onNew }: { onOpen: (id: string) => void; onNew: () => void }) {
  const [filters, setFilters] = useState<FilterValues>({})
  const all = getEnquiries()
  const q = String(filters.q ?? '').toLowerCase()
  const rows = all.filter(
    (e) =>
      (!q || `${e.childName} ${e.guardianName}`.toLowerCase().includes(q)) &&
      (!filters.source || e.source === filters.source) &&
      (!filters.counsellor || e.counsellorId === filters.counsellor) &&
      (!filters.class || e.classApplying === filters.class) &&
      (!filters.overdue || isFollowUpOverdue(e)),
  )

  const columns: Column<Enquiry>[] = [
    {
      id: 'child',
      header: 'Child',
      accessor: (e) => e.childName,
      sortable: true,
      hideable: false,
      cell: (e) => (
        <span>
          <span className="block font-semibold text-ink">{e.childName}</span>
          <span className="block text-xs text-ink3">{e.id.toUpperCase()}</span>
        </span>
      ),
    },
    { id: 'class', header: 'Class', accessor: (e) => CLASS_OPTIONS.indexOf(e.classApplying), sortable: true, cell: (e) => classLabel(e.classApplying) },
    {
      id: 'guardian',
      header: 'Parent',
      accessor: (e) => e.guardianName,
      cell: (e) => (
        <span>
          <span className="block text-ink">{e.guardianName}</span>
          <span className="block text-xs whitespace-nowrap text-ink3 tabular-nums">{e.phone}</span>
        </span>
      ),
    },
    {
      id: 'source',
      header: 'Source',
      accessor: (e) => SOURCE_META[e.source].label,
      sortable: true,
      cell: (e) => {
        const s = SOURCE_META[e.source]
        return (
          <span className="inline-flex items-center gap-1.5 text-ink2">
            <s.icon className="size-4 text-ink3" aria-hidden />
            {s.label}
          </span>
        )
      },
    },
    {
      id: 'stage',
      header: 'Stage',
      accessor: (e) => STAGE_LABEL[e.stage],
      sortable: true,
      cell: (e) => (
        <StatusPill variant={e.stage === 'admitted' ? 'good' : 'neutral'} size="sm">
          {STAGE_LABEL[e.stage]}
        </StatusPill>
      ),
    },
    { id: 'counsellor', header: 'Counsellor', accessor: (e) => getStaff(e.counsellorId)?.name ?? e.counsellorId, sortable: true },
    {
      id: 'followUp',
      header: 'Next follow-up',
      accessor: (e) => (e.stage === 'admitted' || e.stage === 'lost' ? null : `${e.nextFollowUp}T${e.followUpTime ?? ''}`),
      sortable: true,
      cell: (e) =>
        e.stage === 'admitted' || e.stage === 'lost' ? (
          <span className="text-ink3">—</span>
        ) : isFollowUpOverdue(e) ? (
          <StatusPill variant="bad" size="sm">
            Overdue · {formatDayMonth(parseISODate(e.nextFollowUp))}
          </StatusPill>
        ) : (
          <span className="whitespace-nowrap">
            {formatDate(parseISODate(e.nextFollowUp))}
            {e.followUpTime && <span className="text-ink3">, {formatTime(e.followUpTime)}</span>}
          </span>
        ),
    },
    {
      id: 'docs',
      header: 'Documents',
      align: 'right',
      accessor: (e) => e.documents.filter((d) => d.received).length,
      sortable: true,
      cell: (e) => (
        <span className="tabular-nums">
          {e.documents.filter((d) => d.received).length}/{e.documents.length}
        </span>
      ),
    },
    { id: 'received', header: 'Received', accessor: (e) => enquiryReceivedOn(e), sortable: true, cell: (e) => formatDayMonth(parseISODate(enquiryReceivedOn(e))) },
  ]

  return (
    <DataTable
      label="Enquiries"
      data={rows}
      columns={columns}
      getRowId={(e) => e.id}
      onRowClick={(e) => onOpen(e.id)}
      initialSort={{ id: 'followUp', dir: 'asc' }}
      pageSize={25}
      toolbar={
        <FilterBar
          filters={FILTERS}
          values={filters}
          onChange={setFilters}
          actions={
            <Button onClick={onNew}>
              <Plus />
              New enquiry
            </Button>
          }
        />
      }
      emptyState={
        <EmptyState
          compact
          module="adm"
          title={all.length ? (q.trim() ? `No enquiries match "${String(filters.q).trim()}"` : 'No enquiries match these filters') : 'No enquiries yet'}
          description={all.length ? 'Clear the filters to see every enquiry.' : 'Add the first enquiry from a call, walk-in or the website.'}
          action={all.length ? { label: 'Clear filters', onClick: () => setFilters({}) } : { label: 'New enquiry', onClick: onNew }}
        />
      }
    />
  )
}
