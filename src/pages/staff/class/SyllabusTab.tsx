import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Check, StickyNote } from 'lucide-react'
import { formatDayMonth, parseISODate } from '@/lib/format'
import { useT } from '@/i18n'
import { getSyllabus, sectionLabel, subjectShort, type Chapter } from '@/mock'
import { newIdempotencyKey } from '@/lib/api'
import { useLearningActions } from '@/data/learning/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { DataTable, EmptyState, StatusPill, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { CHAPTER_STATUS, isOverdue, targetRange } from './syllabus'
import { SyllabusProgressCard } from './SyllabusProgressCard'
import { UpdateProgressPanel } from './UpdateProgressPanel'

/** Chapters (65%) and progress (35%) for one class-subject. Row click opens "Update progress". */
export function SyllabusTab({ sectionId, subjectId }: { sectionId: string; subjectId: string }) {
  const navigate = useNavigate()
  const t = useT('teacher')
  const { updateChapter } = useLearningActions()
  const [saving, setSaving] = useState(false)
  // One idempotency key per opening of the panel (a retried save is the same write).
  const [saveKey, setSaveKey] = useState(newIdempotencyKey)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [panelOpen, setPanelOpen] = useState(false)
  // Each opening gets fresh form state, while closing keeps its slide-out animation.
  const [openCount, setOpenCount] = useState(0)

  const plan = getSyllabus(sectionId, subjectId)
  const label = `${sectionLabel(sectionId)} ${subjectShort(subjectId)}`

  if (!plan) {
    return (
      <EmptyState
        module="aca"
        title={t('syl.noPlan', { label })}
        description={t('syl.noPlanDesc')}
        action={{ label: t('backToToday'), onClick: () => navigate('/staff') }}
      />
    )
  }

  const chapters = plan.chapters
  const numberOf = new Map(chapters.map((c, i) => [c.id, i + 1]))
  const editing = chapters.find((c) => c.id === editingId)
  const count = (s: Chapter['status']) => chapters.filter((c) => c.status === s).length
  const overdue = chapters.filter(isOverdue).length

  function openPanel(c: Chapter) {
    setSaveKey(newIdempotencyKey())
    setEditingId(c.id)
    setOpenCount((n) => n + 1)
    setPanelOpen(true)
  }

  async function save(ch: Chapter, progressPct: number, note: string) {
    if (saving) return
    setSaving(true)
    try {
      const now = await updateChapter(plan!.id, ch, progressPct, note, { idempotencyKey: saveKey })
      setPanelOpen(false)
      toast.success(t('syl.saved'), { description: t('syl.savedDesc', { title: ch.title, pct: progressPct, now }) })
    } catch (error) {
      toast.error(t('syl.saveFailed'), { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  async function markCompleted(ch: Chapter) {
    if (saving) return
    setSaving(true)
    try {
      const now = await updateChapter(plan!.id, ch, 100, ch.note ?? '')
      toast.success(t('syl.markedCompleted'), { description: t('syl.markedCompletedDesc', { title: ch.title, now }) })
    } catch (error) {
      toast.error(t('syl.saveFailed'), { description: actionErrorMessage(error) })
    } finally {
      setSaving(false)
    }
  }

  const columns: Column<Chapter>[] = [
    {
      id: 'index',
      header: '#',
      width: '52px',
      align: 'right',
      hideable: false,
      sortable: true,
      accessor: (c) => numberOf.get(c.id) ?? 0,
      cell: (c) => <span className="font-semibold text-ink3 tabular-nums">{numberOf.get(c.id)}</span>,
    },
    {
      id: 'chapter',
      header: t('syl.colChapter'),
      hideable: false,
      sortable: true,
      accessor: (c) => c.title,
      cell: (c) => (
        <div className="py-2">
          <p className="flex items-center gap-1.5 font-semibold text-ink">
            {c.title}
            {c.note && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="inline-flex text-ink3" aria-label={t('syl.noteAria', { note: c.note })}>
                    <StickyNote className="size-3.5" aria-hidden />
                  </span>
                </TooltipTrigger>
                <TooltipContent className="max-w-xs">{c.note}</TooltipContent>
              </Tooltip>
            )}
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink3">
            {targetRange(c)}
            {isOverdue(c) && (
              <StatusPill variant="bad" size="sm">
                {t('overdue')}
              </StatusPill>
            )}
          </p>
        </div>
      ),
    },
    {
      id: 'status',
      header: t('status'),
      width: '128px',
      sortable: true,
      accessor: (c) => CHAPTER_STATUS[c.status].order,
      cell: (c) => (
        <StatusPill variant={CHAPTER_STATUS[c.status].variant} size="sm">
          {t(`chapter.${c.status}`)}
        </StatusPill>
      ),
    },
    {
      id: 'progress',
      header: t('progress'),
      width: '136px',
      sortable: true,
      accessor: (c) => c.progressPct,
      cell: (c) => (
        <span className="flex items-center gap-2">
          <span
            role="progressbar"
            aria-label={t('syl.progressAria', { title: c.title })}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={c.progressPct}
            className="h-1.5 w-14 shrink-0 overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset"
          >
            <span className="block h-full rounded-full bg-aca" style={{ width: `${c.progressPct}%` }} />
          </span>
          <span className="text-xs font-semibold text-ink2 tabular-nums">{c.progressPct}%</span>
        </span>
      ),
    },
    {
      id: 'completed',
      header: t('syl.colCompletedOn'),
      width: '156px',
      sortable: true,
      accessor: (c) => c.actualEnd,
      cell: (c) =>
        c.actualEnd ? (
          <span className="whitespace-nowrap text-ink2">{formatDayMonth(parseISODate(c.actualEnd))}</span>
        ) : c.status === 'in_progress' ? (
          <Button
            size="sm"
            variant="outline"
            className="h-auto min-h-8 px-2.5 py-1 text-left text-xs whitespace-normal"
            disabled={saving}
            onClick={(e) => {
              e.stopPropagation()
              markCompleted(c)
            }}
          >
            <Check />
            {t('syl.markCompleted')}
          </Button>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
  ]

  const summary = [
    t('syl.nChapters', { count: chapters.length }),
    t('syl.nCompleted', { count: count('completed') }),
    t('syl.nInProgress', { count: count('in_progress') }),
    t('syl.nNotStarted', { count: count('not_started') }),
    overdue ? t('syl.nOverdue', { count: overdue }) : '',
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,65fr)_minmax(0,35fr)]">
        <DataTable
          label={t('syl.tableLabel', { label })}
          data={chapters}
          columns={columns}
          getRowId={(c) => c.id}
          onRowClick={openPanel}
          pagination={false}
          controls={false}
          maxHeight="none"
          toolbar={<p className="text-sm text-ink3">{t('syl.toolbar', { list: summary })}</p>}
        />
        <SyllabusProgressCard plan={plan} />
      </div>

      <UpdateProgressPanel
        key={`${editingId}-${openCount}`}
        chapter={editing}
        number={editing ? numberOf.get(editing.id) : undefined}
        open={panelOpen && Boolean(editing)}
        onOpenChange={setPanelOpen}
        onSave={save}
        saving={saving}
      />
    </>
  )
}
