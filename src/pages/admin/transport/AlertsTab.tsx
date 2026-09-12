import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { StatusKey } from '@/lib/design'
import { formatTime } from '@/lib/format'
import { fullName, getRoute, getStudent, getTransportAlertSettings, TRANSPORT_ALERT_LOG, type TransportAlertEntry, type TransportAlertSettings } from '@/mock'
import { useDataStore } from '@/store'
import { DataTable, SectionCard, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

const EVENT: Record<TransportAlertEntry['event'], { variant: StatusKey; label: string }> = {
  arriving: { variant: 'neutral', label: 'Bus arriving' },
  boarded: { variant: 'good', label: 'Boarded' },
  dropped: { variant: 'good', label: 'Dropped' },
  reached_school: { variant: 'neutral', label: 'Reached school' },
  delayed: { variant: 'warn', label: 'Delayed' },
}
const VIA = { app: 'App notification', whatsapp: 'WhatsApp', none: '—' } as const

/** Parent alert settings and this morning's alert log. */
export function AlertsTab() {
  const navigate = useNavigate()
  const saveTransportAlerts = useDataStore((s) => s.saveTransportAlerts)
  const [draft, setDraft] = useState<TransportAlertSettings>(getTransportAlertSettings())
  const set = (patch: Partial<TransportAlertSettings>) => setDraft((d) => ({ ...d, ...patch }))

  const columns: Column<TransportAlertEntry>[] = [
    { id: 'time', header: 'Time', accessor: (e) => e.time, sortable: true, cell: (e) => <span className="whitespace-nowrap tabular-nums">{formatTime(e.time)}</span> },
    { id: 'route', header: 'Route', accessor: (e) => e.routeId, sortable: true, cell: (e) => getRoute(e.routeId)?.name },
    {
      id: 'student',
      header: 'Student',
      cell: (e) => {
        const s = e.studentId ? getStudent(e.studentId) : undefined
        return s ? (
          <button type="button" onClick={() => navigate(`/admin/students/${s.id}`)} className="cursor-pointer rounded-sm font-medium text-ink hover:underline">
            {fullName(s)}
          </button>
        ) : (
          <span className="text-ink3">Whole bus</span>
        )
      },
    },
    {
      id: 'event',
      header: 'Alert',
      accessor: (e) => EVENT[e.event].label,
      sortable: true,
      cell: (e) => (
        <StatusPill variant={EVENT[e.event].variant} size="sm">
          {EVENT[e.event].label}
        </StatusPill>
      ),
    },
    { id: 'detail', header: 'Detail', cell: (e) => <span className="text-ink2">{e.detail}</span> },
    { id: 'via', header: 'Sent by', accessor: (e) => VIA[e.channel] },
  ]

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,5fr)]">
      <SectionCard title="Parent alerts">
        <div className="flex flex-col gap-4 p-5">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="alert-minutes" className="text-ink2">
              Bus arriving
            </Label>
            <Select value={String(draft.arrivingMinutes)} onValueChange={(v) => set({ arrivingMinutes: Number(v) })}>
              <SelectTrigger id="alert-minutes" className="w-full bg-paper">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[5, 10, 15, 20].map((m) => (
                  <SelectItem key={m} value={String(m)}>
                    {m} minutes before the stop
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <label className="flex items-center justify-between gap-3 text-sm text-ink">
            <span>
              Boarded
              <span className="block text-xs text-ink3">When the attendant marks the child on the bus</span>
            </span>
            <Switch checked={draft.boarded} onCheckedChange={(c) => set({ boarded: c })} aria-label="Boarded notifications" />
          </label>
          <label className="flex items-center justify-between gap-3 text-sm text-ink">
            <span>
              Dropped
              <span className="block text-xs text-ink3">When the child gets off at their stop</span>
            </span>
            <Switch checked={draft.dropped} onCheckedChange={(c) => set({ dropped: c })} aria-label="Dropped notifications" />
          </label>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="alert-channel" className="text-ink2">
              Send by
            </Label>
            <Select value={draft.channel} onValueChange={(v) => set({ channel: v as TransportAlertSettings['channel'] })}>
              <SelectTrigger id="alert-channel" className="w-full bg-paper">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="app">App notification</SelectItem>
                <SelectItem value="whatsapp">WhatsApp</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button
            onClick={() => {
              saveTransportAlerts(draft)
              toast.success('Alert settings saved', {
                description: `Arriving ${draft.arrivingMinutes} min before · boarded ${draft.boarded ? 'on' : 'off'} · dropped ${draft.dropped ? 'on' : 'off'}`,
              })
            }}
          >
            Save settings
          </Button>
        </div>
      </SectionCard>

      <section aria-labelledby="alert-log" className="flex flex-col gap-2">
        <h2 id="alert-log" className="text-base font-bold text-ink">
          This morning's alerts
        </h2>
        <DataTable label="Alert log" data={TRANSPORT_ALERT_LOG} columns={columns} getRowId={(e) => e.id} defaultDensity="dense" pageSize={10} />
      </section>
    </div>
  )
}
