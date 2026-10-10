import { useEffect, useState } from 'react'
import { Info, Pencil, Plus, Trash2 } from 'lucide-react'
import { formatDate, formatMonthYear, parseISODate } from '@/lib/format'
import { newIdempotencyKey } from '@/lib/api'
import { getHolidays, getWorkingDays, hrToday, school, type Holiday } from '@/mock'
import { useHrActions } from '@/data/hr/actions'
import { cachedHrYear } from '@/data/hr/read'
import { actionErrorMessage } from '@/data/people/actions'
import { useDataSource } from '@/data/source'
import { useCan } from '@/lib/permissions'
import { ConfirmDialog, DataTable, EmptyState, SidePanel, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { HOLIDAY_KINDS, OPEN_MONTH } from './meta'

const day = (iso: string) => formatDate(parseISODate(iso), { year: true })
/** The academic year runs April to March ("2026-27" → 1 Apr 2026 to 31 Mar 2027). */
const MOCK_YEAR = { label: school.academicYear, startsOn: `${school.academicYear.slice(0, 4)}-04-01`, endsOn: `${Number(school.academicYear.slice(0, 4)) + 1}-03-31` }
/**
 * The year the list is for: the school's current academic year from the API in a real session (null while the school
 * hasn't set one up: never the mock's year), the mock's in a dev-switcher session.
 */
function useHolidayYear() {
  const apiSession = useDataSource() === 'api'
  return apiSession ? cachedHrYear() : MOCK_YEAR
}
/** "2 approved leave requests were counted again", when a holiday changed days already approved as leave. */
const recountNote = (n: number, overdrawn = 0) =>
  (n > 0 ? ` · ${n} approved leave ${n === 1 ? 'request was' : 'requests were'} counted again` : '') +
  // A working day came back that a balance couldn't cover: HR sees it and adjusts.
  (overdrawn > 0 ? ` · ${overdrawn} ${overdrawn === 1 ? 'balance is' : 'balances are'} now below zero` : '')

/** The academic year's holiday list (editable). Holidays aren't working days, so they're left out of LOP and attendance. */
export function HolidaysTab() {
  const { removeHoliday } = useHrActions()
  const apiSession = useDataSource() === 'api'
  // A real session: only a role with HR edit changes the list (the API refuses the rest).
  const mayEdit = useCan('hr.edit')
  const canEdit = !apiSession || mayEdit
  const year = useHolidayYear()
  /** The payroll month the note counts working days for: the open month (a real school: this month). */
  const month = apiSession ? hrToday().slice(0, 7) : OPEN_MONTH
  const [editing, setEditing] = useState<{ holiday?: Holiday; open: boolean }>({ open: false })
  const [removing, setRemoving] = useState<Holiday | null>(null)
  // One key per opening of the confirm dialog: a resend of the same removal is made once.
  const [removeKey, setRemoveKey] = useState(newIdempotencyKey)
  const askRemove = (h: Holiday) => {
    setRemoveKey(newIdempotencyKey())
    setRemoving(h)
  }
  const holidays = getHolidays()
  // A real school that hasn't set up its academic year has no list to add to yet.
  const canAdd = canEdit && year !== null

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
      cell: (h) =>
        !canEdit ? null : (
        <span className="inline-flex gap-1">
          <Button size="sm" variant="ghost" aria-label={`Edit ${h.name}`} onClick={() => setEditing({ holiday: h, open: true })}>
            <Pencil />
            Edit
          </Button>
          <Button size="sm" variant="ghost" aria-label={`Remove ${h.name}`} onClick={() => askRemove(h)}>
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
          Holidays aren't working days, so they're left out of LOP and attendance calculations. {formatMonthYear(month)} has {getWorkingDays(month)} working
          days.
        </p>
        {canAdd && (
          <Button onClick={() => setEditing({ open: true })}>
            <Plus />
            Add holiday
          </Button>
        )}
      </div>
      <DataTable
        label={year ? `Holidays ${year.label}` : 'Holidays'}
        data={holidays}
        columns={columns}
        getRowId={(h) => h.id}
        initialSort={{ id: 'date', dir: 'asc' }}
        pagination={false}
        controls={false}
        emptyState={
          <EmptyState
            compact
            module="hr"
            title={year ? 'No holidays yet' : 'The academic year isn’t set up yet'}
            description={year ? "Add the year's holidays so LOP and attendance leave them out." : 'Set up the academic year in Settings → Setup; its holidays are added here afterwards.'}
            action={canAdd ? { label: 'Add holiday', onClick: () => setEditing({ open: true }) } : undefined}
          />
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
          const gone = removing
          removeHoliday(gone.id, removeKey).then(
            ({ recounted, overdrawn }) => toast.success('Holiday removed', { description: `${gone.name} · ${day(gone.date)}${recountNote(recounted, overdrawn)}` }),
            (error: unknown) => toast.error('Holiday not removed', { description: actionErrorMessage(error) }),
          )
        }}
      />
    </div>
  )
}

function HolidayPanel({ holiday, open, onOpenChange }: { holiday?: Holiday; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { saveHoliday } = useHrActions()
  // The panel only opens when there is a year (the Add and Edit buttons need one).
  const year = useHolidayYear() ?? MOCK_YEAR
  const YEAR_START = year.startsOn
  const YEAR_END = year.endsOn
  // One key per opening of the form: a resend of the same save is made once.
  const [key, setKey] = useState(newIdempotencyKey)
  const [saving, setSaving] = useState(false)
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
    setKey(newIdempotencyKey())
  }, [open, holiday])

  const errors = {
    date: !date ? 'Choose a date.' : date < YEAR_START || date > YEAR_END ? `Pick a date in ${year.label} (April to March).` : '',
    endDate: endDate && endDate < date ? 'The last day is before the first.' : endDate && endDate > YEAR_END ? `The last day is after ${year.label}.` : '',
    name: !name.trim() ? 'Name the holiday.' : '',
  }

  async function save() {
    setTouched(true)
    if (errors.date || errors.endDate || errors.name || saving) return
    setSaving(true)
    try {
      const { recounted, overdrawn } = await saveHoliday({ id: holiday?.id, date, endDate: endDate && endDate !== date ? endDate : undefined, name: name.trim(), kind, key })
      toast.success(holiday ? 'Holiday saved' : 'Holiday added', { description: `${name.trim()} · ${day(date)}${recountNote(recounted, overdrawn)}` })
      onOpenChange(false)
    } catch (error) {
      toast.error(holiday ? 'Holiday not saved' : 'Holiday not added', { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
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
          <Button onClick={() => void save()} disabled={saving}>
            {holiday ? 'Save holiday' : 'Add holiday'}
          </Button>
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
