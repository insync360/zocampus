import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Download, Eye, FileText, Paperclip } from 'lucide-react'
import { useT, type TFunction } from '@/i18n'
import { cn } from '@/lib/utils'
import { formatDate, formatTime, parseISODate, relativeDay } from '@/lib/format'
import { getHomework, getStaff, getSubject, homeworkHasFile, isHomeworkDone, learningToday, school, subjectShort, type Homework, type Student } from '@/mock'
import { useLiveData } from '@/store'
import { useIsPhone } from '@/lib/responsive'
import { openFetchedLink } from '@/data/openLink'
import { useLearningActions } from '@/data/learning/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { Dialog, EmptyState, MasterDetail, ModuleChip, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'

type Filter = 'all' | 'tomorrow' | 'attachment'
const FILTERS: Filter[] = ['all', 'tomorrow', 'attachment']

/** "Due tomorrow" / "Was due Tue, 8 Sep". Compares relativeDay (language-free), never translated text. */
function dueText(h: Homework, t: TFunction<'parentLearn'>) {
  const rel = relativeDay(h.dueDate, learningToday())
  const date = formatDate(parseISODate(h.dueDate))
  if (h.dueDate < learningToday()) return rel === 'yesterday' ? t('homework.wasDue.yesterday') : t('homework.wasDue.on', { date })
  return rel === 'today' ? t('homework.due.today') : rel === 'tomorrow' ? t('homework.due.tomorrow') : t('homework.due.on', { date })
}
const matches = (h: Homework, f: Filter) =>
  f === 'all' || (f === 'tomorrow' ? relativeDay(h.dueDate, learningToday()) === 'tomorrow' : Boolean(h.attachmentName))
const dayLabel = (iso: string, c: TFunction<'common'>) => {
  const rel = relativeDay(iso, learningToday())
  return rel === 'today' ? c('today') : rel === 'yesterday' ? c('yesterday') : formatDate(parseISODate(iso))
}

/** Homework for the child's section: list grouped by posting day, detail on the right. "Done" lasts for the session. */
export function HomeworkTab({ child }: { child: Student }) {
  const t = useT('parentLearn')
  const c = useT('common')
  useLiveData()
  const { toggleHomeworkDone, markHomeworkSeen, homeworkAttachmentLink } = useLearningActions()
  const [params] = useSearchParams()
  const [filter, setFilter] = useState<Filter>('all')
  // A notification's link opens its homework (?hw=).
  const [selectedId, setSelectedId] = useState<string | null>(() => params.get('hw'))
  const [previewOpen, setPreviewOpen] = useState(false)
  const [saving, setSaving] = useState<string | null>(null)

  const all = getHomework(child.sectionId)
  const list = all.filter((h) => matches(h, filter))
  const selected = list.find((h) => h.id === selectedId) ?? list[0]
  const isDone = (h: Homework) => isHomeworkDone(child.id, h.id)
  const doneCount = all.filter(isDone).length
  const filterLabel: Record<Filter, string> = {
    all: c('all'),
    tomorrow: t('homework.filter.dueTomorrow'),
    attachment: t('homework.filter.attachment'),
  }

  // The parent opened it: the teacher's "seen by" counts this family (once per homework and child; Prompt 24). On a
  // phone the list comes first, so only a homework the parent tapped (or a notification opened) counts as opened.
  const isPhone = useIsPhone()
  const shownId = isPhone && !list.some((h) => h.id === selectedId) ? undefined : selected?.id
  useEffect(() => {
    if (shownId) void markHomeworkSeen(child.id, shownId).catch(() => undefined)
  }, [shownId, child.id, markHomeworkSeen])

  async function setDone(h: Homework, done: boolean, announce: boolean) {
    if (saving) return
    setSaving(h.id)
    try {
      await toggleHomeworkDone(child.id, h.id, done)
      if (announce) toast.success(done ? t('homework.markedDone') : t('homework.markedNotDone'))
    } catch (error) {
      toast.error(t('homework.doneFailed'), { description: actionErrorMessage(error) })
    } finally {
      setSaving(null)
    }
  }

  /** A stored file opens through a short-lived signed link; the demo's files open the preview. */
  function openAttachment(h: Homework) {
    if (!homeworkHasFile(h.id)) return setPreviewOpen(true)
    openFetchedLink(
      () => homeworkAttachmentLink(h.id),
      (error) => toast.error(t('homework.openFailed'), { description: actionErrorMessage(error) }),
    )
  }

  if (all.length === 0) {
    return <EmptyState module="aca" title={t('homework.empty.title')} description={t('homework.empty.description', { name: child.firstName })} />
  }

  // Group by the day it was posted, newest first (getHomework is already sorted).
  const groups: { label: string; items: Homework[] }[] = []
  for (const h of list) {
    const label = dayLabel(h.postedAt.slice(0, 10), c)
    const last = groups[groups.length - 1]
    if (last?.label === label) last.items.push(h)
    else groups.push({ label, items: [h] })
  }

  const teacherOf = (h: Homework) => getStaff(h.teacherId)?.name ?? t('homework.teacher')

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="radiogroup" aria-label={t('homework.filter.label')} className="inline-flex flex-wrap rounded-control border border-line bg-paper p-0.5">
          {FILTERS.map((value) => (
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
              {filterLabel[value]}
              <span className="text-xs text-ink3 tabular-nums">{all.filter((h) => matches(h, value)).length}</span>
            </button>
          ))}
        </div>
        <p className="text-sm text-ink3">{t('homework.ticked', { done: doneCount, total: all.length })}</p>
      </div>

      <MasterDetail
        className="h-[min(640px,calc(100vh-260px))]"
        listTitle={t('homework.tasks', { count: list.length })}
        list={
          list.length === 0 ? (
            <EmptyState
              compact
              title={t('homework.noMatch.title')}
              description={t('homework.noMatch.description')}
              action={{ label: t('homework.noMatch.action'), onClick: () => setFilter('all') }}
            />
          ) : (
            groups.map((g) => (
              <div key={g.label}>
                <p className="sticky top-0 z-[1] border-b border-line bg-paper2 px-4 py-1.5 text-[11px] font-bold tracking-wider text-ink3 uppercase">{g.label}</p>
                {g.items.map((h) => {
                  const done = isDone(h)
                  const active = selected?.id === h.id
                  const meta = `${teacherOf(h)} · ${dueText(h, t)}`
                  return (
                    <div
                      key={h.id}
                      className={cn(
                        'flex items-start gap-3 border-b border-line px-4 py-3',
                        active ? 'bg-role-tint shadow-[inset_3px_0_0_var(--role-accent)]' : 'hover:bg-paper2',
                      )}
                    >
                      <Checkbox
                        className="mt-1"
                        checked={done}
                        disabled={saving === h.id}
                        onCheckedChange={() => void setDone(h, !done, false)}
                        aria-label={t('homework.doneFor', { title: h.title })}
                      />
                      <button
                        type="button"
                        onClick={() => setSelectedId(h.id)}
                        aria-current={active ? 'true' : undefined}
                        className="min-w-0 flex-1 cursor-pointer rounded-sm text-left"
                      >
                        <span className="flex items-center gap-2">
                          <ModuleChip module="aca" label={subjectShort(h.subjectId)} icon={false} />
                          {h.attachmentName && <Paperclip className="size-3.5 text-ink3" aria-label={t('homework.hasAttachment')} />}
                        </span>
                        <span className={cn('mt-1 block text-sm font-semibold', done ? 'text-ink3 line-through' : 'text-ink')}>{h.title}</span>
                        <span className="block truncate text-xs text-ink3" title={meta}>
                          {meta}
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
              saving={saving === selected.id}
              onToggle={() => void setDone(selected, !isDone(selected), true)}
              onPreview={() => openAttachment(selected)}
            />
          ) : (
            <EmptyState compact title={t('homework.pick.title')} description={t('homework.pick.description')} />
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
                {c('close')}
              </Button>
              <Button onClick={() => toast.success(t('homework.downloaded'), { description: selected.attachmentName })}>
                <Download />
                {c('download')}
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
              <p className="mt-6 text-xs text-ink3">{t('homework.demoDocument')}</p>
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
  saving?: boolean
}

function HomeworkDetail({ homework: h, teacher, done, onToggle, onPreview, saving = false }: HomeworkDetailProps) {
  const t = useT('parentLearn')
  const overdue = !done && h.dueDate < learningToday()
  const [date, time] = h.postedAt.split('T')

  return (
    <article className="flex flex-col gap-5 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <ModuleChip module="aca" label={getSubject(h.subjectId)?.name} />
          <h3 className={cn('mt-2 text-xl font-bold', done ? 'text-ink3 line-through' : 'text-ink')}>{h.title}</h3>
          <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink3">
            {dueText(h, t)} · {formatDate(parseISODate(h.dueDate))}
            <StatusPill variant={done ? 'good' : overdue ? 'bad' : 'neutral'} size="sm">
              {done ? t('homework.status.done') : overdue ? t('homework.status.pastDue') : t('homework.status.toDo')}
            </StatusPill>
          </p>
        </div>
        <Button variant={done ? 'outline' : 'default'} onClick={onToggle} disabled={saving}>
          {done ? t('homework.markNotDone') : t('homework.markDone')}
        </Button>
      </div>

      <p className="text-sm leading-relaxed whitespace-pre-line text-ink2">{h.description}</p>

      {h.attachmentName && (
        <button type="button" onClick={onPreview} className="flex max-w-md cursor-pointer items-center gap-3 rounded-card border border-line p-3 text-left hover:bg-paper2">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-control bg-aca-tint text-aca">
            <FileText className="size-5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-ink" title={h.attachmentName}>
              {h.attachmentName}
            </span>
            <span className="block text-xs text-ink3">{t('pdfPreview')}</span>
          </span>
          <Eye className="size-4 text-ink3" aria-hidden />
        </button>
      )}

      <p className="border-t border-line pt-4 text-sm text-ink3">
        {t.rich('homework.postedBy', {
          teacher: <span className="font-semibold text-ink2">{teacher}</span>,
          date: formatDate(parseISODate(date)),
          time: formatTime(time),
        })}
      </p>
    </article>
  )
}
