import { useState } from 'react'
import { Clock } from 'lucide-react'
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
  const sendMessage = useDataStore((s) => s.sendMessage)
  const threads = getThreadsForGuardian(guardianId)
  const preferred =
    threads.find((t) => t.studentId === child.id && (!initialStaffId || t.staffId === initialStaffId)) ??
    threads.find((t) => t.studentId === child.id) ??
    threads[0]
  const [selectedId, setSelectedId] = useState(preferred?.id)
  const thread = threads.find((t) => t.id === selectedId) ?? preferred

  if (!thread) {
    return <EmptyState module="com" title="No conversations yet" description="Your child's class teacher will appear here once the school sets up messaging." />
  }

  const guardianName = getGuardian(guardianId)?.name ?? 'You'
  const open = canMessageNow()
  const hours = `${formatTime(MESSAGING_HOURS.start).replace(':00', '')} and ${formatTime(MESSAGING_HOURS.end).replace(':00', '')}`

  const items = (t: typeof thread): ChatItem[] =>
    t.messages.map((m) => ({
      id: m.id,
      mine: m.from === 'parent',
      author: m.from === 'parent' ? (getGuardian(m.authorId)?.name ?? guardianName) : (getStaff(m.authorId)?.name ?? 'Teacher'),
      text: m.text,
      at: m.at,
    }))

  const teacher = getStaff(thread.staffId)
  const student = getStudent(thread.studentId)

  return (
    <MasterDetail
      className="h-[min(640px,calc(100vh-240px))]"
      listTitle="Class teachers"
      list={threads.map((t) => {
        const staff = getStaff(t.staffId)
        const kid = getStudent(t.studentId)
        const last = t.messages[t.messages.length - 1]
        return (
          <MasterListItem key={t.id} selected={t.id === thread.id} onClick={() => setSelectedId(t.id)} className="items-start">
            <Avatar name={staff?.name ?? 'Teacher'} />
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate text-sm font-semibold text-ink">{staff?.name}</span>
                {last && <span className="shrink-0 text-[11px] text-ink3">{formatDateTime(last.at, TODAY_ISO).split(', ')[0]}</span>}
              </span>
              <span className="block text-xs text-ink3">
                Class teacher · {kid?.firstName} ({kid ? sectionLabel(kid.sectionId) : ''})
              </span>
              {last && <span className="mt-0.5 line-clamp-1 text-xs text-ink2">{last.from === 'parent' ? `You: ${last.text}` : last.text}</span>}
            </span>
          </MasterListItem>
        )
      })}
      detail={
        <div className="flex h-full min-h-0 flex-col">
          <header className="flex items-center gap-3 border-b border-line px-5 py-3">
            <Avatar name={teacher?.name ?? 'Teacher'} />
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-ink">{teacher?.name}</p>
              <p className="text-xs text-ink3">
                Class teacher, {student ? sectionLabel(student.sectionId) : ''} · about {student?.firstName}
              </p>
            </div>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            <p className="mb-3 flex items-center justify-center gap-1.5 rounded-control bg-paper2 px-3 py-2 text-center text-xs text-ink2">
              <Clock className="size-3.5 shrink-0" aria-hidden />
              You can message between {hours} on school days.
            </p>
            <ChatThread items={items(thread)} />
          </div>
          <div className="border-t border-line px-5 py-3">
            <Composer
              placeholder={`Message ${teacher?.name ?? 'the teacher'}`}
              disabled={!open}
              disabledReason={`Messaging opens at ${formatTime(MESSAGING_HOURS.start)} on the next school day.`}
              onSend={(text) => {
                if (sendMessage(thread.id, text, guardianId)) toast.success('Message sent', { description: `To ${teacher?.name}` })
              }}
            />
          </div>
        </div>
      }
    />
  )
}
