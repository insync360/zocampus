import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Eye, FileText, Paperclip } from 'lucide-react'
import { LANGUAGE_NAME, useT } from '@/i18n'
import { cn } from '@/lib/utils'
import { formatDate, formatDateTime, formatDayMonth, parseISODate } from '@/lib/format'
import { circularHasFile, getCircularTranslation, getInboxFor, TODAY_ISO, type Announcement, type Student } from '@/mock'
import { useCommsActions } from '@/data/comms/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { openFetchedLink } from '@/data/openLink'
import { AttachmentPreview, EmptyState, MasterDetail, MasterListItem, toast } from '@/components/app'

type TranslateLang = 'hi' | 'kn' | 'te'
const TRANSLATE_LANGS: TranslateLang[] = ['hi', 'kn', 'te']
const firstLine = (body: string) => body.split(/(?<=[.!?।])\s+/)[0]
/** Circulars opened from a link this session (marked read once, not on every render). */
const readOnArrival = new Set<string>()
// Link-style button, like the other text links in the parent portal (the global focus-visible outline applies).
const LINK = 'cursor-pointer rounded-sm text-sm font-semibold text-role hover:underline'

/** Circulars for the selected child's parents, newest first. Opening one marks it read. ?id= opens one (the bell). */
export function CircularsTab({ child }: { child: Student }) {
  const t = useT('parentInbox')
  const { markAnnouncementRead, attachmentLink } = useCommsActions()
  const [params] = useSearchParams()
  const [selectedId, setSelectedId] = useState<string | null>(() => params.get('id'))
  const [previewOpen, setPreviewOpen] = useState(false)
  // Which template translation the open circular shows; null = the body as the school wrote it.
  const [translated, setTranslated] = useState<TranslateLang | null>(null)

  const items = getInboxFor(child.id)
  const unread = items.filter((a) => a.unread).length
  const selected = items.find((a) => a.id === selectedId)

  function markRead(a: Announcement) {
    // Prompt 22: an API session records the read on the server (the school's read figure, the bell); a failure only
    // means it stays unread (and may be tried again).
    markAnnouncementRead(a.id).catch((error: unknown) => {
      readOnArrival.delete(a.id)
      toast.error(actionErrorMessage(error))
    })
  }

  function open(a: Announcement) {
    setSelectedId(a.id)
    setTranslated(null)
    if (a.unread) markRead(a)
  }

  // Opened from the bell (?id=): it counts as opened once it is on screen.
  const linked = items.find((a) => a.id === selectedId && a.unread)
  useEffect(() => {
    if (!linked || readOnArrival.has(linked.id)) return
    readOnArrival.add(linked.id)
    markRead(linked)
  })

  const channelLabel = (ch: Announcement['channels'][number]) => (ch === 'push' ? t('circulars.channel.app') : ch === 'whatsapp' ? 'WhatsApp' : 'SMS')

  if (items.length === 0) {
    return <EmptyState module="com" title={t('circulars.empty.title')} description={t('circulars.empty.description')} />
  }

  // Circulars written from a message template can show the template's Hindi, Kannada or Telugu wording, filled for this
  // family. A language the template has no text in (Telugu from a server before Dec 2026) isn't offered.
  const lang = t.lang
  const available = selected?.templateId
    ? TRANSLATE_LANGS.filter((l) => getCircularTranslation(selected, l, child.id) !== undefined)
    : []
  const canTranslate = lang === 'en' ? available.length > 0 : available.includes(lang)
  const translation = selected && translated ? getCircularTranslation(selected, translated, child.id) : undefined

  return (
    <>
      <MasterDetail
        className="h-[min(640px,calc(100vh-240px))]"
        listTitle={unread ? t('circulars.countUnread', { count: items.length, unread }) : t('circulars.count', { count: items.length })}
        list={items.map((a) => (
          <MasterListItem key={a.id} selected={a.id === selectedId} onClick={() => open(a)} className="items-start">
            <span aria-hidden className={cn('mt-1.5 size-2 shrink-0 rounded-full', a.unread ? 'bg-role' : 'bg-transparent')} />
            <span className="min-w-0 flex-1">
              <span className="flex items-start justify-between gap-2">
                <span className={cn('min-w-0 text-sm', a.unread ? 'font-bold text-ink' : 'font-semibold text-ink2')}>
                  {a.unread && <span className="sr-only">{t('circulars.unreadSr')}</span>}
                  {a.title}
                </span>
                <span className="shrink-0 text-[11px] text-ink3">{formatDayMonth(parseISODate(a.sentAt.slice(0, 10)))}</span>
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
                <p className="mt-1 text-sm text-ink3">{t('circulars.from', { name: selected.sentBy, when: formatDateTime(selected.sentAt, TODAY_ISO) })}</p>
              </header>
              <div className="flex flex-col gap-2">
                <p lang={translation ? translated ?? undefined : undefined} className="text-sm leading-relaxed whitespace-pre-line text-ink2">
                  {translation ?? selected.body}
                </p>
                {translation && <p className="text-xs text-ink3">{t('circulars.translate.note')}</p>}
                {canTranslate &&
                  (lang !== 'en' ? (
                    <div>
                      <button type="button" className={LINK} onClick={() => setTranslated(translated ? null : lang)}>
                        {translated ? t('circulars.translate.original') : t('circulars.translate.to', { language: LANGUAGE_NAME[lang] })}
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink3">
                      <span>{t('circulars.translate.label')}</span>
                      {available.map((l) => (
                        <button
                          key={l}
                          type="button"
                          lang={l}
                          aria-pressed={translated === l}
                          className={cn(LINK, translated === l && 'underline')}
                          onClick={() => setTranslated(l)}
                        >
                          {LANGUAGE_NAME[l]}
                        </button>
                      ))}
                      {translated && (
                        <button type="button" className={LINK} onClick={() => setTranslated(null)}>
                          {t('circulars.translate.original')}
                        </button>
                      )}
                    </div>
                  ))}
              </div>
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
                    <span className="block truncate text-sm font-semibold text-ink" title={selected.attachmentName}>
                      {selected.attachmentName}
                    </span>
                    <span className="block text-xs text-ink3">{t('circulars.pdfPreview')}</span>
                  </span>
                  <Eye className="size-4 text-ink3" aria-hidden />
                </button>
              )}
              <p className="border-t border-line pt-4 text-sm text-ink3">
                {t.rich('circulars.sentTo', {
                  audience: <span className="font-semibold text-ink2">{selected.audience}</span>,
                  date: formatDate(parseISODate(selected.sentAt.slice(0, 10))),
                  channels: selected.channels.map(channelLabel).join(', '),
                })}
              </p>
            </article>
          ) : (
            <EmptyState
              compact
              module="com"
              title={t('circulars.choose.title')}
              description={unread ? t('circulars.choose.unread', { count: unread }) : t('circulars.choose.caughtUp')}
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
          subtitle={t('circulars.fromName', { name: selected.sentBy })}
          onDownload={
            circularHasFile(selected.id)
              ? () => openFetchedLink(() => attachmentLink(selected.id), (error) => toast.error(actionErrorMessage(error)))
              : undefined
          }
        />
      )}
    </>
  )
}
