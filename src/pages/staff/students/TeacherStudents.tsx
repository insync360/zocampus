import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { CalendarClock, MessageSquare, Search } from 'lucide-react'
import {
  fullName,
  getPendingStudentLeaves,
  getScopedSectionIds,
  getSection,
  getStudent,
  getStudentsBySection,
  getTeacherClassSubjects,
  getWaitingMessages,
  sectionLabel,
  type Student,
} from '@/mock'
import { useLiveData, useSession } from '@/store'
import { LoadGate } from '@/data/LoadGate'
import { useTeacherStudentsLoader } from '@/data/people/loaders'
import { useStudentFiguresStatus } from '@/data/dashboards/loaders'
import { attendanceKnown, attendanceText } from '@/lib/figures'
import { combineLoaders } from '@/data/loader'
import { useTeacherAttendanceLoader } from '@/data/attendance/office-loaders'
import { useThreadsLoader } from '@/data/threads/loaders'
import { useT } from '@/i18n'
import { Avatar, EmptyState, MasterDetail, MasterListItem, PageHeader, StatusPill } from '@/components/app'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import PlaceholderPage from '@/pages/PlaceholderPage'
import { attendanceVariant } from './helpers'
import { StudentProfile } from './StudentProfile'

/** /staff/students (?section=) and /staff/students/:id (?tab=overview|remarks|requests): the teacher's students. */
export default function TeacherStudents() {
  const role = useSession((s) => s.currentRole)
  return role === 'teacher' ? <LoadedStudentsPage /> : <PlaceholderPage />
}

function LoadedStudentsPage() {
  const { id } = useParams()
  // Prompt 14: her class's leave requests and this month's days, from the API.
  // Prompt 23: the message icons come from the teacher's threads on the API.
  const loader = combineLoaders(useTeacherStudentsLoader(id), useTeacherAttendanceLoader(), useThreadsLoader())
  // Prompt 27: her students' attendance this year from the API (her own sections only, by the server's scope).
  useStudentFiguresStatus()
  return (
    <LoadGate loader={loader}>
      <StudentsPage />
    </LoadGate>
  )
}

function StudentsPage() {
  useLiveData()
  const t = useT('students')
  const c = useT('common')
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
  // An API session lists the sections the API gives her (her scope); the mock, the classes she teaches.
  const sectionIds = getScopedSectionIds() ?? [...new Set(getTeacherClassSubjects(teacherId).map((c) => c.sectionId))]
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
        <PageHeader module="stu" title={t('title')} />
        <EmptyState
          module="stu"
          title={t('empty.noClasses.title')}
          description={t('empty.noClasses.desc')}
          action={{ label: t('backToToday'), onClick: () => navigate('/staff') }}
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
  const subtitle = t('subtitle', { section: sectionLabel(sectionId), count: roster.length })

  return (
    <>
      <PageHeader module="stu" title={t('title')} subtitle={sectionId === ownClass ? `${subtitle} · ${t('yourClass')}` : subtitle} />

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          value={sectionId}
          onValueChange={(v) => {
            setQuery('')
            navigate(`/staff/students?section=${v}`)
          }}
        >
          <SelectTrigger aria-label={c('class')} className="w-32 bg-paper font-semibold text-ink">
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
          <Input aria-label={t('search.aria')} placeholder={t('search.placeholder')} value={query} onChange={(e) => setQuery(e.target.value)} className="bg-paper pl-9" />
        </div>
        <ul className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink2" aria-label={t('legend')}>
          <li className="flex items-center gap-1.5">
            <MessageSquare className="size-3.5 shrink-0 text-com" aria-hidden />
            {t('legend.message')}
          </li>
          <li className="flex items-center gap-1.5">
            <CalendarClock className="size-3.5 shrink-0 text-att" aria-hidden />
            {t('legend.leave')}
          </li>
        </ul>
      </div>

      <MasterDetail
        className="h-[min(760px,calc(100vh-230px))]"
        listTitle={
          list.length === roster.length ? t('list.title', { count: roster.length }) : t('list.titleFiltered', { shown: list.length, count: roster.length })
        }
        list={
          list.length ? (
            <div ref={listRef}>
              {list.map((s) => {
                const pending = getPendingStudentLeaves(s.id).length > 0
                return (
                  <MasterListItem key={s.id} selected={selected?.id === s.id} onClick={() => open(s)}>
                    <Avatar name={fullName(s)} src={s.photoUrl} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-ink" title={fullName(s)}>
                        {fullName(s)}
                      </span>
                      <span className="block text-xs text-ink3">{c('rollNo', { roll: s.rollNo })}</span>
                    </span>
                    {waiting.has(s.id) && (
                      <span title={t('legend.message')} className="inline-flex">
                        <MessageSquare className="size-4 text-com" aria-hidden />
                        <span className="sr-only">{t('legend.message')}</span>
                      </span>
                    )}
                    {pending && (
                      <span title={t('legend.leave')} className="inline-flex">
                        <CalendarClock className="size-4 text-att" aria-hidden />
                        <span className="sr-only">{t('legend.leave')}</span>
                      </span>
                    )}
                    <StatusPill size="sm" variant={attendanceKnown(s) ? attendanceVariant(s.attendancePct) : 'neutral'}>
                      {attendanceText(s)}
                    </StatusPill>
                  </MasterListItem>
                )
              })}
            </div>
          ) : (
            <EmptyState
              compact
              title={q ? t('empty.noMatch.title', { query: query.trim() }) : t('empty.noMatchAny')}
              description={t('empty.noMatch.desc')}
              action={{ label: c('clearSearch'), onClick: () => setQuery('') }}
            />
          )
        }
        detail={
          selected ? (
            <StudentProfile key={selected.id} student={selected} teacherId={teacherId} role={role} />
          ) : (
            <EmptyState
              compact
              module="stu"
              title={id ? t('empty.notYours.title') : t('empty.pick.title')}
              description={id ? t('empty.notYours.desc') : t('empty.pick.desc')}
              action={id ? { label: t('empty.showMyClass'), onClick: () => navigate('/staff/students') } : undefined}
            />
          )
        }
      />
    </>
  )
}
