import { useNavigate } from 'react-router-dom'
import { formatDate, parseISODate } from '@/lib/format'
import { documentStatus, getRoute, getRouteRiders, getStaff, VEHICLES, type BusVehicle } from '@/mock'
import { DataTable, StatusPill, type Column } from '@/components/app'

/** The fleet with capacity, crew and document expiry: expired documents are flagged red, those due within 30 days amber. */
export function VehiclesTab() {
  const navigate = useNavigate()
  const docs = VEHICLES.flatMap((v) => [v.insuranceExpiry, v.fitnessExpiry, v.permitExpiry].map((d) => documentStatus(d).variant))
  const expired = docs.filter((d) => d === 'bad').length
  const dueSoon = docs.filter((d) => d === 'warn').length

  const doc = (iso: string) => {
    const s = documentStatus(iso)
    return (
      <span className="flex flex-col items-start gap-0.5">
        <span className="whitespace-nowrap text-ink">{formatDate(parseISODate(iso), { year: true })}</span>
        {s.variant !== 'good' && (
          <StatusPill variant={s.variant} size="sm">
            {s.label}
          </StatusPill>
        )}
      </span>
    )
  }

  const columns: Column<BusVehicle>[] = [
    {
      id: 'number',
      header: 'Bus',
      accessor: (v) => v.number,
      sortable: true,
      hideable: false,
      cell: (v) => (
        <span>
          <span className="block font-semibold text-ink tabular-nums">{v.number}</span>
          <span className="block text-xs text-ink3">{v.make}</span>
        </span>
      ),
    },
    { id: 'route', header: 'Route', accessor: (v) => v.routeId ?? 'zz', sortable: true, cell: (v) => (v.routeId ? `${getRoute(v.routeId)?.name} · ${getRoute(v.routeId)?.area}` : <span className="text-ink3">Spare</span>) },
    {
      id: 'capacity',
      header: 'Capacity',
      align: 'right',
      accessor: (v) => v.capacity,
      sortable: true,
      cell: (v) => (
        <span className="tabular-nums">
          {v.capacity} seats
          {v.routeId && <span className="block text-xs text-ink3">{getRouteRiders(v.routeId).length} riders</span>}
        </span>
      ),
    },
    {
      id: 'driver',
      header: 'Driver',
      accessor: (v) => v.driverName,
      cell: (v) =>
        v.driverId ? (
          <button type="button" onClick={() => navigate(`/admin/staff/${v.driverId}`)} className="cursor-pointer rounded-sm font-medium text-ink hover:underline">
            {getStaff(v.driverId)?.name ?? v.driverName}
          </button>
        ) : (
          <span className="text-ink2">{v.driverName}</span>
        ),
    },
    { id: 'attendant', header: 'Attendant', accessor: (v) => v.attendantName },
    { id: 'insurance', header: 'Insurance expiry', accessor: (v) => v.insuranceExpiry, sortable: true, cell: (v) => doc(v.insuranceExpiry) },
    { id: 'fitness', header: 'Fitness expiry', accessor: (v) => v.fitnessExpiry, sortable: true, cell: (v) => doc(v.fitnessExpiry) },
    { id: 'permit', header: 'Permit expiry', accessor: (v) => v.permitExpiry, sortable: true, cell: (v) => doc(v.permitExpiry) },
  ]

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-sm text-ink2">
        {expired > 0 && <StatusPill variant="bad">{expired} expired</StatusPill>}
        {dueSoon > 0 && <StatusPill variant="warn">{dueSoon} due within 30 days</StatusPill>}
        <span className="text-ink3">Insurance, fitness and permit dates, checked against today.</span>
      </div>
      <DataTable label="Vehicles" data={VEHICLES} columns={columns} getRowId={(v) => v.id} pagination={false} />
    </div>
  )
}
