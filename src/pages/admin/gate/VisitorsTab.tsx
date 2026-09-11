import { useEffect, useState } from 'react'
import { LogIn, LogOut } from 'lucide-react'
import { formatTime } from '@/lib/format'
import { getVisitors, NOW_TIME, type VisitorEntry } from '@/mock'
import { useDataStore } from '@/store'
import { DataTable, EmptyState, FilterBar, SidePanel, StatusPill, toast, type Column, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const PURPOSES = ['Parent meeting', 'Admission enquiry', 'Delivery', 'Maintenance', 'Interview', 'Official visit', 'Other']

/** Today's visitor log: check in at the gate (badge and time), check out when they leave. */
export function VisitorsTab() {
  const checkOutVisitor = useDataStore((s) => s.checkOutVisitor)
  const [filters, setFilters] = useState<FilterValues>({})
  const [adding, setAdding] = useState(false)
  const rows = getVisitors().filter((v) => !filters.inside || !v.outAt)

  const columns: Column<VisitorEntry>[] = [
    { id: 'badge', header: 'Badge', accessor: (v) => v.badgeNo, sortable: true, cell: (v) => <span className="font-semibold tabular-nums">{v.badgeNo}</span> },
    {
      id: 'name',
      header: 'Visitor',
      accessor: (v) => v.name,
      sortable: true,
      hideable: false,
      cell: (v) => (
        <span>
          <span className="block font-semibold text-ink">{v.name}</span>
          <span className="block text-xs text-ink3 tabular-nums">{v.phone}</span>
        </span>
      ),
    },
    { id: 'purpose', header: 'Purpose', accessor: (v) => v.purpose, sortable: true },
    { id: 'meeting', header: 'Meeting', accessor: (v) => v.meeting },
    { id: 'in', header: 'In', accessor: (v) => v.inAt, sortable: true, cell: (v) => <span className="tabular-nums">{formatTime(v.inAt)}</span> },
    {
      id: 'out',
      header: 'Out',
      accessor: (v) => v.outAt ?? '99:99',
      sortable: true,
      cell: (v) =>
        v.outAt ? (
          <span className="tabular-nums">{formatTime(v.outAt)}</span>
        ) : (
          <StatusPill variant="warn" size="sm">
            Inside
          </StatusPill>
        ),
    },
    {
      id: 'action',
      header: '',
      align: 'right',
      hideable: false,
      cell: (v) =>
        v.outAt ? null : (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              checkOutVisitor(v.id)
              toast.success('Visitor checked out', { description: `${v.name} · badge ${v.badgeNo} · ${formatTime(NOW_TIME)}` })
            }}
          >
            <LogOut />
            Check out
          </Button>
        ),
    },
  ]

  return (
    <div className="flex flex-col gap-3">
      <DataTable
        label="Visitor log"
        data={rows}
        columns={columns}
        getRowId={(v) => v.id}
        initialSort={{ id: 'in', dir: 'desc' }}
        pagination={false}
        toolbar={
          <FilterBar
            filters={[{ type: 'toggle', id: 'inside', label: 'Inside now' }]}
            values={filters}
            onChange={setFilters}
            actions={
              <Button onClick={() => setAdding(true)}>
                <LogIn />
                Check in visitor
              </Button>
            }
          />
        }
        emptyState={<EmptyState compact module="ops" title="Nobody inside" description="Visitors who are still in the school appear here." action={{ label: 'Show everyone', onClick: () => setFilters({}) }} />}
      />
      <CheckInPanel open={adding} onOpenChange={setAdding} />
    </div>
  )
}

function CheckInPanel({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const checkInVisitor = useDataStore((s) => s.checkInVisitor)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [purpose, setPurpose] = useState(PURPOSES[0])
  const [meeting, setMeeting] = useState('')
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (!open) return
    setName('')
    setPhone('')
    setPurpose(PURPOSES[0])
    setMeeting('')
    setTouched(false)
  }, [open])

  const errors = {
    name: !name.trim() ? 'Enter the visitor’s name.' : '',
    phone: phone.length !== 10 ? 'Enter a 10-digit mobile number.' : '',
    meeting: !meeting.trim() ? 'Who are they meeting?' : '',
  }

  function save() {
    setTouched(true)
    if (Object.values(errors).some(Boolean)) return
    const v = checkInVisitor({ name: name.trim(), phone: `+91 ${phone.slice(0, 5)} ${phone.slice(5)}`, purpose, meeting: meeting.trim() })
    toast.success('Visitor checked in', { description: `${v.name} · badge ${v.badgeNo} · ${formatTime(v.inAt)}` })
    onOpenChange(false)
  }

  const error = (text: string) => touched && text && <p className="text-xs font-medium text-bad">{text}</p>

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Check in a visitor"
      description={`Checked in at ${formatTime(NOW_TIME)} with the next visitor badge.`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save}>Check in</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="vis-name" className="text-ink2">
            Name
          </Label>
          <Input id="vis-name" value={name} onChange={(e) => setName(e.target.value.slice(0, 60))} />
          {error(errors.name)}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="vis-phone" className="text-ink2">
            Mobile number
          </Label>
          <Input id="vis-phone" inputMode="numeric" value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))} />
          {error(errors.phone)}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="vis-purpose" className="text-ink2">
            Purpose
          </Label>
          <Select value={purpose} onValueChange={setPurpose}>
            <SelectTrigger id="vis-purpose" className="w-full bg-paper">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PURPOSES.map((p) => (
                <SelectItem key={p} value={p}>
                  {p}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="vis-meeting" className="text-ink2">
            Meeting
          </Label>
          <Input id="vis-meeting" value={meeting} onChange={(e) => setMeeting(e.target.value.slice(0, 60))} placeholder="e.g. Priya Sharma (10-A)" />
          {error(errors.meeting)}
        </div>
      </div>
    </SidePanel>
  )
}
