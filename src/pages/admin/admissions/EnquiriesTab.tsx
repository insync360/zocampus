import { useState } from 'react'
import { Plus, UserCheck } from 'lucide-react'
import { formatDate, formatDayMonth, formatTime, parseISODate } from '@/lib/format'
import { enquiryReceivedOn, type Enquiry } from '@/mock'
import { filterEnquiries, leadAreas, type EnquiryFilters } from '@/data/admissions/view'
import { DataTable, EmptyState, FilterBar, StatusPill, type Column, type FilterDef, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { CLASS_OPTIONS, classLabel, SOURCE_META, sourcesFor, STAGE_LABEL } from './meta'
import { AssignDialog } from './AssignDialog'
import { useAdmissions } from './source'

/**
 * Every enquiry in a table, with filters and "New enquiry". A row opens the detail panel. Selecting rows offers
 * "Assign to" (Phase 4): for a real school, to anyone who can own leads (field people marked), with Unassigned,
 * area and PIN code filters to help choose.
 */
export function EnquiriesTab({ onOpen, onNew }: { onOpen: (id: string) => void; onNew: () => void }) {
  const view = useAdmissions()
  const { real, owners, isFollowUpOverdue, ownerName, canAssign } = view
  const [filters, setFilters] = useState<FilterValues>({})
  const [assigning, setAssigning] = useState<string[] | null>(null)
  const all = view.getEnquiries()
  const q = String(filters.q ?? '')
  const rows = filterEnquiries(
    all,
    {
      q,
      source: filters.source as string | undefined,
      owner: filters.owner as string | undefined,
      class: filters.class as string | undefined,
      overdue: Boolean(filters.overdue),
      unassigned: Boolean(filters.unassigned),
      area: filters.area as string | undefined,
      pin: filters.pin as string | undefined,
    } satisfies EnquiryFilters,
    isFollowUpOverdue,
  )

  const areas = real ? leadAreas(all) : []
  const FILTERS: FilterDef[] = [
    { type: 'search', id: 'q', placeholder: 'Child or parent name' },
    { type: 'select', id: 'source', label: 'Source', options: sourcesFor(real).map((value) => ({ value, label: SOURCE_META[value].label })) },
    { type: 'select', id: 'owner', label: 'Assigned to', options: owners.map((o) => ({ value: o.id, label: o.name })) },
    { type: 'select', id: 'class', label: 'Class', options: CLASS_OPTIONS.map((c) => ({ value: c, label: classLabel(c) })) },
    ...(real
      ? ([
          { type: 'toggle', id: 'unassigned', label: 'Unassigned' },
          ...(areas.length ? [{ type: 'select', id: 'area', label: 'Area', options: areas.map((a) => ({ value: a, label: a })) } as FilterDef] : []),
          { type: 'search', id: 'pin', label: 'PIN code', placeholder: 'PIN code' },
        ] satisfies FilterDef[])
      : []),
    { type: 'toggle', id: 'overdue', label: 'Overdue follow-ups' },
  ]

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
          <span className="block text-xs text-ink3">{real ? (e.lead?.reopened ? 'Reopened' : e.lead?.admissionYear) : e.id.toUpperCase()}</span>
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
    ...(real
      ? ([
          {
            id: 'area',
            header: 'Area',
            accessor: (e) => e.lead?.area ?? '',
            sortable: true,
            cell: (e) =>
              e.lead?.area || e.lead?.pinCode ? (
                <span>
                  <span className="block text-ink">{e.lead.area ?? '—'}</span>
                  {e.lead.pinCode && <span className="block text-xs text-ink3 tabular-nums">{e.lead.pinCode}</span>}
                </span>
              ) : (
                <span className="text-ink3">—</span>
              ),
          },
        ] satisfies Column<Enquiry>[])
      : []),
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
    {
      id: 'owner',
      header: 'Assigned to',
      accessor: (e) => ownerName(e) ?? '',
      sortable: true,
      cell: (e) => {
        const name = ownerName(e)
        return name ? <span className="text-ink">{name}</span> : <span className="text-ink3">Unassigned</span>
      },
    },
    {
      id: 'followUp',
      header: 'Next follow-up',
      accessor: (e) => (e.stage === 'admitted' || e.stage === 'lost' || !e.nextFollowUp ? null : `${e.nextFollowUp}T${e.followUpTime ?? ''}`),
      sortable: true,
      cell: (e) =>
        e.stage === 'admitted' || e.stage === 'lost' || !e.nextFollowUp ? (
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
    ...(real
      ? []
      : ([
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
        ] satisfies Column<Enquiry>[])),
    { id: 'received', header: 'Received', accessor: (e) => enquiryReceivedOn(e), sortable: true, cell: (e) => formatDayMonth(parseISODate(enquiryReceivedOn(e))) },
  ]

  return (
    <>
      <DataTable
        label="Enquiries"
        data={rows}
        columns={columns}
        getRowId={(e) => e.id}
        onRowClick={(e) => onOpen(e.id)}
        initialSort={{ id: 'followUp', dir: 'asc' }}
        pageSize={25}
        selectable={canAssign}
        bulkActions={canAssign ? [{ label: (sel) => `Assign to… (${sel.length})`, icon: UserCheck, onClick: (sel) => setAssigning(sel.map((e) => e.id)) }] : []}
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
            title={all.length ? (q.trim() ? `No enquiries match "${q.trim()}"` : 'No enquiries match these filters') : 'No enquiries yet'}
            description={all.length ? 'Clear the filters to see every enquiry.' : real ? 'Add the first enquiry, or record a home visit in the ZoCampus app.' : 'Add the first enquiry from a call, walk-in or the website.'}
            action={all.length ? { label: 'Clear filters', onClick: () => setFilters({}) } : { label: 'New enquiry', onClick: onNew }}
          />
        }
      />
      <AssignDialog leadIds={assigning ?? []} open={assigning !== null} onOpenChange={(o) => !o && setAssigning(null)} />
    </>
  )
}
