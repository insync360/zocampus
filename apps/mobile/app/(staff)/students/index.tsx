// The staff Students tab: Students (class list, then a student's profile) and Messages (parent threads). A profile or
// a conversation opens in place of the list, inside this tab (Back returns): a separate route under (staff) would
// become a tab of its own. `tab=messages` opens Messages (a "new message" notification, through routeForLink).
import { useLocalSearchParams } from 'expo-router'
import { useCallback, useEffect, useState } from 'react'
import { View } from 'react-native'
import type { ApiStudent } from '@shared/people'
import { Loadable } from '../../../src/components/Loadable'
import { OutboxBanner } from '../../../src/components/OutboxBanner'
import { BackRow } from '../../../src/components/inbox/bits'
import { StaffThreadList, StaffThreadView } from '../../../src/components/staff/StaffMessages'
import { StudentProfile } from '../../../src/components/staff/StudentProfile'
import { useStudentsRoster } from '../../../src/components/staff/StudentsRoster'
import { UpdatedAt } from '../../../src/components/UpdatedAt'
import { useToday } from '../../../src/data/inbox'
import { threadKey, useThreads } from '../../../src/data/inboxThreads'
import { useStaffMe } from '../../../src/data/staff/me'
import {
  figureOf,
  teacherSections,
  teacherThreads,
  useTeacherRoster,
  waitingStudents,
} from '../../../src/data/staff/students'
import { useT } from '../../../src/i18n'
import { ListScreen, Tabs, Text } from '../../../src/ui'

type Tab = 'students' | 'messages'
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

export default function StaffStudents() {
  const t = useT('students')
  const params = useLocalSearchParams<{ tab?: string | string[] }>()
  const linkTab = one(params.tab) === 'messages' ? 'messages' : null
  const [tab, setTab] = useState<Tab>(linkTab ?? 'students')
  const [studentId, setStudentId] = useState<string | null>(null)
  const [threadOpen, setThreadOpen] = useState<string | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const today = useToday()
  const me = useStaffMe()
  const roster = useTeacherRoster()
  const threads = useThreads()

  // A link that arrives while the tab is open (another notification tapped) moves it.
  useEffect(() => {
    if (!linkTab) return
    setTab('messages')
    setStudentId(null)
  }, [linkTab])

  const staffId = me.data?.staffId ?? null
  const sections = teacherSections(roster.students, roster.sections, staffId)
  const sectionId = picked && sections.some((s) => s.id === picked) ? picked : (sections[0]?.id ?? null)
  const waiting = waitingStudents(threads.data?.threads)
  const waitingCount = teacherThreads(threads.data).filter((th) => th.waiting).length
  const student = studentId ? roster.students.find((s) => s.id === studentId) : undefined
  const thread = threadOpen ? teacherThreads(threads.data).find((th) => threadKey(th) === threadOpen) : undefined

  const openStudent = useCallback((s: { id: string }) => setStudentId(s.id), [])
  // The class list is a virtualised list (useStudentsRoster's rows). One ListScreen for both tabs and the open profile
  // or conversation, so pressing a tab never remounts the title and tab strip: the rest sits above an empty list.
  const listing = tab === 'students' && roster.status === 'success' && !student
  const classList = useStudentsRoster({
    active: listing,
    students: roster.students,
    sections,
    figures: roster.figures,
    leave: roster.leave,
    waiting,
    staffId,
    sectionId,
    onSection: setPicked,
    onOpen: openStudent,
  })

  return (
    <ListScreen
      data={listing ? classList.data : NO_STUDENTS}
      keyExtractor={classList.keyExtractor}
      renderItem={classList.renderItem}
      ListEmptyComponent={listing ? classList.ListEmptyComponent : undefined}
      bottom={listing ? <UpdatedAt at={roster.updatedAt} /> : null}
      top={
        <View style={{ gap: 16 }}>
          <Text variant="title" accessibilityRole="header">
            {t('title')}
          </Text>
          <OutboxBanner />
          <Tabs
            tabs={[
              { key: 'students', label: t('native.staff.students.tabStudents') },
              { key: 'messages', label: t('native.staff.students.tabMessages'), count: waitingCount || undefined },
            ]}
            active={tab}
            onChange={(next) => {
              setTab(next)
              setStudentId(null)
              setThreadOpen(null)
            }}
          />
          {listing ? (
            classList.head
          ) : tab === 'students' ? (
            <Loadable status={roster.status} error={roster.error} retry={roster.refetch}>
              {student ? (
                <View style={{ gap: 12 }}>
                  <BackRow onBack={() => setStudentId(null)} />
                  <StudentProfile student={student} today={today} figure={figureOf(roster.figures, student.id)} />
                </View>
              ) : null}
            </Loadable>
          ) : (
            <Loadable status={threads.status} error={threads.error} retry={() => void threads.refetch()}>
              {thread ? (
                <StaffThreadView
                  thread={thread}
                  canMessageNow={threads.data?.canMessageNow ?? false}
                  today={today}
                  onBack={() => setThreadOpen(null)}
                />
              ) : (
                <StaffThreadList threads={threads.data?.threads ?? []} onOpen={setThreadOpen} />
              )}
            </Loadable>
          )}
        </View>
      }
    />
  )
}

const NO_STUDENTS: ApiStudent[] = []
