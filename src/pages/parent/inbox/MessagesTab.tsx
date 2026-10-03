import { useEffect, useState } from 'react'
import { Clock } from 'lucide-react'
import { useT } from '@/i18n'
import { formatDateTime, formatTime } from '@/lib/format'
import {
  canMessageNow,
  getGuardian,
  getStaff,
  getStudent,
  getThreadsForGuardian,
  MESSAGING_HOURS,
  sectionLabel,
  TODAY_ISO,
  type Student,
} from '@/mock'
import { useThreadActions } from '@/data/threads/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { Avatar, EmptyState, MasterDetail, MasterListItem, toast } from '@/components/app'
import { ChatThread, Composer, type ChatItem } from './Chat'

interface MessagesTabProps {
  child: Student
  guardianId: string
  /** From ?to= (e.g. the "Message" link on Parent Home): open the thread with this teacher. */
  initialStaffId?: string | null
}

/** One thread per child with the class teacher. */
export function MessagesTab({ child, guardianId, initialStaffId }: MessagesTabProps) {
  const t = useT('parentInbox')
  // Prompt 23: the API in a real session (the server checks messaging hours and who may be messaged), else the store.
  const { sendMessage, markThreadRead } = useThreadActions()
  const threads = getThreadsForGuardian(guardianId)
  const preferred =
    threads.find((th) => th.studentId === child.id && (!initialStaffId || th.staffId === initialStaffId)) ??
    threads.find((th) => th.studentId === child.id) ??
    threads[0]
  const [selectedId, setSelectedId] = useState(preferred?.id)
  const thread = threads.find((th) => th.id === selectedId) ?? preferred
  // Opening a thread reads it (its unread count on the parent's side goes to 0).
  const openId = thread?.id
  useEffect(() => {
    if (openId) markThreadRead(openId).catch(() => undefined)
  }, [openId, markThreadRead])

  if (!thread) {
    return <EmptyState module="com" title={t('messages.empty.title')} description={t('messages.empty.description')} />
  }

  const guardianName = getGuardian(guardianId)?.name ?? t('messages.you')
  const open = canMessageNow()
  const hoursStart = formatTime(MESSAGING_HOURS.start).replace(':00', '')
  const hoursEnd = formatTime(MESSAGING_HOURS.end).replace(':00', '')

  const items = (th: typeof thread): ChatItem[] =>
    th.messages.map((m) => ({
      id: m.id,
      mine: m.from === 'parent',
      author: m.authorName ?? (m.from === 'parent' ? (getGuardian(m.authorId)?.name ?? guardianName) : (getStaff(m.authorId)?.name ?? t('messages.teacher'))),
      text: m.text,
      at: m.at,
    }))

  const teacherName = getStaff(thread.staffId)?.name ?? thread.staffName
  const student = getStudent(thread.studentId)
  const childFirst = student?.firstName ?? thread.studentFirstName ?? ''
  const childClass = student ? sectionLabel(student.sectionId) : (thread.classLabel ?? '')

  return (
    <MasterDetail
      className="h-[min(640px,calc(100vh-240px))]"
      listTitle={t('messages.listTitle')}
      list={threads.map((th) => {
        const staffName = getStaff(th.staffId)?.name ?? th.staffName
        const kid = getStudent(th.studentId)
        const last = th.messages[th.messages.length - 1]
        return (
          <MasterListItem key={th.id} selected={th.id === thread.id} onClick={() => setSelectedId(th.id)} className="items-start">
            <Avatar name={staffName ?? t('messages.teacher')} />
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate text-sm font-semibold text-ink" title={staffName}>
                  {staffName}
                </span>
                {last && <span className="shrink-0 text-[11px] text-ink3">{formatDateTime(last.at, TODAY_ISO).split(', ')[0]}</span>}
              </span>
              <span className="block text-xs text-ink3">
                {t('messages.threadMeta', { child: kid?.firstName ?? th.studentFirstName ?? '', class: kid ? sectionLabel(kid.sectionId) : (th.classLabel ?? '') })}
              </span>
              {last && <span className="mt-0.5 line-clamp-1 text-xs text-ink2">{last.from === 'parent' ? t('messages.lastYou', { text: last.text }) : last.text}</span>}
            </span>
          </MasterListItem>
        )
      })}
      detail={
        <div className="flex h-full min-h-0 flex-col">
          <header className="flex items-center gap-3 border-b border-line px-5 py-3">
            <Avatar name={teacherName ?? t('messages.teacher')} />
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-ink" title={teacherName}>
                {teacherName}
              </p>
              <p className="text-xs text-ink3">{t('messages.headerMeta', { class: childClass, child: childFirst })}</p>
            </div>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <p className="mb-3 flex items-center justify-center gap-1.5 rounded-control bg-paper2 px-3 py-2 text-center text-xs text-ink2">
              <Clock className="size-3.5 shrink-0" aria-hidden />
              {t('messages.hours', { start: hoursStart, end: hoursEnd })}
            </p>
            <ChatThread items={items(thread)} />
          </div>
          <div className="border-t border-line px-5 py-3">
            <Composer
              placeholder={teacherName ? t('messages.placeholder', { name: teacherName }) : t('messages.placeholderFallback')}
              disabled={!open}
              disabledReason={t('messages.closed', { time: formatTime(MESSAGING_HOURS.start) })}
              onSend={async (text) => {
                try {
                  const sent = await sendMessage(thread.id, text, guardianId)
                  if (!sent) return false
                  // An empty thread gets its id once written: keep it selected.
                  setSelectedId(getThreadsForGuardian(guardianId).find((th) => th.studentId === thread.studentId && th.staffId === thread.staffId)?.id ?? thread.id)
                  toast.success(t('messages.sent'), { description: t('messages.sentTo', { name: teacherName ?? '' }) })
                  return true
                } catch (error) {
                  toast.error(t('messages.notSent'), { description: actionErrorMessage(error) })
                  return false
                }
              }}
            />
          </div>
        </div>
      }
    />
  )
}
