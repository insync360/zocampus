import { useEffect, useState } from 'react'
import { formatINR, formatTime } from '@/lib/format'
import { applyTransportChange } from '@/lib/transport'
import { fullName, getFeeAccount, getRoute, getStudent, routes } from '@/mock'
import { useDataStore } from '@/store'
import { SidePanel, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { StudentPicker } from './StudentPicker'

const NO_BUS = 'none'
const signed = (n: number) => (n > 0 ? `+${formatINR(n)}` : n < 0 ? `−${formatINR(-n)}` : formatINR(0))

interface AssignPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Route to start on */
  routeId?: string
  /** Student to start with (e.g. "Move") */
  studentId?: string
}

/** Put a student on a route and stop (or take them off the bus), with a preview of their fee structure before and after. */
export function AssignPanel({ open, onOpenChange, routeId: startRoute, studentId: startStudent }: AssignPanelProps) {
  const assignTransport = useDataStore((s) => s.assignTransport)
  const routeFees = useDataStore((s) => s.routeFees)
  const [studentId, setStudentId] = useState<string | undefined>()
  const [routeId, setRouteId] = useState(NO_BUS)
  const [stop, setStop] = useState('')

  useEffect(() => {
    if (!open) return
    setStudentId(startStudent)
    const start = startRoute ?? NO_BUS
    setRouteId(start)
    setStop(getRoute(start)?.stops[0].name ?? '')
  }, [open, startRoute, startStudent])

  const student = studentId ? getStudent(studentId) : undefined
  const route = routeId === NO_BUS ? undefined : getRoute(routeId)
  const fee = (id?: string) => (id ? (routeFees.find((r) => r.routeId === id)?.amount ?? 0) : 0)
  const account = student ? getFeeAccount(student.id) : undefined
  const change = student && account ? applyTransportChange(account, fee(student.routeId), fee(route?.id)) : undefined
  const unchanged = student ? (student.routeId ?? NO_BUS) === routeId && (!route || student.stopName === stop) : true
  const current = student?.routeId ? getRoute(student.routeId) : undefined
  const transportOf = (a?: { heads: { name: string; amount: number }[] }) => a?.heads.find((h) => h.name === 'Transport')?.amount ?? 0
  const nextBefore = account?.instalments.find((i) => i.name === change?.instalment)
  const nextAfter = change?.account.instalments.find((i) => i.name === change?.instalment)

  function submit() {
    if (!student || unchanged) return
    const applied = assignTransport(student.id, route?.id, route ? stop : undefined) ?? 0
    toast.success(route ? `Assigned to ${route.name}` : 'Taken off the school bus', {
      description: `${fullName(student)}${route ? ` · ${stop}` : ''}${applied ? ` · ${change?.instalment ?? 'fees'} ${signed(applied)}` : ''}`,
    })
    onOpenChange(false)
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title="Assign student to a route"
      description="The transport fee changes for the terms still to come; paid terms stay as they are."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!student || unchanged} onClick={submit}>
            {route ? 'Assign to route' : 'Take off the bus'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="assign-student" className="text-ink2">
            Student
          </Label>
          <StudentPicker
            id="assign-student"
            value={studentId}
            onChange={setStudentId}
            detail={student ? (current ? `Now: ${current.name} · ${student.stopName}` : 'Not on a school bus') : undefined}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="assign-route" className="text-ink2">
              Route
            </Label>
            <Select
              value={routeId}
              onValueChange={(v) => {
                setRouteId(v)
                setStop(getRoute(v)?.stops[0].name ?? '')
              }}
            >
              <SelectTrigger id="assign-route" className="w-full bg-paper">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_BUS}>No school bus</SelectItem>
                {routes.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.name} · {r.area} · {formatINR(fee(r.id))}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="assign-stop" className="text-ink2">
              Stop
            </Label>
            <Select value={stop} onValueChange={setStop} disabled={!route}>
              <SelectTrigger id="assign-stop" className="w-full bg-paper">
                <SelectValue placeholder="—" />
              </SelectTrigger>
              <SelectContent>
                {route?.stops.map((s) => (
                  <SelectItem key={s.name} value={s.name}>
                    {s.name} · pickup {formatTime(s.time)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {student && account && change && (
          <section aria-labelledby="fee-preview" className="rounded-card border border-line">
            <h3 id="fee-preview" className="border-b border-line px-4 py-2.5 text-sm font-bold text-ink">
              Fee structure preview
            </h3>
            <table className="w-full text-sm" data-testid="transport-fee-preview">
              <thead>
                <tr className="text-xs text-ink3">
                  <th scope="col" className="px-4 py-2 text-left font-semibold">
                    &nbsp;
                  </th>
                  <th scope="col" className="px-4 py-2 text-right font-semibold">
                    Now
                  </th>
                  <th scope="col" className="px-4 py-2 text-right font-semibold">
                    After
                  </th>
                </tr>
              </thead>
              <tbody>
                <PreviewRow label="Transport route fee" before={`${formatINR(fee(student.routeId))} a year`} after={`${formatINR(fee(route?.id))} a year`} />
                <PreviewRow label="Transport this year" before={formatINR(transportOf(account))} after={formatINR(transportOf(change.account))} />
                {change.instalment && (
                  <PreviewRow
                    label={change.instalment}
                    before={nextBefore ? formatINR(nextBefore.amount) : '—'}
                    after={nextAfter ? formatINR(nextAfter.amount) : '—'}
                  />
                )}
                <PreviewRow label="Annual fee" before={formatINR(account.annualFee)} after={formatINR(change.account.annualFee)} strong />
                <PreviewRow label="Still due" before={formatINR(account.due)} after={formatINR(change.account.due)} strong />
              </tbody>
            </table>
            <p className="border-t border-line px-4 py-2.5 text-xs text-ink2">
              {change.applied
                ? `${signed(change.applied)} on ${change.instalment}: one of three terms is left, so the difference is a third of a year's fee.`
                : unchanged
                  ? 'Pick a different route or stop to see the change.'
                  : 'No change to the fees (same route fee, or nothing unpaid to reduce).'}
            </p>
          </section>
        )}
      </div>
    </SidePanel>
  )
}

function PreviewRow({ label, before, after, strong }: { label: string; before: string; after: string; strong?: boolean }) {
  const changed = before !== after
  return (
    <tr className="border-t border-line">
      <th scope="row" className={strong ? 'px-4 py-2 text-left font-bold text-ink' : 'px-4 py-2 text-left font-medium text-ink2'}>
        {label}
      </th>
      <td className="px-4 py-2 text-right text-ink2 tabular-nums">{before}</td>
      <td className={changed ? 'px-4 py-2 text-right font-bold text-ink tabular-nums' : 'px-4 py-2 text-right text-ink2 tabular-nums'}>{after}</td>
    </tr>
  )
}
