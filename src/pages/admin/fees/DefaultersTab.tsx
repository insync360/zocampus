import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Download, MessageCircle, Send } from 'lucide-react'
import { formatDate, formatDayMonth, formatINR, parseISODate } from '@/lib/format'
import { fullName, getFeeDefaulters, REMINDER_COST, school, sectionLabel, sections, TODAY_ISO, type FeeDefaulter } from '@/mock'
import { useDataStore } from '@/store'
import { Avatar, DataTable, Dialog, EmptyState, FilterBar, MoneyText, StatusPill, toast, type Column, type FilterDef, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'

/** ₹0.40 — reminder costs are in paise, which formatINR rounds away. */
const paise = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const channelOf = (d: FeeDefaulter): 'whatsapp' | 'sms' => (d.guardian?.hasWhatsApp === false ? 'sms' : 'whatsapp')

const FILTERS: FilterDef[] = [
  { type: 'select', id: 'section', label: 'Class', options: sections.map((s) => ({ value: s.id, label: sectionLabel(s.id) })) },
  {
    type: 'select',
    id: 'days',
    label: 'Overdue',
    allLabel: 'Any',
    options: [
      { value: '30', label: '30+ days' },
      { value: '60', label: '60+ days' },
      { value: '90', label: '90+ days' },
    ],
  },
  {
    type: 'select',
    id: 'amount',
    label: 'Due',
    allLabel: 'Any amount',
    options: [
      { value: '5000', label: 'Above ₹5,000' },
      { value: '20000', label: 'Above ₹20,000' },
      { value: '30000', label: 'Above ₹30,000' },
    ],
  },
]

/** Defaulters: overdue accounts with filters, bulk reminders (with a cost estimate) and export. */
export function DefaultersTab() {
  const [, setParams] = useSearchParams()
  const [filters, setFilters] = useState<FilterValues>({})
  const [reminding, setReminding] = useState<FeeDefaulter[] | null>(null)

  const all = getFeeDefaulters()
  const rows = all.filter(
    (d) =>
      (!filters.section || d.student.sectionId === filters.section) &&
      (!filters.days || d.daysOverdue >= Number(filters.days)) &&
      (!filters.amount || d.due > Number(filters.amount)),
  )
  const overdueTotal = rows.reduce((s, d) => s + d.overdue, 0)

  const columns: Column<FeeDefaulter>[] = [
    {
      id: 'student',
      header: 'Student',
      accessor: (d) => fullName(d.student),
      sortable: true,
      hideable: false,
      cell: (d) => (
        <span className="flex items-center gap-2.5">
          <Avatar name={fullName(d.student)} size="sm" />
          <span>
            <span className="block font-semibold text-ink">{fullName(d.student)}</span>
            <span className="block text-xs text-ink3">{d.student.admissionNo}</span>
          </span>
        </span>
      ),
    },
    { id: 'class', header: 'Class', accessor: (d) => sectionLabel(d.student.sectionId), sortable: true },
    {
      id: 'guardian',
      header: 'Guardian phone',
      accessor: (d) => d.guardian?.name,
      cell: (d) =>
        d.guardian ? (
          <span>
            <span className="block whitespace-nowrap tabular-nums">{d.guardian.phone}</span>
            <span className="block text-xs text-ink3">{d.guardian.name}</span>
          </span>
        ) : (
          '—'
        ),
    },
    {
      id: 'due',
      header: 'Due',
      align: 'right',
      accessor: (d) => d.due,
      sortable: true,
      cell: (d) => (
        <span>
          <MoneyText amount={d.due} className="block" />
          <span className="block text-xs whitespace-nowrap text-ink3">{formatINR(d.overdue)} overdue</span>
        </span>
      ),
    },
    {
      id: 'days',
      header: 'Days overdue',
      align: 'right',
      accessor: (d) => d.daysOverdue,
      sortable: true,
      cell: (d) => (
        <span className="inline-flex flex-col items-end gap-0.5">
          <StatusPill variant={d.daysOverdue >= 30 ? 'bad' : 'warn'} size="sm">
            {d.daysOverdue} days
          </StatusPill>
          <span className="text-xs text-ink3">since {formatDayMonth(parseISODate(d.since))}</span>
        </span>
      ),
    },
    {
      id: 'reminder',
      header: 'Last reminder',
      accessor: (d) => d.lastReminder?.sentOn ?? '',
      sortable: true,
      cell: (d) =>
        d.lastReminder ? (
          <span className="whitespace-nowrap">
            {d.lastReminder.sentOn === TODAY_ISO ? 'Today' : formatDate(parseISODate(d.lastReminder.sentOn))}
            <span className="text-ink3"> · {d.lastReminder.channel === 'sms' ? 'SMS' : 'WhatsApp'}</span>
          </span>
        ) : (
          <span className="text-ink3">Never</span>
        ),
    },
    {
      id: 'actions',
      header: '',
      align: 'right',
      hideable: false,
      cell: (d) => (
        <Button size="sm" variant="outline" onClick={() => setParams({ student: d.student.id })}>
          Collect
        </Button>
      ),
    },
  ]

  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-ink2">
        <span className="font-bold text-ink">{rows.length} students</span> with {formatINR(overdueTotal)} overdue. Select rows to send reminders.
      </p>
      <DataTable
        label="Fee defaulters"
        data={rows}
        columns={columns}
        getRowId={(d) => d.student.id}
        selectable
        bulkActions={[{ label: 'Send reminders', icon: Send, onClick: (selected) => setReminding(selected) }]}
        initialSort={{ id: 'days', dir: 'desc' }}
        toolbar={
          <FilterBar
            filters={FILTERS}
            values={filters}
            onChange={setFilters}
            actions={
              <Button
                variant="outline"
                onClick={() => toast.success('Defaulters exported', { description: `${rows.length} students · defaulters-${TODAY_ISO}.csv` })}
              >
                <Download />
                Export
              </Button>
            }
          />
        }
        emptyState={
          <EmptyState
            compact
            module="fin"
            title={all.length ? 'No defaulters match these filters' : 'No overdue fees'}
            description={all.length ? 'Clear the filters to see every overdue account.' : 'Every instalment past its due date has been paid.'}
            action={all.length ? { label: 'Clear filters', onClick: () => setFilters({}) } : undefined}
          />
        }
      />

      <ReminderDialog rows={reminding} onOpenChange={(o) => !o && setReminding(null)} />
    </div>
  )
}

function ReminderDialog({ rows, onOpenChange }: { rows: FeeDefaulter[] | null; onOpenChange: (open: boolean) => void }) {
  const sendFeeReminders = useDataStore((s) => s.sendFeeReminders)
  const list = rows ?? []
  const whatsapp = list.filter((d) => channelOf(d) === 'whatsapp').length
  const sms = list.length - whatsapp
  const cost = whatsapp * REMINDER_COST.whatsapp + sms * REMINDER_COST.sms
  const sample = list[0]

  function send() {
    sendFeeReminders(list.map((d) => ({ studentId: d.student.id, sentOn: TODAY_ISO, channel: channelOf(d) })))
    toast.success('Reminders sent', { description: `${list.length} ${list.length === 1 ? 'parent' : 'parents'} · about ${paise(cost)}` })
    onOpenChange(false)
  }

  return (
    <Dialog
      open={Boolean(rows)}
      onOpenChange={onOpenChange}
      title={`Send fee reminders to ${list.length} ${list.length === 1 ? 'parent' : 'parents'}?`}
      description="WhatsApp where the parent uses it, SMS otherwise."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={send}>
            <Send />
            Send reminders
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <table className="w-full text-sm">
          <caption className="sr-only">Cost estimate</caption>
          <thead>
            <tr className="text-xs text-ink3">
              <th scope="col" className="py-1.5 text-left font-semibold">
                Channel
              </th>
              <th scope="col" className="py-1.5 text-right font-semibold">
                Messages
              </th>
              <th scope="col" className="py-1.5 text-right font-semibold">
                Rate
              </th>
              <th scope="col" className="py-1.5 text-right font-semibold">
                Cost
              </th>
            </tr>
          </thead>
          <tbody>
            {(
              [
                ['WhatsApp', whatsapp, REMINDER_COST.whatsapp],
                ['SMS', sms, REMINDER_COST.sms],
              ] as const
            ).map(([label, count, rate]) => (
              <tr key={label} className="border-t border-line">
                <th scope="row" className="py-2 text-left font-medium text-ink">
                  {label}
                </th>
                <td className="py-2 text-right tabular-nums">{count}</td>
                <td className="py-2 text-right text-ink3 tabular-nums">{paise(rate)}</td>
                <td className="py-2 text-right tabular-nums">{paise(count * rate)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-line">
              <th scope="row" colSpan={3} className="py-2 text-left font-bold text-ink">
                Estimated cost
              </th>
              <td className="py-2 text-right font-extrabold text-ink tabular-nums">{paise(cost)}</td>
            </tr>
          </tfoot>
        </table>

        {sample && (
          <div>
            <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-ink3">
              <MessageCircle className="size-3.5" aria-hidden />
              Message preview
            </p>
            <p className="rounded-card bg-paper2 px-4 py-3 text-sm text-ink2">
              Dear {sample.guardian?.name ?? 'parent'}, {formatINR(sample.overdue)} of {sample.student.firstName}'s school fees has been overdue since{' '}
              {formatDayMonth(parseISODate(sample.since))}. Please pay in the School OS app or at the school office. – {school.name}
            </p>
          </div>
        )}
      </div>
    </Dialog>
  )
}
