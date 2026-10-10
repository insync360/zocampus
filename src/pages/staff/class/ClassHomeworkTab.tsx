import { useState } from 'react'
import { NotebookPen, Paperclip } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatDateTime, formatRelativeDay, parseISODate, relativeDay } from '@/lib/format'
import { useT } from '@/i18n'
import { getHomeworkSeen, getSubject, homeworkHasFile, learningToday, sectionLabel, subjectShort, type Homework } from '@/mock'
import { AttachmentPreview, DataTable, EmptyState, toast, type Column } from '@/components/app'
import { openFetchedLink } from '@/data/openLink'
import { useLearningActions } from '@/data/learning/actions'
import { actionErrorMessage } from '@/data/people/actions'

interface ClassHomeworkTabProps {
  sectionId: string
  subjectId: string
  /** Newest first. */
  homework: Homework[]
  onPost: () => void
}

/** Homework posted for the class-subject, newest first, with mock read receipts. */
export function ClassHomeworkTab({ sectionId, subjectId, homework, onPost }: ClassHomeworkTabProps) {
  const t = useT('teacher')
  const c = useT('common')
  const [preview, setPreview] = useState<Homework | null>(null)
  const { homeworkAttachmentLink } = useLearningActions()
  const TODAY_ISO = learningToday()
  /** A stored file opens through a short-lived signed link (Prompt 24); the mock's demo files open the preview. */
  const open = (h: Homework) => {
    if (!homeworkHasFile(h.id)) return setPreview(h)
    openFetchedLink(
      () => homeworkAttachmentLink(h.id),
      (error) => toast.error(t('hw.openFailed'), { description: actionErrorMessage(error) }),
    )
  }
  const label = `${sectionLabel(sectionId)} ${subjectShort(subjectId)}`

  const columns: Column<Homework>[] = [
    {
      id: 'title',
      header: c('homework'),
      hideable: false,
      sortable: true,
      accessor: (h) => h.title,
      cell: (h) => <span className="font-semibold text-ink">{h.title}</span>,
    },
    {
      id: 'description',
      header: t('hw.description'),
      cell: (h) =>
        h.description ? (
          <span className="block max-w-[320px] truncate text-ink2" title={h.description}>
            {h.description}
          </span>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
    { id: 'due', header: t('hw.due'), width: '170px', sortable: true, accessor: (h) => h.dueDate, cell: (h) => <DueDate iso={h.dueDate} /> },
    {
      id: 'attachment',
      header: t('hw.attachment'),
      width: '200px',
      cell: (h) =>
        h.attachmentName ? (
          <button
            type="button"
            onClick={() => open(h)}
            className="inline-flex max-w-[180px] cursor-pointer items-center gap-1.5 rounded-sm font-medium text-role hover:underline"
            aria-label={t('hw.preview', { name: h.attachmentName })}
            title={h.attachmentName}
          >
            <Paperclip className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">{h.attachmentName}</span>
          </button>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
    {
      id: 'posted',
      header: t('hw.posted'),
      width: '170px',
      sortable: true,
      accessor: (h) => h.postedAt,
      cell: (h) => <span className="whitespace-nowrap text-ink2">{formatDateTime(h.postedAt, TODAY_ISO)}</span>,
    },
    {
      id: 'seen',
      header: t('hw.seenByCol'),
      width: '200px',
      sortable: true,
      accessor: (h) => getHomeworkSeen(h).seen,
      cell: (h) => {
        const { seen, total } = getHomeworkSeen(h)
        return <span className="text-ink2">{t.rich('hw.seenBy', { seen: <span className="font-semibold text-ink tabular-nums">{seen}</span>, total })}</span>
      },
    },
  ]

  return (
    <>
      <DataTable
        label={t('hw.tableLabel', { label })}
        data={homework}
        columns={columns}
        getRowId={(h) => h.id}
        toolbar={<p className="pt-2 text-sm text-ink3">{t('hw.toolbar', { count: homework.length, label })}</p>}
        emptyState={
          <EmptyState
            compact
            module="aca"
            title={t('hw.emptyTitle', { label })}
            description={t('hw.emptyDesc', { section: sectionLabel(sectionId) })}
            action={{ label: t('postHomework'), onClick: onPost, icon: NotebookPen }}
          />
        }
      />
      {preview?.attachmentName && (
        <AttachmentPreview
          open
          onOpenChange={(o) => !o && setPreview(null)}
          fileName={preview.attachmentName}
          title={preview.title}
          subtitle={`${getSubject(preview.subjectId)?.name} · ${sectionLabel(preview.sectionId)}`}
        />
      )}
    </>
  )
}

function DueDate({ iso }: { iso: string }) {
  const TODAY_ISO = learningToday()
  // Compare the relative day, never its (translated) text.
  const near = relativeDay(iso, TODAY_ISO) !== null
  return (
    <span className={cn('whitespace-nowrap', iso < TODAY_ISO ? 'text-ink3' : 'text-ink')}>
      {formatDate(parseISODate(iso))}
      {near && <span className="text-ink3"> · {formatRelativeDay(iso, TODAY_ISO)}</span>}
    </span>
  )
}
