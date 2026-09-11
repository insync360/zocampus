import { useState } from 'react'
import { NotebookPen, Paperclip } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatDateTime, formatRelativeDay, parseISODate } from '@/lib/format'
import { getHomeworkSeen, getSubject, sectionLabel, subjectShort, TODAY_ISO, type Homework } from '@/mock'
import { AttachmentPreview, DataTable, EmptyState, type Column } from '@/components/app'

interface ClassHomeworkTabProps {
  sectionId: string
  subjectId: string
  /** Newest first. */
  homework: Homework[]
  onPost: () => void
}

/** Homework posted for the class-subject, newest first, with mock read receipts. */
export function ClassHomeworkTab({ sectionId, subjectId, homework, onPost }: ClassHomeworkTabProps) {
  const [preview, setPreview] = useState<Homework | null>(null)
  const label = `${sectionLabel(sectionId)} ${subjectShort(subjectId)}`

  const columns: Column<Homework>[] = [
    {
      id: 'title',
      header: 'Homework',
      hideable: false,
      sortable: true,
      accessor: (h) => h.title,
      cell: (h) => <span className="font-semibold text-ink">{h.title}</span>,
    },
    {
      id: 'description',
      header: 'Description',
      cell: (h) =>
        h.description ? (
          <span className="block max-w-[320px] truncate text-ink2" title={h.description}>
            {h.description}
          </span>
        ) : (
          <span className="text-ink3">—</span>
        ),
    },
    { id: 'due', header: 'Due', width: '170px', sortable: true, accessor: (h) => h.dueDate, cell: (h) => <DueDate iso={h.dueDate} /> },
    {
      id: 'attachment',
      header: 'Attachment',
      width: '200px',
      cell: (h) =>
        h.attachmentName ? (
          <button
            type="button"
            onClick={() => setPreview(h)}
            className="inline-flex max-w-[180px] cursor-pointer items-center gap-1.5 rounded-sm font-medium text-role hover:underline"
            aria-label={`Preview ${h.attachmentName}`}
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
      header: 'Posted',
      width: '170px',
      sortable: true,
      accessor: (h) => h.postedAt,
      cell: (h) => <span className="whitespace-nowrap text-ink2">{formatDateTime(h.postedAt, TODAY_ISO)}</span>,
    },
    {
      id: 'seen',
      header: 'Seen by',
      width: '200px',
      sortable: true,
      accessor: (h) => getHomeworkSeen(h).seen,
      cell: (h) => {
        const { seen, total } = getHomeworkSeen(h)
        return (
          <span className="whitespace-nowrap text-ink2">
            Seen by <span className="font-semibold text-ink tabular-nums">{seen}</span> of {total} parents
          </span>
        )
      },
    },
  ]

  return (
    <>
      <DataTable
        label={`Homework for ${label}`}
        data={homework}
        columns={columns}
        getRowId={(h) => h.id}
        toolbar={
          <p className="pt-2 text-sm text-ink3">
            {homework.length} posted for {label} · newest first · parents see new homework in their app straight away
          </p>
        }
        emptyState={
          <EmptyState
            compact
            module="aca"
            title={`No homework posted for ${label} yet`}
            description={`Post homework and the parents of ${sectionLabel(sectionId)} see it in their app straight away.`}
            action={{ label: 'Post homework', onClick: onPost, icon: NotebookPen }}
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
  const rel = formatRelativeDay(iso, TODAY_ISO)
  const near = rel === 'today' || rel === 'tomorrow' || rel === 'yesterday'
  return (
    <span className={cn('whitespace-nowrap', iso < TODAY_ISO ? 'text-ink3' : 'text-ink')}>
      {formatDate(parseISODate(iso))}
      {near && <span className="text-ink3"> · {rel}</span>}
    </span>
  )
}
