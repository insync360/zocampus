import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { CalendarClock, MessageSquare, Search } from 'lucide-react'
import {
  fullName,
  getPendingStudentLeaves,
  getSection,
  getStudent,
  getStudentsBySection,
  getTeacherClassSubjects,
  getWaitingMessages,
  sectionLabel,
  type Student,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import { Avatar, EmptyState, MasterDetail, MasterListItem, PageHeader, StatusPill } from '@/components/app'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import PlaceholderPage from '@/pages/PlaceholderPage'
import { attendanceVariant } from './helpers'
import { StudentProfile } from './StudentProfile'

/** /staff/students (?section=) and /staff/students/:id (?tab=overview|remarks|requests): the teacher's students. */
export default function TeacherStudents() {
  const role = useSession((s) => s.currentRole)
  return role === 'teacher' ? <StudentsPage /> : <PlaceholderPage />
}

function StudentsPage() {
  useLiveData()
  const navigate = useNavigate()
  const { id } = useParams()
  const [params] = useSearchParams()
  const user = useSession((s) => s.currentUser)
  const role = useSession((s) => s.currentRole)
  const teacherId = user?.id ?? ''
  const [query, setQuery] = useState('')
  const listRef = useRef<HTMLDivElement>(null)

  // A deep link (/staff/students/:id) keeps the selected row in view in the list.
  useEffect(() => {
    listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [id])

  // The teacher's sections, highest class first. Their own class opens by default.
  const sectionIds = [...new Set(getTeacherClassSubjects(teacherId).map((c) => c.sectionId))]
  const ownClass = sectionIds.find((sid) => getSection(sid)?.classTeacherId === teacherId)
  const requested = id ? getStudent(id) : undefined
  const sectionParam = params.get('section')
  const sectionId =
    (requested && sectionIds.includes(requested.sectionId) ? requested.sectionId : undefined) ??
    (sectionParam && sectionIds.includes(sectionParam) ? sectionParam : undefined) ??
    ownClass ??
    sectionIds[0]

  if (!sectionId) {
    return (
      <>
        <PageHeader module="stu" title="Students" />
        <EmptyState
          module="stu"
          title="No classes assigned yet"
          description="Your students appear here once the office adds you to the timetable."
          action={{ label: 'Back to Today', onClick: () => navigate('/staff') }}
        />
      </>
    )
  }

  const roster = getStudentsBySection(sectionId)
  const q = query.trim().toLowerCase()
  const list = roster.filter((s) => !q || fullName(s).toLowerCase().includes(q) || String(s.rollNo).startsWith(q))
  const waiting = new Set(getWaitingMessages(teacherId).map((t) => t.studentId))
  const selected = id ? (requested && requested.sectionId === sectionId ? requested : undefined) : list[0]
  const tab = params.get('tab')
  const open = (s: Student) => navigate(`/staff/students/${s.id}${tab ? `?tab=${tab}` : ''}`)

  return (
    <>
      <PageHeader
        module="stu"
        title="Students"
        subtitle={`${sectionLabel(sectionId)} · ${roster.length} students${sectionId === ownClass ? ' · your class' : ''}`}
      />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          value={sectionId}
          onValueChange={(v) => {
            setQuery('')
            navigate(`/staff/students?section=${v}`)
          }}
        >
          <SelectTrigger aria-label="Class" className="w-32 bg-paper font-semibold text-ink">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            {sectionIds.map((sid) => (
              <SelectItem key={sid} value={sid}>
                {sectionLabel(sid)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="relative w-72 max-w-full">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink3" aria-hidden />
          <Input aria-label="Search by name or roll" placeholder="Search name or roll" value={query} onChange={(e) => setQuery(e.target.value)} className="bg-paper pl-9" />
        </div>
        <ul className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink2" aria-label="Legend">
          <li className="flex items-center gap-1.5">
            <MessageSquare className="size-3.5 text-com" aria-hidden />
            Parent message waiting
          </li>
          <li className="flex items-center gap-1.5">
            <CalendarClock className="size-3.5 text-att" aria-hidden />
            Leave request to review
          </li>
        </ul>
      </div>

      <MasterDetail
        className="h-[min(760px,calc(100vh-230px))]"
        listTitle={`${list.length === roster.length ? roster.length : `${list.length} of ${roster.length}`} students · by roll`}
        list={
          list.length ? (
            <div ref={listRef}>
              {list.map((s) => {
                const pending = getPendingStudentLeaves(s.id).length > 0
                return (
                  <MasterListItem key={s.id} selected={selected?.id === s.id} onClick={() => open(s)}>
                    <Avatar name={fullName(s)} src={s.photoUrl} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-ink">{fullName(s)}</span>
                      <span className="block text-xs text-ink3">Roll {s.rollNo}</span>
                    </span>
                    {waiting.has(s.id) && (
                      <span title="Parent message waiting" className="inline-flex">
                        <MessageSquare className="size-4 text-com" aria-hidden />
                        <span className="sr-only">Parent message waiting</span>
                      </span>
                    )}
                    {pending && (
                      <span title="Leave request to review" className="inline-flex">
                        <CalendarClock className="size-4 text-att" aria-hidden />
                        <span className="sr-only">Leave request to review</span>
                      </span>
                    )}
                    <StatusPill size="sm" variant={attendanceVariant(s.attendancePct)}>
                      {s.attendancePct}%
                    </StatusPill>
                  </MasterListItem>
                )
              })}
            </div>
          ) : (
            <EmptyState compact title={q ? `No students match "${query.trim()}"` : 'No student matches'} description="Search by first name, last name or roll number." action={{ label: 'Clear search', onClick: () => setQuery('') }} />
          )
        }
        detail={
          selected ? (
            <StudentProfile key={selected.id} student={selected} teacherId={teacherId} role={role} />
          ) : (
            <EmptyState
              compact
              module="stu"
              title={id ? "This student isn't in your classes" : 'Pick a student'}
              description={id ? 'You can open the students of the classes you teach.' : 'Choose a student on the left to see their profile.'}
              action={id ? { label: 'Show my class', onClick: () => navigate('/staff/students') } : undefined}
            />
          )
        }
      />
    </>
  )
}
