import { useState } from 'react'
import { Send } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDateTime } from '@/lib/format'
import { getAllStaff, getQueryTickets, QUERY_TEAM, TODAY_ISO, type QueryStatus, type QueryTicket } from '@/mock'
import { useLiveData } from '@/store'
import { useThreadActions } from '@/data/threads/actions'
import { useDataSource } from '@/data/source'
import { actionErrorMessage } from '@/data/people/actions'
import { DataTable, EmptyState, FilterBar, SidePanel, StatusPill, toast, type Column, type FilterDef, type FilterValues } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { teacherName } from '../academics/academicsUi'
import { ageText, QUERY_STATUS } from './commsUi'

type Ticket = QueryTicket

const STATUSES: QueryStatus[] = ['open', 'in_progress', 'resolved']
/** Who it is with: the API names them; the mock looks them up. */
const assigneeOf = (t: Ticket) => t.assigneeName ?? teacherName(t.assigneeId)
/**
 * Replies go out under the team's name (as the fixture replies do); in the mock, academic ones under the class
 * teacher's. The API always uses the team's name ("Class teacher"): the console writes the reply, not the teacher.
 */
const replyAuthor = (t: Ticket, fromApi: boolean) =>
  t.query.category === 'Academics' && !fromApi ? assigneeOf(t) : QUERY_TEAM[t.query.category].label

function SlaPill({ t }: { t: Ticket }) {
  if (t.query.status === 'resolved') {
    return (
      <StatusPill size="sm" variant="neutral">
        Resolved in {ageText(t.ageHours)}
      </StatusPill>
    )
  }
  return (
    <StatusPill size="sm" variant={t.pill}>
      {ageText(t.ageHours)}
    </StatusPill>
  )
}

/** Queries: parents' tickets with status, assignee and age against the 24/48-hour SLA. A row opens the thread. */
export function ConsoleQueries() {
  useLiveData()
  const tickets = getQueryTickets()
  const [filters, setFilters] = useState<FilterValues>({})
  const [openId, setOpenId] = useState<string | null>(null)
  const open = tickets.find((t) => t.query.id === openId)

  const filterDefs: FilterDef[] = [
    { type: 'search', id: 'q', label: 'Search', placeholder: 'Ticket, student or parent' },
    { type: 'select', id: 'status', label: 'Status', options: STATUSES.map((s) => ({ value: s, label: QUERY_STATUS[s].label })) },
    { type: 'select', id: 'category', label: 'Category', options: (['Fees', 'Transport', 'Academics', 'Other'] as const).map((c) => ({ value: c, label: c })) },
  ]
  const q = typeof filters.q === 'string' ? filters.q.trim().toLowerCase() : ''
  const visible = tickets.filter(
    (t) =>
      (!filters.status || t.query.status === filters.status) &&
      (!filters.category || t.query.category === filters.category) &&
      (!q || `${t.query.id} ${t.studentName} ${t.guardianName ?? ''}`.toLowerCase().includes(q)),
  )

  const columns: Column<Ticket>[] = [
    { id: 'id', header: 'Ticket', width: '90px', sortable: true, accessor: (t) => t.query.id, cell: (t) => <span className="font-semibold text-ink tabular-nums">{t.query.id}</span> },
    {
      id: 'student',
      header: 'Student',
      sortable: true,
      accessor: (t) => t.studentName,
      cell: (t) => (
        <span className="block py-1 leading-tight">
          <span className="block font-semibold text-ink">{t.studentName}</span>
          <span className="block text-xs text-ink3">
            {t.classLabel} · {t.guardianName ?? 'Parent'}
          </span>
        </span>
      ),
    },
    { id: 'category', header: 'Category', width: '110px', sortable: true, accessor: (t) => t.query.category },
    { id: 'query', header: 'Query', cell: (t) => <span className="line-clamp-1 text-ink2">{t.query.messages[0]?.text}</span> },
    {
      id: 'status',
      header: 'Status',
      width: '120px',
      sortable: true,
      accessor: (t) => STATUSES.indexOf(t.query.status),
      cell: (t) => (
        <StatusPill size="sm" variant={QUERY_STATUS[t.query.status].variant}>
          {QUERY_STATUS[t.query.status].label}
        </StatusPill>
      ),
    },
    { id: 'assignee', header: 'Assignee', width: '150px', sortable: true, accessor: (t) => assigneeOf(t), cell: (t) => <span className="text-ink2">{assigneeOf(t)}</span> },
    { id: 'age', header: 'Age', width: '140px', sortable: true, accessor: (t) => (t.query.status === 'resolved' ? -1 : t.ageHours), cell: (t) => <SlaPill t={t} /> },
  ]

  return (
    <>
      <p className="mb-3 text-sm text-ink3">Queries parents raise in the app. Reply within a day: the age turns amber after 24 hours and red after 48.</p>
      <DataTable
        label="Parent queries"
        data={visible}
        columns={columns}
        getRowId={(t) => t.query.id}
        onRowClick={(t) => setOpenId(t.query.id)}
        initialSort={{ id: 'age', dir: 'desc' }}
        toolbar={<FilterBar filters={filterDefs} values={filters} onChange={setFilters} />}
        emptyState={<EmptyState compact module="com" title={q ? `No queries match "${String(filters.q).trim()}"` : 'No queries match these filters'} description="Parents' queries from the app appear here." action={{ label: 'Clear filters', onClick: () => setFilters({}) }} />}
      />
      {open && <QueryPanel key={open.query.id} ticket={open} open onOpenChange={(o) => !o && setOpenId(null)} />}
    </>
  )
}

function QueryPanel({ ticket, open, onOpenChange }: { ticket: Ticket; open: boolean; onOpenChange: (open: boolean) => void }) {
  // Prompt 23: the API in a real session (the server names the reply's author), the store in a dev-switcher session.
  const { replyToQueryAsSchool: reply, setQueryStatus: setStatus, assignQuery: assign } = useThreadActions()
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)
  const staffOptions = [...getAllStaff()].sort((a, b) => a.name.localeCompare(b.name))
  const q = ticket.query
  const author = replyAuthor(ticket, useDataSource() === 'api')
  const parent = ticket.guardianName ?? 'The parent'

  async function run(action: () => Promise<void>, done: string, description: string, failed: string) {
    if (saving) return false
    setSaving(true)
    try {
      await action()
      toast.success(done, { description })
      return true
    } catch (error) {
      toast.error(failed, { description: actionErrorMessage(error) })
      return false
    } finally {
      setSaving(false)
    }
  }

  async function send() {
    if (!text.trim()) return
    if (await run(() => reply(q.id, text, author), 'Reply sent', `${q.id} · ${parent} sees it in My queries, from ${author}`, 'Reply not sent')) setText('')
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      size="wide"
      title={`${q.id} · ${q.category}`}
      description={`${ticket.studentName}${ticket.classLabel ? `, ${ticket.classLabel}` : ''} · raised by ${parent}${ticket.guardianPhone ? ` (${ticket.guardianPhone})` : ''}`}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
          <Button onClick={() => void send()} disabled={!text.trim() || saving}>
            <Send />
            Send reply
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="grid grid-cols-2 gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="q-status" className="text-ink2">
              Status
            </Label>
            <Select
              value={q.status}
              disabled={saving}
              onValueChange={(v) => {
                const s = v as QueryStatus
                void run(() => setStatus(q.id, s), `Marked ${QUERY_STATUS[s].label.toLowerCase()}`, `${q.id} · ${parent} sees it in My queries`, 'Status not changed')
              }}
            >
              <SelectTrigger id="q-status" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUSES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {QUERY_STATUS[s].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="q-assignee" className="text-ink2">
              Assigned to
            </Label>
            <Select
              value={ticket.assigneeId ?? ''}
              disabled={saving}
              onValueChange={(v) => {
                const name = staffOptions.find((s) => s.id === v)?.name ?? teacherName(v)
                void run(() => assign(q.id, v), `Assigned to ${name}`, q.id, 'Not assigned')
              }}
            >
              <SelectTrigger id="q-assignee" className="w-full">
                <SelectValue placeholder="Choose a staff member" />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                {staffOptions.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name} · {s.designation}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <p className="flex flex-wrap items-center gap-2 text-sm text-ink2">
          Raised {formatDateTime(q.createdAt, TODAY_ISO)} · last update {formatDateTime(q.updatedAt, TODAY_ISO)}
          <SlaPill t={ticket} />
        </p>

        <ol aria-label="Conversation" className="flex flex-col gap-3 rounded-card bg-paper2/60 p-4">
          {q.messages.map((m) => (
            <li key={m.id} className={cn('flex max-w-[85%] flex-col', m.from === 'school' ? 'items-end self-end' : 'items-start')}>
              <span className="mb-0.5 px-1 text-[11px] font-semibold text-ink3">
                {m.author} · {formatDateTime(m.at, TODAY_ISO)}
              </span>
              <span className={cn('rounded-card px-3.5 py-2.5 text-sm whitespace-pre-line text-ink', m.from === 'school' ? 'bg-role-tint' : 'bg-paper ring-1 ring-line ring-inset')}>{m.text}</span>
            </li>
          ))}
        </ol>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="q-reply" className="text-ink2">
            Reply as {author}
          </Label>
          <Textarea
            id="q-reply"
            rows={4}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Write a reply. The parent sees it in Inbox → My queries."
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void send()
            }}
          />
          <p className="text-xs text-ink3">{q.status === 'open' ? 'Replying moves the ticket to In progress. ' : ''}Ctrl + Enter sends.</p>
        </div>
      </div>
    </SidePanel>
  )
}
