import { useEffect, useState, type ReactNode } from 'react'
import { MessageSquarePlus } from 'lucide-react'
import type { StatusKey } from '@/lib/design'
import { formatDateTime } from '@/lib/format'
import { getGuardian, getQueriesFor, getStudent, TODAY_ISO, type ParentQuery, type QueryCategory, type QueryStatus, type Student } from '@/mock'
import { useDataStore } from '@/store'
import { DataTable, EmptyState, SidePanel, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { ChatThread, Composer } from './Chat'

const CATEGORIES: QueryCategory[] = ['Fees', 'Transport', 'Academics', 'Other']
const STATUS: Record<QueryStatus, { variant: StatusKey; label: string }> = {
  open: { variant: 'warn', label: 'Open' },
  in_progress: { variant: 'neutral', label: 'In progress' },
  resolved: { variant: 'good', label: 'Resolved' },
}

/** A family's support tickets: raise a query, see status, read the school's replies. */
export function QueriesTab({ guardianId, children, defaultChildId }: { guardianId: string; children: Student[]; defaultChildId: string }) {
  const replyToQuery = useDataStore((s) => s.replyToQuery)
  const [raiseOpen, setRaiseOpen] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const queries = getQueriesFor(guardianId)
  const open = queries.find((q) => q.id === openId)
  const author = getGuardian(guardianId)?.name ?? 'Parent'

  const columns: Column<ParentQuery>[] = [
    { id: 'id', header: 'Ticket', accessor: (q) => q.id, sortable: true, cell: (q) => <span className="font-semibold text-ink tabular-nums">{q.id}</span> },
    { id: 'child', header: 'Child', accessor: (q) => getStudent(q.studentId)?.firstName },
    { id: 'category', header: 'Category', accessor: (q) => q.category, sortable: true },
    { id: 'subject', header: 'Query', cell: (q) => <span className="line-clamp-1 text-ink2">{q.messages[0]?.text}</span> },
    {
      id: 'status',
      header: 'Status',
      accessor: (q) => q.status,
      cell: (q) => (
        <StatusPill variant={STATUS[q.status].variant} size="sm">
          {STATUS[q.status].label}
        </StatusPill>
      ),
    },
    { id: 'updated', header: 'Last update', accessor: (q) => q.updatedAt, sortable: true, cell: (q) => <span className="whitespace-nowrap text-ink2">{formatDateTime(q.updatedAt, TODAY_ISO)}</span> },
  ]

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink3">Questions about fees, transport or academics go to the right team. Most are answered within 2 school days.</p>
        <Button onClick={() => setRaiseOpen(true)}>
          <MessageSquarePlus />
          Raise a query
        </Button>
      </div>

      <DataTable
        label="My queries"
        data={queries}
        columns={columns}
        getRowId={(q) => q.id}
        onRowClick={(q) => setOpenId(q.id)}
        pagination={false}
        controls={false}
        emptyState={
          <EmptyState
            compact
            module="com"
            title="No queries yet"
            description="Raise a query and the school replies here."
            action={{ label: 'Raise a query', onClick: () => setRaiseOpen(true) }}
          />
        }
      />

      <RaiseQueryPanel open={raiseOpen} onOpenChange={setRaiseOpen} guardianId={guardianId} author={author} children={children} defaultChildId={defaultChildId} onRaised={setOpenId} />

      <SidePanel
        open={Boolean(open)}
        onOpenChange={(o) => !o && setOpenId(null)}
        size="wide"
        title={open ? `${open.id} · ${open.category}` : ''}
        description={open ? `${getStudent(open.studentId)?.firstName} · raised ${formatDateTime(open.createdAt, TODAY_ISO)}` : undefined}
        footer={
          open && (
            <div className="w-full">
              <Composer
                sendLabel="Send reply"
                placeholder="Add a reply"
                disabled={open.status === 'resolved'}
                disabledReason="This query is resolved. Raise a new query if you need more help."
                onSend={(text) => {
                  replyToQuery(open.id, text, author)
                  toast.success('Reply sent', { description: open.id })
                }}
              />
            </div>
          )
        }
      >
        {open && (
          <div className="flex flex-col gap-4">
            <StatusPill variant={STATUS[open.status].variant} className="self-start">
              {STATUS[open.status].label}
            </StatusPill>
            <ChatThread items={open.messages.map((m) => ({ id: m.id, mine: m.from === 'parent', author: m.author, text: m.text, at: m.at }))} />
          </div>
        )}
      </SidePanel>
    </div>
  )
}

interface RaiseQueryPanelProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  guardianId: string
  author: string
  children: Student[]
  defaultChildId: string
  onRaised: (id: string) => void
}

function RaiseQueryPanel({ open, onOpenChange, guardianId, author, children, defaultChildId, onRaised }: RaiseQueryPanelProps) {
  const raiseQuery = useDataStore((s) => s.raiseQuery)
  const [studentId, setStudentId] = useState(defaultChildId)
  const [category, setCategory] = useState<QueryCategory | ''>('')
  const [text, setText] = useState('')
  const [submitted, setSubmitted] = useState(false)

  useEffect(() => {
    if (!open) return
    setStudentId(defaultChildId)
    setCategory('')
    setText('')
    setSubmitted(false)
  }, [open, defaultChildId])

  const errors = {
    category: category ? '' : 'Choose a category.',
    text: text.trim().length >= 10 ? '' : 'Describe your query in a sentence or two.',
  }

  function submit() {
    setSubmitted(true)
    if (errors.category || errors.text || !category) return
    const q = raiseQuery({ studentId, guardianId, category, text, author })
    onOpenChange(false)
    toast.success('Query raised', { description: `${q.id} · the school will reply here` })
    onRaised(q.id)
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title="Raise a query"
      description="The right team at school will reply here."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit}>Raise query</Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {children.length > 1 && (
          <Field label="About" htmlFor="query-child">
            <Select value={studentId} onValueChange={setStudentId}>
              <SelectTrigger id="query-child" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {children.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.firstName} {c.lastName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
        <Field label="Category" htmlFor="query-category" error={submitted ? errors.category : ''}>
          <Select value={category} onValueChange={(v) => setCategory(v as QueryCategory)}>
            <SelectTrigger id="query-category" className="w-full" aria-invalid={Boolean(submitted && errors.category)}>
              <SelectValue placeholder="Choose a category" />
            </SelectTrigger>
            <SelectContent>
              {CATEGORIES.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label="Your message" htmlFor="query-text" error={submitted ? errors.text : ''}>
          <Textarea
            id="query-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={5}
            placeholder="What do you need help with?"
            aria-invalid={Boolean(submitted && errors.text)}
          />
        </Field>
      </div>
    </SidePanel>
  )
}

function Field({ label, htmlFor, error, children }: { label: string; htmlFor: string; error?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={htmlFor} className="text-ink2">
        {label}
      </Label>
      {children}
      {error && <p className="text-xs font-medium text-bad">{error}</p>}
    </div>
  )
}
