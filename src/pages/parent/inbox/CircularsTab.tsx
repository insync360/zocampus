import { useState } from 'react'
import { Eye, FileText, Paperclip } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDate, formatDateTime, parseISODate } from '@/lib/format'
import { getInboxFor, TODAY_ISO, type Announcement, type Student } from '@/mock'
import { useDataStore } from '@/store'
import { AttachmentPreview, EmptyState, MasterDetail, MasterListItem } from '@/components/app'

const CHANNEL_LABEL = { push: 'app', whatsapp: 'WhatsApp', sms: 'SMS' } as const
const firstLine = (body: string) => body.split(/(?<=[.!?])\s+/)[0]

/** Circulars for the selected child's parents, newest first. Opening one marks it read. */
export function CircularsTab({ child }: { child: Student }) {
  const markAnnouncementRead = useDataStore((s) => s.markAnnouncementRead)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)

  const items = getInboxFor(child.id)
  const unread = items.filter((a) => a.unread).length
  const selected = items.find((a) => a.id === selectedId)

  function open(a: Announcement) {
    setSelectedId(a.id)
    if (a.unread) markAnnouncementRead(a.id)
  }

  if (items.length === 0) {
    return <EmptyState module="com" title="No circulars yet" description="Notices from the school appear here as soon as they're sent." />
  }

  return (
    <>
      <MasterDetail
        className="h-[min(640px,calc(100vh-240px))]"
        listTitle={unread ? `${items.length} circulars · ${unread} unread` : `${items.length} circulars`}
        list={items.map((a) => (
          <MasterListItem key={a.id} selected={a.id === selectedId} onClick={() => open(a)} className="items-start">
            <span aria-hidden className={cn('mt-1.5 size-2 shrink-0 rounded-full', a.unread ? 'bg-role' : 'bg-transparent')} />
            <span className="min-w-0 flex-1">
              <span className="flex items-start justify-between gap-2">
                <span className={cn('text-sm', a.unread ? 'font-bold text-ink' : 'font-semibold text-ink2')}>
                  {a.unread && <span className="sr-only">Unread: </span>}
                  {a.title}
                </span>
                <span className="shrink-0 text-[11px] text-ink3">{formatDate(parseISODate(a.sentAt.slice(0, 10))).split(', ')[1]}</span>
              </span>
              <span className="mt-0.5 line-clamp-1 text-xs text-ink3">{firstLine(a.body)}</span>
              {a.attachmentName && (
                <span className="mt-1 inline-flex items-center gap-1 text-[11px] text-ink3">
                  <Paperclip className="size-3" aria-hidden />
                  {a.attachmentName}
                </span>
              )}
            </span>
          </MasterListItem>
        ))}
        detail={
          selected ? (
            <article className="flex flex-col gap-5 p-6">
              <header>
                <h3 className="text-xl font-bold text-ink">{selected.title}</h3>
                <p className="mt-1 text-sm text-ink3">
                  From {selected.sentBy} · {formatDateTime(selected.sentAt, TODAY_ISO)}
                </p>
              </header>
              <p className="text-sm leading-relaxed whitespace-pre-line text-ink2">{selected.body}</p>
              {selected.attachmentName && (
                <button
                  type="button"
                  onClick={() => setPreviewOpen(true)}
                  className="flex max-w-md cursor-pointer items-center gap-3 rounded-card border border-line p-3 text-left hover:bg-paper2"
                >
                  <span className="flex size-10 shrink-0 items-center justify-center rounded-control bg-com-tint text-com">
                    <FileText className="size-5" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-ink">{selected.attachmentName}</span>
                    <span className="block text-xs text-ink3">PDF · Open preview</span>
                  </span>
                  <Eye className="size-4 text-ink3" aria-hidden />
                </button>
              )}
              <p className="border-t border-line pt-4 text-sm text-ink3">
                Sent to: <span className="font-semibold text-ink2">{selected.audience}</span> · {formatDate(parseISODate(selected.sentAt.slice(0, 10)))} · by{' '}
                {selected.channels.map((c) => CHANNEL_LABEL[c]).join(', ')}
              </p>
            </article>
          ) : (
            <EmptyState
              compact
              module="com"
              title="Choose a circular to read it"
              description={unread ? `You have ${unread} unread ${unread === 1 ? 'circular' : 'circulars'}. Opening one marks it read.` : 'You are all caught up.'}
            />
          )
        }
      />
      {selected?.attachmentName && (
        <AttachmentPreview
          open={previewOpen}
          onOpenChange={setPreviewOpen}
          fileName={selected.attachmentName}
          title={selected.title}
          subtitle={`From ${selected.sentBy}`}
        />
      )}
    </>
  )
}
