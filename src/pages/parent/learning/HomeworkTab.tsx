import { useState } from 'react'
import { Download, Eye, FileText, Paperclip } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatRelativeDay, formatTime, parseISODate } from '@/lib/format'
import { getHomework, getStaff, getSubject, school, subjectShort, TODAY_ISO, type Homework, type Student } from '@/mock'
import { useDataStore } from '@/store'
import { Dialog, EmptyState, MasterDetail, ModuleChip, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'

type Filter = 'all' | 'tomorrow' | 'attachment'
const FILTERS: [Filter, string][] = [
  ['all', 'All'],
  ['tomorrow', 'Due tomorrow'],
  ['attachment', 'Has attachment'],
]

const dueText = (h: Homework) => {
  const rel = formatRelativeDay(h.dueDate, TODAY_ISO)
  return h.dueDate < TODAY_ISO ? `Was due ${rel}` : `Due ${rel}`
}
const matches = (h: Homework, f: Filter) =>
  f === 'all' || (f === 'tomorrow' ? formatRelativeDay(h.dueDate, TODAY_ISO) === 'tomorrow' : Boolean(h.attachmentName))
const dayLabel = (iso: string) => {
  const rel = formatRelativeDay(iso, TODAY_ISO)
  return rel === 'today' ? 'Today' : rel === 'yesterday' ? 'Yesterday' : formatDate(parseISODate(iso))
}

/** Homework for the child's section: list grouped by posting day, detail on the right. "Done" lasts for the session. */
export function HomeworkTab({ child }: { child: Student }) {
  const doneKeys = useDataStore((s) => s.homeworkDone)
  const toggleDone = useDataStore((s) => s.toggleHomeworkDone)
  const [filter, setFilter] = useState<Filter>('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)

  const all = getHomework(child.sectionId)
  const list = all.filter((h) => matches(h, filter))
  const selected = list.find((h) => h.id === selectedId) ?? list[0]
  const isDone = (h: Homework) => doneKeys.includes(`${child.id}:${h.id}`)
  const doneCount = all.filter(isDone).length

  if (all.length === 0) {
    return <EmptyState module="aca" title="No homework yet" description={`Homework from ${child.firstName}'s teachers appears here as soon as it's posted.`} />
  }

  // Group by the day it was posted, newest first (getHomework is already sorted).
  const groups: { label: string; items: Homework[] }[] = []
  for (const h of list) {
    const label = dayLabel(h.postedAt.slice(0, 10))
    const last = groups[groups.length - 1]
    if (last?.label === label) last.items.push(h)
    else groups.push({ label, items: [h] })
  }

  const teacherOf = (h: Homework) => getStaff(h.teacherId)?.name ?? 'Teacher'

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="radiogroup" aria-label="Filter homework" className="inline-flex rounded-control border border-line bg-paper p-0.5">
          {FILTERS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={filter === value}
              onClick={() => setFilter(value)}
              className={cn(
                'flex h-8 cursor-pointer items-center gap-1.5 rounded-[6px] px-3 text-sm font-semibold',
                filter === value ? 'bg-role-tint text-role' : 'text-ink2 hover:bg-paper2',
              )}
            >
              {label}
              <span className="text-xs text-ink3 tabular-nums">{all.filter((h) => matches(h, value)).length}</span>
            </button>
          ))}
        </div>
        <p className="text-sm text-ink3">
          {doneCount} of {all.length} ticked as done
        </p>
      </div>

      <MasterDetail
        className="h-[min(640px,calc(100vh-260px))]"
        listTitle={`${list.length} ${list.length === 1 ? 'task' : 'tasks'}`}
        list={
          list.length === 0 ? (
            <EmptyState compact title="Nothing matches this filter" description="Try another filter to see more homework." action={{ label: 'Show all', onClick: () => setFilter('all') }} />
          ) : (
            groups.map((g) => (
              <div key={g.label}>
                <p className="sticky top-0 z-[1] border-b border-line bg-paper2 px-4 py-1.5 text-[11px] font-bold tracking-wider text-ink3 uppercase">{g.label}</p>
                {g.items.map((h) => {
                  const done = isDone(h)
                  const active = selected?.id === h.id
                  return (
                    <div
                      key={h.id}
                      className={cn(
                        'flex items-start gap-3 border-b border-line px-4 py-3',
                        active ? 'bg-role-tint shadow-[inset_3px_0_0_var(--role-accent)]' : 'hover:bg-paper2',
                      )}
                    >
                      <Checkbox className="mt-1" checked={done} onCheckedChange={() => toggleDone(child.id, h.id)} aria-label={`Done: ${h.title}`} />
                      <button
                        type="button"
                        onClick={() => setSelectedId(h.id)}
                        aria-current={active ? 'true' : undefined}
                        className="min-w-0 flex-1 cursor-pointer rounded-sm text-left"
                      >
                        <span className="flex items-center gap-2">
                          <ModuleChip module="aca" label={subjectShort(h.subjectId)} icon={false} />
                          {h.attachmentName && <Paperclip className="size-3.5 text-ink3" aria-label="Has an attachment" />}
                        </span>
                        <span className={cn('mt-1 block text-sm font-semibold', done ? 'text-ink3 line-through' : 'text-ink')}>{h.title}</span>
                        <span className="block truncate text-xs text-ink3">
                          {teacherOf(h)} · {dueText(h)}
                        </span>
                      </button>
                    </div>
                  )
                })}
              </div>
            ))
          )
        }
        detail={
          selected ? (
            <HomeworkDetail
              homework={selected}
              teacher={teacherOf(selected)}
              done={isDone(selected)}
              onToggle={() => {
                const wasDone = isDone(selected)
                toggleDone(child.id, selected.id)
                toast.success(wasDone ? 'Marked as not done' : 'Marked as done')
              }}
              onPreview={() => setPreviewOpen(true)}
            />
          ) : (
            <EmptyState compact title="Pick a task" description="Choose homework on the left to see the details." />
          )
        }
      />

      {selected?.attachmentName && (
        <Dialog
          open={previewOpen}
          onOpenChange={setPreviewOpen}
          size="lg"
          title={selected.attachmentName}
          description={`${getSubject(selected.subjectId)?.name} · ${teacherOf(selected)}`}
          footer={
            <>
              <Button variant="outline" onClick={() => setPreviewOpen(false)}>
                Close
              </Button>
              <Button onClick={() => toast.success('Attachment downloaded', { description: selected.attachmentName })}>
                <Download />
                Download
              </Button>
            </>
          }
        >
          <div className="rounded-card bg-paper2 p-6">
            <div className="mx-auto aspect-[1/1.3] w-full max-w-sm rounded-md bg-paper p-6 shadow-sm ring-1 ring-line">
              <p className="text-[11px] font-bold tracking-wide text-ink3 uppercase">{school.name}</p>
              <p className="mt-2 font-bold text-ink">{selected.title}</p>
              <p className="text-xs text-ink3">{getSubject(selected.subjectId)?.name}</p>
              <div className="mt-5 space-y-2.5" aria-hidden>
                {[92, 78, 85, 60, 88, 72, 54, 80].map((w, i) => (
                  <div key={i} className="h-2 rounded-full bg-line" style={{ width: `${w}%` }} />
                ))}
              </div>
              <p className="mt-6 text-xs text-ink3">Preview of a demo document</p>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}

interface HomeworkDetailProps {
  homework: Homework
  teacher: string
  done: boolean
  onToggle: () => void
  onPreview: () => void
}

function HomeworkDetail({ homework: h, teacher, done, onToggle, onPreview }: HomeworkDetailProps) {
  const overdue = !done && h.dueDate < TODAY_ISO
  const [date, time] = h.postedAt.split('T')

  return (
    <article className="flex flex-col gap-5 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <ModuleChip module="aca" label={getSubject(h.subjectId)?.name} />
          <h3 className={cn('mt-2 text-xl font-bold', done ? 'text-ink3 line-through' : 'text-ink')}>{h.title}</h3>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink3">
            {dueText(h)} · {formatDate(parseISODate(h.dueDate))}
            <StatusPill variant={done ? 'good' : overdue ? 'bad' : 'neutral'} size="sm">
              {done ? 'Done' : overdue ? 'Past due' : 'To do'}
            </StatusPill>
          </p>
        </div>
        <Button variant={done ? 'outline' : 'default'} onClick={onToggle}>
          {done ? 'Mark as not done' : 'Mark as done'}
        </Button>
      </div>

      <p className="text-sm leading-relaxed whitespace-pre-line text-ink2">{h.description}</p>

      {h.attachmentName && (
        <button type="button" onClick={onPreview} className="flex max-w-md cursor-pointer items-center gap-3 rounded-card border border-line p-3 text-left hover:bg-paper2">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-control bg-aca-tint text-aca">
            <FileText className="size-5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-ink">{h.attachmentName}</span>
            <span className="block text-xs text-ink3">PDF · Open preview</span>
          </span>
          <Eye className="size-4 text-ink3" aria-hidden />
        </button>
      )}

      <p className="border-t border-line pt-4 text-sm text-ink3">
        Posted by <span className="font-semibold text-ink2">{teacher}</span>, {formatDate(parseISODate(date))} {formatTime(time)}
      </p>
    </article>
  )
}
