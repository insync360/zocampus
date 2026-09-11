import { useState } from 'react'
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
import { useDataStore } from '@/store'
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
  const sendMessage = useDataStore((s) => s.sendMessage)
  const threads = getThreadsForGuardian(guardianId)
  const preferred =
    threads.find((th) => th.studentId === child.id && (!initialStaffId || th.staffId === initialStaffId)) ??
    threads.find((th) => th.studentId === child.id) ??
    threads[0]
  const [selectedId, setSelectedId] = useState(preferred?.id)
  const thread = threads.find((th) => th.id === selectedId) ?? preferred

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
      author: m.from === 'parent' ? (getGuardian(m.authorId)?.name ?? guardianName) : (getStaff(m.authorId)?.name ?? t('messages.teacher')),
      text: m.text,
      at: m.at,
    }))

  const teacher = getStaff(thread.staffId)
  const student = getStudent(thread.studentId)

  return (
    <MasterDetail
      className="h-[min(640px,calc(100vh-240px))]"
      listTitle={t('messages.listTitle')}
      list={threads.map((th) => {
        const staff = getStaff(th.staffId)
        const kid = getStudent(th.studentId)
        const last = th.messages[th.messages.length - 1]
        return (
          <MasterListItem key={th.id} selected={th.id === thread.id} onClick={() => setSelectedId(th.id)} className="items-start">
            <Avatar name={staff?.name ?? t('messages.teacher')} />
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate text-sm font-semibold text-ink" title={staff?.name}>
                  {staff?.name}
                </span>
                {last && <span className="shrink-0 text-[11px] text-ink3">{formatDateTime(last.at, TODAY_ISO).split(', ')[0]}</span>}
              </span>
              <span className="block text-xs text-ink3">{t('messages.threadMeta', { child: kid?.firstName ?? '', class: kid ? sectionLabel(kid.sectionId) : '' })}</span>
              {last && <span className="mt-0.5 line-clamp-1 text-xs text-ink2">{last.from === 'parent' ? t('messages.lastYou', { text: last.text }) : last.text}</span>}
            </span>
          </MasterListItem>
        )
      })}
      detail={
        <div className="flex h-full min-h-0 flex-col">
          <header className="flex items-center gap-3 border-b border-line px-5 py-3">
            <Avatar name={teacher?.name ?? t('messages.teacher')} />
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-ink" title={teacher?.name}>
                {teacher?.name}
              </p>
              <p className="text-xs text-ink3">
                {t('messages.headerMeta', { class: student ? sectionLabel(student.sectionId) : '', child: student?.firstName ?? '' })}
              </p>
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
              placeholder={teacher ? t('messages.placeholder', { name: teacher.name }) : t('messages.placeholderFallback')}
              disabled={!open}
              disabledReason={t('messages.closed', { time: formatTime(MESSAGING_HOURS.start) })}
              onSend={(text) => {
                if (sendMessage(thread.id, text, guardianId)) toast.success(t('messages.sent'), { description: t('messages.sentTo', { name: teacher?.name ?? '' }) })
              }}
            />
          </div>
        </div>
      }
    />
  )
}
