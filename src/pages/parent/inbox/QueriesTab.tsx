import { useEffect, useState, type ReactNode } from 'react'
import { MessageSquarePlus } from 'lucide-react'
import { useT, type Key } from '@/i18n'
import type { StatusKey } from '@/lib/design'
import { formatDateTime } from '@/lib/format'
import { getGuardian, getQueriesFor, getStudent, TODAY_ISO, type ParentQuery, type QueryCategory, type QueryStatus, type Student } from '@/mock'
import { useThreadActions } from '@/data/threads/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { DataTable, EmptyState, SidePanel, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { ChatThread, Composer } from './Chat'

const CATEGORIES: QueryCategory[] = ['Fees', 'Transport', 'Academics', 'Other']
/** Categories are stored in English; parents see them in their language. */
const CATEGORY_KEY: Record<QueryCategory, Key<'parentInbox'>> = {
  Fees: 'queries.category.fees',
  Transport: 'queries.category.transport',
  Academics: 'queries.category.academics',
  Other: 'queries.category.other',
}
const STATUS: Record<QueryStatus, { variant: StatusKey; labelKey: Key<'common'> }> = {
  open: { variant: 'warn', labelKey: 'status.open' },
  in_progress: { variant: 'neutral', labelKey: 'status.inProgress' },
  resolved: { variant: 'good', labelKey: 'status.resolved' },
}

/** A family's support tickets: raise a query, see status, read the school's replies. */
export function QueriesTab({ guardianId, children, defaultChildId }: { guardianId: string; children: Student[]; defaultChildId: string }) {
  const t = useT('parentInbox')
  const c = useT('common')
  // Prompt 23: the API in a real session, the store in a dev-switcher session.
  const { replyToQuery } = useThreadActions()
  const [raiseOpen, setRaiseOpen] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const queries = getQueriesFor(guardianId)
  const open = queries.find((q) => q.id === openId)
  const author = getGuardian(guardianId)?.name ?? t('queries.parent')

  const columns: Column<ParentQuery>[] = [
    { id: 'id', header: t('queries.col.ticket'), accessor: (q) => q.id, sortable: true, cell: (q) => <span className="font-semibold text-ink tabular-nums">{q.id}</span> },
    { id: 'child', header: t('queries.col.child'), accessor: (q) => getStudent(q.studentId)?.firstName },
    { id: 'category', header: t('queries.col.category'), accessor: (q) => t(CATEGORY_KEY[q.category]), sortable: true },
    { id: 'subject', header: t('queries.col.query'), cell: (q) => <span className="line-clamp-1 text-ink2">{q.messages[0]?.text}</span> },
    {
      id: 'status',
      header: t('queries.col.status'),
      accessor: (q) => q.status,
      cell: (q) => (
        <StatusPill variant={STATUS[q.status].variant} size="sm">
          {c(STATUS[q.status].labelKey)}
        </StatusPill>
      ),
    },
    {
      id: 'updated',
      header: t('queries.col.updated'),
      accessor: (q) => q.updatedAt,
      sortable: true,
      cell: (q) => <span className="whitespace-nowrap text-ink2">{formatDateTime(q.updatedAt, TODAY_ISO)}</span>,
    },
  ]

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 flex-1 text-sm text-ink3">{t('queries.intro')}</p>
        <Button onClick={() => setRaiseOpen(true)}>
          <MessageSquarePlus />
          {t('queries.raise')}
        </Button>
      </div>

      <DataTable
        label={t('queries.tableLabel')}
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
            title={t('queries.empty.title')}
            description={t('queries.empty.description')}
            action={{ label: t('queries.raise'), onClick: () => setRaiseOpen(true) }}
          />
        }
      />

      <RaiseQueryPanel open={raiseOpen} onOpenChange={setRaiseOpen} guardianId={guardianId} author={author} children={children} defaultChildId={defaultChildId} onRaised={setOpenId} />

      <SidePanel
        open={Boolean(open)}
        onOpenChange={(o) => !o && setOpenId(null)}
        size="wide"
        title={open ? `${open.id} · ${t(CATEGORY_KEY[open.category])}` : ''}
        description={open ? t('queries.raisedMeta', { child: getStudent(open.studentId)?.firstName ?? '', when: formatDateTime(open.createdAt, TODAY_ISO) }) : undefined}
        footer={
          open && (
            <div className="w-full">
              <Composer
                sendLabel={t('queries.sendReply')}
                placeholder={t('queries.replyPlaceholder')}
                disabled={open.status === 'resolved'}
                disabledReason={t('queries.resolvedNote')}
                onSend={async (text) => {
                  try {
                    await replyToQuery(open.id, text, author)
                    toast.success(t('queries.replySent'), { description: open.id })
                    return true
                  } catch (error) {
                    toast.error(t('queries.replyFailed'), { description: actionErrorMessage(error) })
                    return false
                  }
                }}
              />
            </div>
          )
        }
      >
        {open && (
          <div className="flex flex-col gap-4">
            <StatusPill variant={STATUS[open.status].variant} className="self-start">
              {c(STATUS[open.status].labelKey)}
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
  const t = useT('parentInbox')
  const c = useT('common')
  const { raiseQuery } = useThreadActions()
  const [studentId, setStudentId] = useState(defaultChildId)
  const [saving, setSaving] = useState(false)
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
    category: category ? '' : t('queries.error.category'),
    text: text.trim().length >= 10 ? '' : t('queries.error.text'),
  }

  async function submit() {
    setSubmitted(true)
    if (errors.category || errors.text || !category || saving) return
    setSaving(true)
    try {
      const q = await raiseQuery({ studentId, guardianId, category, text, author })
      onOpenChange(false)
      toast.success(t('queries.raised'), { description: t('queries.raisedDesc', { id: q.id }) })
      onRaised(q.id)
    } catch (error) {
      toast.error(t('queries.raiseFailed'), { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <SidePanel
      open={open}
      onOpenChange={onOpenChange}
      title={t('queries.raise')}
      description={t('queries.panelDescription')}
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {c('cancel')}
          </Button>
          <Button onClick={() => void submit()} disabled={saving}>
            {t('queries.submit')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {children.length > 1 && (
          <Field label={t('queries.field.about')} htmlFor="query-child">
            <Select value={studentId} onValueChange={setStudentId}>
              <SelectTrigger id="query-child" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {children.map((ch) => (
                  <SelectItem key={ch.id} value={ch.id}>
                    {ch.firstName} {ch.lastName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
        <Field label={t('queries.col.category')} htmlFor="query-category" error={submitted ? errors.category : ''}>
          <Select value={category} onValueChange={(v) => setCategory(v as QueryCategory)}>
            <SelectTrigger id="query-category" className="w-full" aria-invalid={Boolean(submitted && errors.category)}>
              <SelectValue placeholder={t('queries.field.categoryPlaceholder')} />
            </SelectTrigger>
            <SelectContent>
              {CATEGORIES.map((cat) => (
                <SelectItem key={cat} value={cat}>
                  {t(CATEGORY_KEY[cat])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field label={t('queries.field.message')} htmlFor="query-text" error={submitted ? errors.text : ''}>
          <Textarea
            id="query-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={5}
            placeholder={t('queries.field.messagePlaceholder')}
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
