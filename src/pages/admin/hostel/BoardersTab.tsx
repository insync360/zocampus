import { useMemo, useState } from 'react'
import { BedDouble, Upload } from 'lucide-react'
import type { ApiHostelLayout } from '@shared/hostel'
import { IMPORT_KIND_DEFS } from '@shared/imports'
import { useDataSource } from '@/data/source'
import { boardersOf, type BoarderRow } from '@/data/hostel/view'
import { DataTable, EmptyState, FilterBar, type Column, type FilterDef, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { ServerImportDialog } from '../imports/ServerImportDialog'

interface Props {
  layout: ApiHostelLayout
  /** hostel.allot (admin, front office): Allot a bed, and Upload boarders. */
  canAllot: boolean
  onAllot: () => void
  onOpenBoarder: (bedId: string) => void
}

const COLUMNS: Column<BoarderRow>[] = [
  { id: 'name', header: 'Boarder', accessor: (r) => r.name, sortable: true, hideable: false, cell: (r) => <span className="font-semibold text-ink">{r.name}</span> },
  { id: 'class', header: 'Class', accessor: (r) => r.classLabel, sortable: true },
  { id: 'building', header: 'Building', accessor: (r) => r.buildingName, sortable: true },
  { id: 'floor', header: 'Floor', accessor: (r) => r.floorName },
  { id: 'room', header: 'Room', accessor: (r) => r.roomNumber, sortable: true },
  { id: 'bed', header: 'Bed', accessor: (r) => r.bedLabel },
]

/** The upload's columns, as the template has them. */
const UPLOAD_COLUMNS = IMPORT_KIND_DEFS.boarders.fields.map((f) => f.header).join(', ')

/** Everyone in a bed now, filtered by building and name, with Allot a bed and the day-one boarders upload. */
export function BoardersTab({ layout, canAllot, onAllot, onOpenBoarder }: Props) {
  const fromApi = useDataSource() === 'api'
  const [filters, setFilters] = useState<FilterValues>({})
  const [uploadOpen, setUploadOpen] = useState(false)
  const rows = useMemo(() => boardersOf(layout), [layout])
  const q = typeof filters.q === 'string' ? filters.q.trim().toLowerCase() : ''
  const shown = rows.filter(
    (r) => (!filters.building || r.buildingId === filters.building) && (!q || r.name.toLowerCase().includes(q) || r.roomNumber.toLowerCase() === q),
  )
  const filterDefs: FilterDef[] = [
    { type: 'search', id: 'q', label: 'Search', placeholder: 'Name or room' },
    { type: 'select', id: 'building', label: 'Building', allLabel: 'All buildings', options: layout.buildings.map((b) => ({ value: b.id, label: b.name })) },
  ]
  const canUpload = canAllot && fromApi
  const actions = canAllot && (
    <div className="flex flex-wrap gap-2">
      {canUpload && (
        <Button variant="outline" onClick={() => setUploadOpen(true)}>
          <Upload className="size-4" aria-hidden /> Upload boarders
        </Button>
      )}
      <Button onClick={onAllot}>Allot a bed</Button>
    </div>
  )

  return (
    <div className="space-y-4">
      {canUpload && (
        <p className="text-sm text-ink2">
          Students already living in the hostel when your school started on ZoCampus? Upload them from a sheet with the columns {UPLOAD_COLUMNS}. They are
          put in their beds without a hostel fee.
        </p>
      )}
      {rows.length === 0 ? (
        <>
          <div className="flex justify-end">{actions}</div>
          <EmptyState
            module="hos"
            icon={BedDouble}
            title="No boarders yet"
            description={canAllot ? 'Allot a bed to a student, or upload the students already living in the hostel.' : 'The office allots beds. Boarders will show here.'}
            action={canAllot ? { label: 'Allot a bed', onClick: onAllot } : undefined}
          />
        </>
      ) : (
        <DataTable
          data={shown}
          columns={COLUMNS}
          getRowId={(r) => r.allotmentId}
          onRowClick={(r) => onOpenBoarder(r.bedId)}
          initialSort={{ id: 'name', dir: 'asc' }}
          label="Boarders"
          toolbar={
            <FilterBar
              filters={filterDefs}
              values={filters}
              onChange={setFilters}
              summary={`${shown.length} of ${rows.length} ${rows.length === 1 ? 'boarder' : 'boarders'}`}
              actions={actions || undefined}
            />
          }
          emptyState={
            <EmptyState compact module="hos" title="No boarder matches" description="Try another name or building." action={{ label: 'Clear filters', onClick: () => setFilters({}) }} />
          }
        />
      )}
      {canUpload && <ServerImportDialog kind="boarders" open={uploadOpen} onOpenChange={setUploadOpen} />}
    </div>
  )
}
