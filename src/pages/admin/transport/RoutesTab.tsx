import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { UserPlus } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatINR, formatTime } from '@/lib/format'
import { fullName, getRouteFees, getRouteRiders, getStaff, getVehicleForRoute, sectionLabel } from '@/mock'
import { DataTable, EmptyState, MoneyText, SectionCard, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { AssignPanel } from './AssignPanel'

type RouteRow = ReturnType<typeof getRouteFees>[number]

/** Routes with stop and rider counts; the selected route shows its ordered stops and the students at each stop. */
export function RoutesTab() {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [assign, setAssign] = useState<{ open: boolean; studentId?: string }>({ open: false })
  const rows = getRouteFees()
  const selected = rows.find((r) => r.route.id === params.get('route')) ?? rows[0]
  const riders = selected ? getRouteRiders(selected.route.id) : []

  const select = (routeId: string) =>
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev)
        p.set('route', routeId)
        return p
      },
      { replace: true },
    )

  const driverCell = (routeId: string) => {
    const v = getVehicleForRoute(routeId)
    if (!v) return <span className="text-ink3">—</span>
    return v.driverId ? (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          navigate(`/admin/staff/${v.driverId}`)
        }}
        className="cursor-pointer rounded-sm font-medium text-ink hover:underline"
      >
        {getStaff(v.driverId)?.name ?? v.driverName}
      </button>
    ) : (
      <span className="text-ink2">{v.driverName}</span>
    )
  }

  const columns: Column<RouteRow>[] = [
    {
      id: 'route',
      header: 'Route',
      accessor: (r) => r.route.id,
      sortable: true,
      hideable: false,
      cell: (r) => (
        <span>
          <span className="block font-semibold text-ink">{r.route.name}</span>
          <span className="block text-xs text-ink3">{r.route.area}</span>
        </span>
      ),
    },
    { id: 'vehicle', header: 'Bus', accessor: (r) => r.route.vehicleNo, cell: (r) => <span className="tabular-nums">{r.route.vehicleNo}</span> },
    { id: 'driver', header: 'Driver', cell: (r) => driverCell(r.route.id) },
    { id: 'stops', header: 'Stops', align: 'right', accessor: (r) => r.route.stops.length, sortable: true },
    { id: 'students', header: 'Students', align: 'right', accessor: (r) => r.students, sortable: true, cell: (r) => <span className="font-semibold tabular-nums">{r.students}</span> },
    { id: 'fee', header: 'Annual fee', align: 'right', accessor: (r) => r.amount, sortable: true, cell: (r) => <MoneyText amount={r.amount} /> },
  ]

  return (
    <div className="flex flex-col gap-4">
      <DataTable
        label="Bus routes"
        data={rows}
        columns={columns}
        getRowId={(r) => r.route.id}
        onRowClick={(r) => select(r.route.id)}
        rowClassName={(r) => (r.route.id === selected?.route.id ? 'bg-role-tint hover:bg-role-tint' : undefined)}
        pagination={false}
        controls={false}
        toolbar={<p className="pt-2 text-sm text-ink3">Click a route to see its stops and riders. Fees come from Fees → Structure.</p>}
      />

      {selected && (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <SectionCard title={`Stops · ${selected.route.name}`} aside={`${selected.route.area} · ${selected.route.vehicleNo}`}>
            <ol className="divide-y divide-line">
              {selected.route.stops.map((s, i) => {
                const count = riders.filter((st) => st.stopName === s.name).length
                return (
                  <li key={s.name} className="flex items-center gap-3 px-5 py-3 text-sm">
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-ops-tint text-xs font-bold text-ops">{i + 1}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-ink">{s.name}</span>
                      <span className="block text-xs text-ink3">
                        Pickup {formatTime(s.time)} · {formatINR(selected.amount)} a year
                      </span>
                    </span>
                    <span className="text-xs text-ink2 tabular-nums">
                      {count} {count === 1 ? 'student' : 'students'}
                    </span>
                  </li>
                )
              })}
            </ol>
            <p className="border-t border-line px-5 py-2.5 text-xs text-ink3">Every stop on a route pays the route fee.</p>
          </SectionCard>

          <SectionCard
            title="Students by stop"
            aside={`${riders.length} on ${selected.route.name}`}
            action={
              <Button size="sm" onClick={() => setAssign({ open: true })}>
                <UserPlus />
                Assign student
              </Button>
            }
          >
            {riders.length === 0 ? (
              <EmptyState
                compact
                module="ops"
                title={`No students on ${selected.route.name} yet`}
                description="Assign a student to a stop; their transport fee updates for the rest of the year."
                action={{ label: 'Assign student', onClick: () => setAssign({ open: true }) }}
              />
            ) : (
              <div className="divide-y divide-line">
                {selected.route.stops.map((s) => {
                  const atStop = riders.filter((st) => st.stopName === s.name)
                  if (!atStop.length) return null
                  return (
                    <div key={s.name} className="px-5 py-3">
                      <p className="mb-1.5 text-xs font-bold tracking-wide text-ink3 uppercase">
                        {s.name} · {formatTime(s.time)}
                      </p>
                      <ul className="grid grid-cols-2 gap-x-4 gap-y-1">
                        {atStop.map((st) => (
                          <li key={st.id} className={cn('flex items-center justify-between gap-2 text-sm')}>
                            <button type="button" onClick={() => navigate(`/admin/students/${st.id}`)} className="min-w-0 cursor-pointer truncate rounded-sm text-left text-ink hover:underline">
                              {fullName(st)} <span className="text-ink3">· {sectionLabel(st.sectionId)}</span>
                            </button>
                            <Button variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-xs" onClick={() => setAssign({ open: true, studentId: st.id })}>
                              Move
                            </Button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )
                })}
              </div>
            )}
          </SectionCard>
        </div>
      )}

      <AssignPanel open={assign.open} onOpenChange={(o) => setAssign((a) => ({ ...a, open: o }))} routeId={selected?.route.id} studentId={assign.studentId} />
    </div>
  )
}
