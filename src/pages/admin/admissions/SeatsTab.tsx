import { getSeatMatrix, SEATS_PER_SECTION, type SeatRow } from '@/mock'
import { DataTable, StatusPill, type Column } from '@/components/app'

const sum = (rows: SeatRow[], pick: (r: SeatRow) => number) => rows.reduce((s, r) => s + pick(r), 0)

/** Seat matrix for Classes 1–10 across the whole school, with RTE seats in their own column. */
export function SeatsTab() {
  const rows = getSeatMatrix()

  const columns: Column<SeatRow>[] = [
    { id: 'class', header: 'Class', accessor: (r) => Number(r.className), sortable: true, hideable: false, cell: (r) => <span className="font-semibold text-ink">Class {r.className}</span> },
    { id: 'sections', header: 'Sections', accessor: (r) => r.sections.length, cell: (r) => <span className="text-ink2">{r.sections.join(', ')}</span> },
    { id: 'seats', header: 'Seats', align: 'right', accessor: (r) => r.seats, sortable: true, cell: (r) => <span className="tabular-nums">{r.seats}</span> },
    { id: 'admitted', header: 'Admitted', align: 'right', accessor: (r) => r.admitted, sortable: true, cell: (r) => <span className="tabular-nums">{r.admitted}</span> },
    { id: 'offered', header: 'Offered', align: 'right', accessor: (r) => r.offered, sortable: true, cell: (r) => <span className="tabular-nums">{r.offered}</span> },
    { id: 'waitlist', header: 'Waitlist', align: 'right', accessor: (r) => r.waitlist, sortable: true, cell: (r) => <span className="tabular-nums">{r.waitlist || '—'}</span> },
    {
      id: 'available',
      header: 'Available',
      align: 'right',
      accessor: (r) => r.available,
      sortable: true,
      cell: (r) =>
        r.available === 0 ? (
          <StatusPill variant="bad" size="sm">
            Full
          </StatusPill>
        ) : r.available <= 5 ? (
          <StatusPill variant="warn" size="sm">
            {r.available} left
          </StatusPill>
        ) : (
          <span className="font-semibold text-ink tabular-nums">{r.available}</span>
        ),
    },
    {
      id: 'rte',
      header: 'RTE seats',
      align: 'right',
      accessor: (r) => r.rteSeats,
      cell: (r) => (r.rteSeats ? <span className="tabular-nums">{r.rteFilled} of {r.rteSeats} filled</span> : <span className="text-ink3">—</span>),
    },
  ]

  return (
    <div className="flex flex-col gap-2">
      <DataTable
        label="Seat matrix"
        data={rows}
        columns={columns}
        getRowId={(r) => r.className}
        pagination={false}
        footerRow={{
          class: 'Whole school',
          sections: `${sum(rows, (r) => r.sections.length)} sections`,
          seats: sum(rows, (r) => r.seats),
          admitted: sum(rows, (r) => r.admitted),
          offered: sum(rows, (r) => r.offered),
          waitlist: sum(rows, (r) => r.waitlist),
          available: sum(rows, (r) => r.available),
          rte: `${sum(rows, (r) => r.rteFilled)} of ${sum(rows, (r) => r.rteSeats)}`,
        }}
      />
      <p className="text-xs text-ink3">
        {SEATS_PER_SECTION} seats per section. Available = seats − admitted − offered. RTE seats are 25% of the seats in Classes 1–8. LKG, UKG and Class 11
        have no sections yet, so those enquiries can't be admitted until the sections are set up.
      </p>
    </div>
  )
}
