import { useMemo, useState } from 'react'
import { Download, MessageSquare, Plus, SearchX, Send, Users } from 'lucide-react'
import type { StatusKey } from '@/lib/design'
import { formatDateLong, formatNumber, formatTime, pct } from '@/lib/format'
import { fullName, getRoute, getStudent, sampleStudentRows, sectionLabel, styleguideSamples, TODAY, type SampleStudentRow } from '@/mock'
import {
  Avatar,
  ConfirmDialog,
  DataTable,
  Dialog,
  EmptyState,
  FilterBar,
  MasterDetail,
  MasterListItem,
  MoneyText,
  SidePanel,
  StatTileLight,
  StatusPill,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  toast,
  useTabParam,
  type Column,
  type FilterDef,
  type FilterValues,
} from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { Code, Section, Story } from './Story'

const rahulStudent = getStudent('stu-rahul')!
const rahulRoute = getRoute(rahulStudent.routeId!)!
const rahul = {
  name: fullName(rahulStudent),
  className: sectionLabel(rahulStudent.sectionId),
  roll: rahulStudent.rollNo,
  transport: {
    route: rahulRoute.name,
    area: rahulRoute.area,
    pickupTime: formatTime(rahulRoute.stops.find((s) => s.name === rahulStudent.stopName)!.time),
  },
}
const classOptions = [...new Set(sampleStudentRows.map((r) => r.className))].map((c) => ({ value: c, label: c }))

function attendanceStatus(rate: number): { variant: StatusKey; label: string } {
  if (rate >= 0.9) return { variant: 'good', label: 'Regular' }
  if (rate >= 0.8) return { variant: 'warn', label: 'Watch' }
  return { variant: 'bad', label: 'At risk' }
}

const textareaClass =
  'min-h-24 w-full rounded-control border border-input bg-transparent px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none'

function Field({ label, id, children }: { label: string; id: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="text-ink2">
        {label}
      </Label>
      {children}
    </div>
  )
}

export function TabsSection() {
  const [tab, setTab] = useTabParam('overview')
  const [range, setRange] = useState('today')
  return (
    <Section id="tabs" title="Tabs" description="Underline tabs in the role accent. useTabParam keeps the active tab in ?tab= so it survives reloads and links.">
      <Story title="URL-synced with counts">
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="attendance">Attendance</TabsTrigger>
            <TabsTrigger value="homework">Homework</TabsTrigger>
            <TabsTrigger value="messages" count={styleguideSamples.unreadMessages}>
              Messages
            </TabsTrigger>
          </TabsList>
          {['overview', 'attendance', 'homework', 'messages'].map((v) => (
            <TabsContent key={v} value={v} className="text-sm text-ink2">
              Showing the <strong className="capitalize">{v}</strong> tab for {rahul.name}. URL param: <Code>?tab={tab}</Code>
            </TabsContent>
          ))}
        </Tabs>
      </Story>
      <Story title="Local state">
        <Tabs value={range} onValueChange={setRange}>
          <TabsList>
            <TabsTrigger value="today">Today</TabsTrigger>
            <TabsTrigger value="week">This week</TabsTrigger>
            <TabsTrigger value="month">This month</TabsTrigger>
          </TabsList>
          <TabsContent value={range} className="text-sm text-ink2">
            Range: <Code>{range}</Code>
          </TabsContent>
        </Tabs>
      </Story>
    </Section>
  )
}

export function SidePanelSection() {
  const [open, setOpen] = useState<'default' | 'wide' | null>(null)
  const close = () => setOpen(null)
  return (
    <Section id="side-panel" title="SidePanel" description="Right-side drawer, 480px (640px wide). Scrollable body, sticky footer. The default container for forms.">
      <Story title="Default and wide">
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => setOpen('default')}>
            <Plus />
            Post homework
          </Button>
          <Button variant="outline" onClick={() => setOpen('wide')}>
            Edit student
          </Button>
        </div>
      </Story>

      <SidePanel
        open={open === 'default'}
        onOpenChange={(o) => !o && close()}
        title="Post homework"
        description="10-A · Maths"
        footer={
          <>
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                close()
                toast.success('Homework posted')
              }}
            >
              Post homework
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label="Title" id="hw-title">
            <Input id="hw-title" defaultValue="Quadratic equations: Exercise 4.2" />
          </Field>
          <Field label="Class" id="hw-class">
            <Select defaultValue="10-A">
              <SelectTrigger id="hw-class" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {classOptions.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Instructions" id="hw-notes">
            <textarea id="hw-notes" className={textareaClass} defaultValue="Solve questions 1 to 10. Show all steps." />
          </Field>
          <Field label="Due date" id="hw-due">
            <Input id="hw-due" type="date" defaultValue="2026-09-11" />
          </Field>
          <Field label="Attachment link" id="hw-link">
            <Input id="hw-link" placeholder="Paste a link (optional)" />
          </Field>
          <Field label="Note for parents" id="hw-parents">
            <textarea id="hw-parents" className={textareaClass} placeholder="Optional" />
          </Field>
        </div>
      </SidePanel>

      <SidePanel
        open={open === 'wide'}
        onOpenChange={(o) => !o && close()}
        size="wide"
        title="Edit student"
        description={`${rahul.name} · ${rahul.className}`}
        footer={
          <>
            <Button variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                close()
                toast.success('Changes saved')
              }}
            >
              Save changes
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-2 gap-4">
          <Field label="Full name" id="st-name">
            <Input id="st-name" defaultValue={rahul.name} />
          </Field>
          <Field label="Class" id="st-class">
            <Input id="st-class" defaultValue={rahul.className} />
          </Field>
          <Field label="Roll number" id="st-roll">
            <Input id="st-roll" defaultValue={String(rahul.roll)} />
          </Field>
          <Field label="Bus route" id="st-bus">
            <Input id="st-bus" defaultValue={`${rahul.transport?.route}, ${rahul.transport?.area}`} />
          </Field>
          <Field label="Pickup time" id="st-pickup">
            <Input id="st-pickup" defaultValue={rahul.transport?.pickupTime} />
          </Field>
          <Field label="Blood group" id="st-blood">
            <Input id="st-blood" placeholder="Not recorded" />
          </Field>
        </div>
      </SidePanel>
    </Section>
  )
}

const STEPS = ['Choose class', 'Write message', 'Confirm']

export function DialogSection() {
  const [confirm, setConfirm] = useState<'publish' | 'delete' | null>(null)
  const [flowOpen, setFlowOpen] = useState(false)
  const [step, setStep] = useState(0)
  const [cls, setCls] = useState('10-A')
  const [message, setMessage] = useState('School will close at 1 PM tomorrow for the PTA meeting.')

  function closeFlow(open: boolean) {
    setFlowOpen(open)
    if (!open) setStep(0)
  }

  return (
    <Section id="dialog" title="Dialog" description="Centered modal for confirmations and short flows, with an optional step indicator. Forms go in a SidePanel.">
      <Story title="Confirmations and a stepped flow">
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => setConfirm('publish')}>Publish marks</Button>
          <Button variant="destructive" onClick={() => setConfirm('delete')}>
            Delete homework
          </Button>
          <Button variant="outline" onClick={() => setFlowOpen(true)}>
            <Send />
            Send message
          </Button>
        </div>
      </Story>

      <ConfirmDialog
        open={confirm === 'publish'}
        onOpenChange={(o) => !o && setConfirm(null)}
        title="Publish Unit Test 2 marks?"
        description="Parents of 10-A will see the marks straight away."
        confirmLabel="Publish marks"
        onConfirm={() => toast.success('Marks published')}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onOpenChange={(o) => !o && setConfirm(null)}
        tone="destructive"
        title="Delete this homework?"
        description="Parents will no longer see it. This can't be undone."
        confirmLabel="Delete homework"
        onConfirm={() => toast.success('Homework deleted')}
      />

      <Dialog
        open={flowOpen}
        onOpenChange={closeFlow}
        steps={STEPS}
        currentStep={step}
        title={STEPS[step]}
        description={step === 2 ? 'Check the message before sending.' : undefined}
        footer={
          <>
            <Button variant="outline" disabled={step === 0} onClick={() => setStep(step - 1)}>
              Back
            </Button>
            {step < STEPS.length - 1 ? (
              <Button onClick={() => setStep(step + 1)}>Next</Button>
            ) : (
              <Button
                onClick={() => {
                  closeFlow(false)
                  toast.success('Message sent', { description: `To parents of ${cls}` })
                }}
              >
                Send message
              </Button>
            )}
          </>
        }
      >
        {step === 0 && (
          <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Class">
            {classOptions.map((o) => (
              <button
                key={o.value}
                type="button"
                role="radio"
                aria-checked={cls === o.value}
                onClick={() => setCls(o.value)}
                className={cn(
                  'h-control cursor-pointer rounded-control border text-sm font-semibold',
                  cls === o.value ? 'border-role bg-role-tint text-role' : 'border-line text-ink2 hover:bg-paper2',
                )}
              >
                {o.label}
              </button>
            ))}
          </div>
        )}
        {step === 1 && (
          <textarea aria-label="Message" className={textareaClass} value={message} onChange={(e) => setMessage(e.target.value)} />
        )}
        {step === 2 && (
          <div className="rounded-card bg-paper2 p-4 text-sm">
            <p className="text-xs font-semibold text-ink3">To parents of {cls}</p>
            <p className="mt-1 text-ink">{message}</p>
          </div>
        )}
      </Dialog>
    </Section>
  )
}

const TABLE_FILTERS: FilterDef[] = [
  { type: 'search', id: 'q', placeholder: 'Search name or admission no.' },
  { type: 'select', id: 'class', label: 'Class', options: classOptions },
  { type: 'toggle', id: 'feeDue', label: 'Fee due' },
]

function filterRows(rows: SampleStudentRow[], f: FilterValues) {
  const q = typeof f.q === 'string' ? f.q.toLowerCase() : ''
  return rows.filter((r) => {
    if (q && !r.name.toLowerCase().includes(q) && !r.admissionNo.toLowerCase().includes(q)) return false
    if (f.class && r.className !== f.class) return false
    if (f.status && attendanceStatus(r.attendance).variant !== f.status) return false
    if (f.feeDue && r.feeDue === 0) return false
    return true
  })
}

const COLUMNS: Column<SampleStudentRow>[] = [
  {
    id: 'name',
    header: 'Student',
    accessor: (r) => r.name,
    sortable: true,
    hideable: false,
    cell: (r) => (
      <span className="flex items-center gap-2.5">
        <Avatar name={r.name} size="sm" />
        <span className="font-semibold">{r.name}</span>
      </span>
    ),
  },
  { id: 'admissionNo', header: 'Admission no.', accessor: (r) => r.admissionNo, sortable: true, defaultHidden: true },
  { id: 'className', header: 'Class', accessor: (r) => r.className, sortable: true, width: '90px' },
  { id: 'roll', header: 'Roll', accessor: (r) => r.roll, sortable: true, align: 'right', width: '80px' },
  { id: 'attendance', header: 'Attendance', accessor: (r) => r.attendance, sortable: true, align: 'right', cell: (r) => <span className="tabular-nums">{pct(r.attendance)}</span> },
  {
    id: 'status',
    header: 'Status',
    cell: (r) => {
      const s = attendanceStatus(r.attendance)
      return <StatusPill variant={s.variant} size="sm">{s.label}</StatusPill>
    },
  },
  {
    id: 'feeDue',
    header: 'Fee due',
    accessor: (r) => r.feeDue,
    sortable: true,
    align: 'right',
    cell: (r) => (r.feeDue ? <MoneyText amount={r.feeDue} /> : <span className="text-ink3">Paid</span>),
  },
]

export function DataTableSection() {
  const [filters, setFilters] = useState<FilterValues>({})
  const [openRow, setOpenRow] = useState<SampleStudentRow | null>(null)
  const rows = useMemo(() => filterRows(sampleStudentRows, filters), [filters])

  return (
    <Section
      id="data-table"
      title="DataTable"
      description="Columns config, sortable headers, row click, checkbox selection with a bulk action bar, sticky header, pagination, column visibility, empty state and a dense/comfortable toggle."
    >
      <Story title="Students (select rows, sort, filter, click a row)">
        <DataTable
          label="Students"
          data={rows}
          columns={COLUMNS}
          getRowId={(r) => r.id}
          onRowClick={setOpenRow}
          selectable
          initialSort={{ id: 'name', dir: 'asc' }}
          pageSize={10}
          maxHeight="420px"
          toolbar={<FilterBar filters={TABLE_FILTERS} values={filters} onChange={setFilters} />}
          bulkActions={[
            { label: 'Send fee reminder', icon: Send, onClick: (sel) => toast.success(`Fee reminder sent to ${sel.length} parents`) },
            { label: 'Export', icon: Download, variant: 'outline', onClick: (sel) => toast.success(`Exported ${sel.length} students`) },
          ]}
          emptyState={
            <EmptyState
              compact
              icon={SearchX}
              title="No students match these filters"
              description="Clear the filters to see every student."
              action={{ label: 'Clear filters', onClick: () => setFilters({}) }}
            />
          }
        />
      </Story>
      <Story title="Empty table">
        <DataTable
          label="New admissions"
          data={[] as SampleStudentRow[]}
          columns={COLUMNS}
          getRowId={(r) => r.id}
          emptyState={
            <EmptyState
              compact
              module="adm"
              icon={Users}
              title="No new admissions yet"
              description="Add a student, or import a spreadsheet of this year's admissions."
              action={{ label: 'Add student', icon: Plus, onClick: () => toast.info('Add student form opens here') }}
            />
          }
        />
      </Story>

      <SidePanel
        open={openRow !== null}
        onOpenChange={(o) => !o && setOpenRow(null)}
        title={openRow?.name ?? ''}
        description={openRow ? `${openRow.className} · Roll ${openRow.roll} · ${openRow.admissionNo}` : undefined}
        footer={
          <>
            <Button variant="outline" onClick={() => setOpenRow(null)}>
              Close
            </Button>
            <Button
              onClick={() => {
                setOpenRow(null)
                toast.success('Message sent')
              }}
            >
              <MessageSquare />
              Message parent
            </Button>
          </>
        }
      >
        {openRow && (
          <div className="grid grid-cols-2 gap-3">
            <StatTileLight module="att" label="Attendance" value={pct(openRow.attendance)} sub={attendanceStatus(openRow.attendance).label} />
            <StatTileLight module="fin" label="Fee due" value={openRow.feeDue ? <MoneyText amount={openRow.feeDue} tone="fin" className="font-extrabold" /> : 'Paid'} sub="This term" />
          </div>
        )}
      </SidePanel>
    </Section>
  )
}

const FILTERS_DEMO: FilterDef[] = [
  { type: 'search', id: 'q', placeholder: 'Search students' },
  { type: 'select', id: 'class', label: 'Class', options: classOptions },
  {
    type: 'select',
    id: 'status',
    label: 'Status',
    options: [
      { value: 'good', label: 'Regular' },
      { value: 'warn', label: 'Watch' },
      { value: 'bad', label: 'At risk' },
    ],
  },
  { type: 'toggle', id: 'feeDue', label: 'Fee due' },
]

export function FilterBarSection() {
  const [values, setValues] = useState<FilterValues>({ class: '10-A', feeDue: true })
  const count = filterRows(sampleStudentRows, values).length
  return (
    <Section id="filter-bar" title="FilterBar" description="Search, selects and toggles in a row, with an applied-filters chip strip and Clear.">
      <Story title="Selects, search, toggles and actions">
        <FilterBar
          filters={FILTERS_DEMO}
          values={values}
          onChange={setValues}
          actions={
            <Button variant="outline" onClick={() => toast.success(`Exported ${count} students`)}>
              <Download />
              Export
            </Button>
          }
        />
        <p className="mt-4 text-sm text-ink3">
          {formatNumber(count)} of {formatNumber(sampleStudentRows.length)} students match · <Code>{JSON.stringify(values)}</Code>
        </p>
      </Story>
    </Section>
  )
}

export function MasterDetailSection() {
  const list = sampleStudentRows.filter((r) => r.className === '10-A').sort((a, b) => a.roll - b.roll)
  const [selectedId, setSelectedId] = useState(list[0].id)
  const selected = list.find((r) => r.id === selectedId) ?? list[0]
  const status = attendanceStatus(selected.attendance)

  return (
    <Section id="master-detail" title="MasterDetail" description="List column 360px on the left, detail fills the rest. The list can be collapsed.">
      <MasterDetail
        className="h-[520px]"
        listTitle={`10-A · ${list.length} students`}
        collapsible
        list={list.map((r) => (
          <MasterListItem key={r.id} selected={r.id === selectedId} onClick={() => setSelectedId(r.id)}>
            <Avatar name={r.name} size="sm" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-ink">{r.name}</span>
              <span className="block text-xs text-ink3">Roll {r.roll}</span>
            </span>
            <StatusPill variant={attendanceStatus(r.attendance).variant} size="sm">
              {pct(r.attendance)}
            </StatusPill>
          </MasterListItem>
        ))}
        detail={
          <div className="flex flex-col gap-6 p-6">
            <div className="flex flex-wrap items-center gap-4">
              <Avatar name={selected.name} size="lg" />
              <div className="min-w-0 flex-1">
                <h3 className="text-xl font-bold">{selected.name}</h3>
                <p className="text-sm text-ink3">
                  {selected.className} · Roll {selected.roll} · {selected.admissionNo}
                </p>
              </div>
              <Button variant="outline" onClick={() => toast.success('Message sent')}>
                Message parent
              </Button>
            </div>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
              <StatTileLight module="att" label="Attendance" value={pct(selected.attendance)} sub={status.label} />
              <StatTileLight module="fin" label="Fee due" value={selected.feeDue ? <MoneyText amount={selected.feeDue} tone="fin" className="font-extrabold" /> : 'Paid'} sub="This term" />
              <StatTileLight module="aca" label="Report" value="Term 1" sub={`As of ${formatDateLong(TODAY)}`} />
            </div>
          </div>
        }
      />
    </Section>
  )
}

export function ToastSection() {
  return (
    <Section id="toast" title="Toast" description="Sonner (shadcn's toast) wrapped as toast.success / toast.info / toast.error. The message repeats the button's action name.">
      <Story title="Variants">
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => toast.success('Attendance marked')}>Mark attendance</Button>
          <Button variant="outline" onClick={() => toast.info('Draft saved', { description: 'You can finish it later from Homework.' })}>
            Save draft
          </Button>
          <Button variant="outline" onClick={() => toast.error('Payment failed', { description: 'The bank did not respond. Try again.' })}>
            Try a failed payment
          </Button>
          <Button
            variant="outline"
            onClick={() =>
              toast.success('Homework deleted', { action: { label: 'Undo', onClick: () => toast.info('Homework restored') } })
            }
          >
            Delete with undo
          </Button>
        </div>
      </Story>
    </Section>
  )
}
