import { useEffect, useState } from 'react'
import { Clock } from 'lucide-react'
import { useT } from '@/i18n'
import { formatTime } from '@/lib/format'
import { canMessageNow, getGuardian, getStaffThreads, getStudent, getWaitingMessages, MESSAGING_HOURS, sectionLabel } from '@/mock'
import { useLiveData } from '@/store'
import { useThreadActions } from '@/data/threads/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { Avatar, EmptyState, SidePanel, toast } from '@/components/app'
import { ChatThread, Composer, type ChatItem } from '@/pages/parent/inbox/Chat'

/**
 * Teacher Today's "parent messages waiting" (Prompt 23): the threads a parent wrote last in, each with the conversation
 * and a reply box. A thread answered here stays in the panel until it closes, so the teacher sees her reply went.
 */
export function WaitingMessagesPanel({ staffId, open, onOpenChange }: { staffId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT('teacher')
  useLiveData()
  const { replyToThread, markThreadRead } = useThreadActions()
  const [ids, setIds] = useState<string[]>([])

  // The threads waiting when the panel opened; opening them reads them.
  useEffect(() => {
    if (!open) return
    const waiting = getWaitingMessages(staffId)
    setIds(waiting.map((th) => th.id))
    for (const th of waiting) markThreadRead(th.id).catch(() => undefined)
  }, [open, staffId, markThreadRead])

  const threads = getStaffThreads(staffId).filter((th) => ids.includes(th.id))
  const closed = !canMessageNow()

  return (
    <SidePanel open={open} onOpenChange={onOpenChange} size="wide" title={t('today.messages.title')} description={t('today.messages.description')}>
      {threads.length === 0 ? (
        <EmptyState compact module="com" title={t('today.messages.emptyTitle')} description={t('today.messages.empty')} />
      ) : (
        <div className="flex flex-col gap-6">
          {closed && (
            <p className="flex items-center gap-1.5 rounded-control bg-paper2 px-3 py-2 text-xs text-ink2">
              <Clock className="size-3.5 shrink-0" aria-hidden />
              {t('today.messages.closed', { time: formatTime(MESSAGING_HOURS.start) })}
            </p>
          )}
          {threads.map((th) => {
            const student = getStudent(th.studentId)
            const child = student?.firstName ?? th.studentFirstName ?? ''
            const cls = student ? sectionLabel(student.sectionId) : (th.classLabel ?? '')
            const parentName =
              [...th.messages].reverse().find((m) => m.from === 'parent')?.authorName ?? getGuardian(th.guardianId)?.name ?? t('today.messages.parent')
            const items: ChatItem[] = th.messages.map((m) => ({
              id: m.id,
              mine: m.from === 'staff',
              author: m.authorName ?? (m.from === 'parent' ? (getGuardian(m.authorId)?.name ?? parentName) : ''),
              text: m.text,
              at: m.at,
            }))
            return (
              <section key={th.id} aria-label={parentName} className="rounded-card border border-line">
                <header className="flex items-center gap-3 border-b border-line px-4 py-3">
                  <Avatar name={parentName} size="sm" />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold text-ink" title={parentName}>
                      {parentName}
                    </p>
                    <p className="text-xs text-ink3">{t('today.messages.about', { child, class: cls })}</p>
                  </div>
                </header>
                <div className="max-h-72 overflow-y-auto px-4 py-3">
                  <ChatThread items={items} />
                </div>
                <div className="border-t border-line px-4 py-3">
                  <Composer
                    placeholder={t('today.messages.placeholder', { name: parentName })}
                    sendLabel={t('today.messages.reply')}
                    disabled={closed}
                    disabledReason={t('today.messages.closed', { time: formatTime(MESSAGING_HOURS.start) })}
                    onSend={async (text) => {
                      try {
                        if (!(await replyToThread(th.id, text, staffId))) return false
                        toast.success(t('today.messages.sent'), { description: t('today.messages.sentTo', { name: parentName }) })
                        return true
                      } catch (error) {
                        toast.error(t('today.messages.failed'), { description: actionErrorMessage(error) })
                        return false
                      }
                    }}
                  />
                </div>
              </section>
            )
          })}
        </div>
      )}
    </SidePanel>
  )
}
