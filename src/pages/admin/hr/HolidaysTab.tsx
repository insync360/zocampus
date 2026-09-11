import { useEffect, useState } from 'react'
import { Info, Pencil, Plus, Trash2 } from 'lucide-react'
import { formatDate, formatMonthYear, parseISODate } from '@/lib/format'
import { getHolidays, getWorkingDays, school, type Holiday } from '@/mock'
import { useDataStore } from '@/store'
import { ConfirmDialog, DataTable, EmptyState, SidePanel, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { HOLIDAY_KINDS, OPEN_MONTH } from './meta'

const day = (iso: string) => formatDate(parseISODate(iso), { year: true })
/** The academic year runs April to March ("2026-27" → 1 Apr 2026 to 31 Mar 2027). */
const YEAR_START = `${school.academicYear.slice(0, 4)}-04-01`
const YEAR_END = `${Number(school.academicYear.slice(0, 4)) + 1}-03-31`

/** The academic year's holiday list (editable). Holidays aren't working days, so they're left out of LOP and attendance. */
export function HolidaysTab() {
  const removeHoliday = useDataStore((s) => s.removeHoliday)
  const [editing, setEditing] = useState<{ holiday?: Holiday; open: boolean }>({ open: false })
  const [removing, setRemoving] = useState<Holiday | null>(null)
  const holidays = getHolidays()

  const columns: Column<Holiday>[] = [
    {
      id: 'date',
      header: 'Date',
      accessor: (h) => h.date,
      sortable: true,
      hideable: false,
      cell: (h) => <span className="whitespace-nowrap font-medium text-ink">{h.endDate ? `${day(h.date)} – ${day(h.endDate)}` : day(h.date)}</span>,
    },
    { id: 'name', header: 'Holiday', accessor: (h) => h.name, sortable: true },
    { id: 'kind', header: 'Type', accessor: (h) => h.kind, sortable: true, cell: (h) => <StatusPill size="sm">{h.kind}</StatusPill> },
    {
      id: 'actions',
      header: '',
      align: 'right',
      hideable: false,
      cell: (h) => (
        <span className="inline-flex gap-1">
          <Button size="sm" variant="ghost" aria-label={`Edit ${h.name}`} onClick={() => setEditing({ holiday: h, open: true })}>
            <Pencil />
            Edit
          </Button>
          <Button size="sm" variant="ghost" aria-label={`Remove ${h.name}`} onClick={() => setRemoving(h)}>
            <Trash2 />
            Remove
          </Button>
        </span>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <p className="flex flex-1 items-start gap-2 rounded-control bg-paper2 px-3 py-2 text-sm text-ink2">
          <Info className="mt-0.5 size-4 shrink-0 text-ink3" aria-hidden />
          Holidays aren't working days, so they're left out of LOP and attendance calculations. {formatMonthYear(OPEN_MONTH)} has {getWorkingDays(OPEN_MONTH)} working
          days.
        </p>
        <Button onClick={() => setEditing({ open: true })}>
          <Plus />
          Add holiday
        </Button>
      </div>
      <DataTable
        label={`Holidays ${school.academicYear}`}
        data={holidays}
        columns={columns}
        getRowId={(h) => h.id}
        initialSort={{ id: 'date', dir: 'asc' }}
        pagination={false}
        controls={false}
        emptyState={
          <EmptyState compact module="hr" title="No holidays yet" description="Add the year's holidays so LOP and attendance leave them out." action={{ label: 'Add holiday', onClick: () => setEditing({ open: true }) }} />
        }
      />

      <HolidayPanel holiday={editing.holiday} open={editing.open} onOpenChange={(o) => setEditing((e) => ({ ...e, open: o }))} />
      <ConfirmDialog
        open={Boolean(removing)}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={removing ? `Remove ${removing.name}?` : 'Remove holiday?'}
        description="The day becomes a working day again for LOP and attendance."
        confirmLabel="Remove holiday"
        tone="destructive"
        onConfirm={() => {
          if (!removing) return
          removeHoliday(removing.id)
          toast.success('Holiday removed', { description: `${removing.name} · ${day(removing.date)}` })
        }}
      />
    </div>
  )
}

function HolidayPanel({ holiday, open, onOpenChange }: { holiday?: Holiday; open: boolean; onOpenChange: (open: boolean) => void }) {
  const saveHoliday = useDataStore((s) => s.saveHoliday)
  const [date, setDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const [name, setName] = useState('')
  const [kind, setKind] = useState<Holiday['kind']>('Festival')
  const [touched, setTouched] = useState(false)

  useEffect(() => {
    if (!open) return
    setDate(holiday?.date ?? '')
    setEndDate(holiday?.endDate ?? '')
    setName(holiday?.name ?? '')
    setKind(holiday?.kind ?? 'Festival')
    setTouched(false)
  }, [open, holiday])

  const errors = {
    date: !date ? 'Choose a date.' : date < YEAR_START || date > YEAR_END ? `Pick a date in ${school.academicYear} (April to March).` : '',
    endDate: endDate && endDate < date ? 'The last day is before the first.' : '',
    name: !name.trim() ? 'Name the holiday.' : '',
  }

  function save() {
    setTouched(true)
    if (errors.date || errors.endDate || errors.name) return
    saveHoliday({ id: holiday?.id, date, endDate: endDate && endDate !== date ? endDate : undefined, name: name.trim(), kind })
    toast.success(holiday ? 'Holiday saved' : 'Holiday added', { description: `${name.trim()} · ${day(date)}` })
    onOpenChange(false)
  }

  const error = (text: string) => touched && text && <p className="text-xs font-medium text-bad">{text}</p>

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={holiday ? 'Edit holiday' : 'Add holiday'}
      description="The school is closed; nobody is marked absent or loses pay."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={save}>{holiday ? 'Save holiday' : 'Add holiday'}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="hol-date" className="text-ink2">
              Date
            </Label>
            <Input id="hol-date" type="date" min={YEAR_START} max={YEAR_END} value={date} onChange={(e) => setDate(e.target.value)} aria-invalid={Boolean(touched && errors.date)} />
            {error(errors.date)}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="hol-end" className="text-ink2">
              Last day <span className="font-normal text-ink3">(optional)</span>
            </Label>
            <Input id="hol-end" type="date" min={date || YEAR_START} max={YEAR_END} value={endDate} onChange={(e) => setEndDate(e.target.value)} aria-invalid={Boolean(touched && errors.endDate)} />
            {error(errors.endDate)}
          </div>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="hol-name" className="text-ink2">
            Name
          </Label>
          <Input id="hol-name" value={name} onChange={(e) => setName(e.target.value.slice(0, 60))} aria-invalid={Boolean(touched && errors.name)} placeholder="e.g. Varamahalakshmi" />
          {error(errors.name)}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="hol-kind" className="text-ink2">
            Type
          </Label>
          <Select value={kind} onValueChange={(v) => setKind(v as Holiday['kind'])}>
            <SelectTrigger id="hol-kind" className="w-full bg-paper">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HOLIDAY_KINDS.map((k) => (
                <SelectItem key={k} value={k}>
                  {k}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
    </SidePanel>
  )
}
