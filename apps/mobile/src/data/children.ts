// A parent's children and the child the screens are showing.
//
// - The list is GET /v1/me `children` (who is theirs), joined with GET /v1/students (scoped to their own children on
//   the server) for each child's section, which timetable and homework need.
// - The selection is kept in prefs. A saved id that isn't one of the parent's children (another parent signed in on
//   this phone, a child who left) falls back to the first child; nothing outside the list is ever saved. Until the
//   saved prefs are loaded there is no selection at all (status 'loading'), so the first child is never picked, or
//   fetched for, ahead of the saved one.
// - Every child-scoped query key starts with childKey(childId), so cached data for one child never shows under
//   another.
import { useQuery } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import type { MeResponse } from '@shared/auth'
import type { ApiStudent } from '@shared/people'
import { usePrefs, usePrefsHydrated, type PrefsStore } from '../store/prefs'
import { peopleApi } from './client'
import { useMe } from './me'

export interface Child {
  id: string
  name: string
  admissionNo: string
  sectionId: string | null
  /** "10-A" */
  sectionLabel: string | null
}

export type ChildrenStatus = 'loading' | 'ready' | 'error'

export const STUDENTS_CHILDREN_KEY = ['students', 'children'] as const

/** The query-key prefix every child-scoped query starts with: ['child', childId, ...rest]. */
export function childKey(childId: string, ...rest: string[]): readonly string[] {
  return ['child', childId, ...rest]
}

/** /v1/me's children (in its order), each with the section of its enrolment from /v1/students when known. */
export function joinChildren(children: MeResponse['children'], students: readonly ApiStudent[]): Child[] {
  const byId = new Map(students.map((s) => [s.id, s]))
  return children.map((c) => {
    const enrolment = byId.get(c.id)?.enrolment ?? null
    return {
      id: c.id,
      name: c.name,
      admissionNo: c.admissionNo,
      sectionId: enrolment?.sectionId ?? null,
      sectionLabel: enrolment?.section.label ?? null,
    }
  })
}

/** The saved child when it is one of `children`, else the first child, else null. */
export function pickChild(children: readonly Child[], savedId: string | null): Child | null {
  return children.find((c) => c.id === savedId) ?? children[0] ?? null
}

export function useChildren(prefs: PrefsStore = usePrefs): {
  children: Child[]
  status: ChildrenStatus
  retry(): void
} {
  const hydrated = usePrefsHydrated(prefs)
  const me = useMe()
  const mine = me.data?.children
  const students = useQuery({
    queryKey: STUDENTS_CHILDREN_KEY,
    queryFn: () => peopleApi.allStudents(),
    enabled: !!mine && mine.length > 0,
  })
  const children = useMemo(() => (mine ? joinChildren(mine, students.data ?? []) : []), [mine, students.data])

  let status: ChildrenStatus
  if (!hydrated) status = 'loading'
  else if (!me.data) status = me.isError ? 'error' : 'loading'
  else if (mine && mine.length === 0) status = 'ready'
  else if (students.data) status = 'ready'
  else status = students.isError ? 'error' : 'loading'

  const refetchMe = me.refetch
  const refetchStudents = students.refetch
  const retry = useCallback(() => {
    void refetchMe()
    if (mine && mine.length > 0) void refetchStudents()
  }, [refetchMe, refetchStudents, mine])

  return { children, status, retry }
}

export function useSelectedChild(prefs: PrefsStore = usePrefs): { child: Child | null; select(id: string): void } {
  const { children, status } = useChildren(prefs)
  const savedId = prefs((s) => s.selectedChildId)
  const setSelected = prefs((s) => s.setSelectedChildId)
  const child = useMemo(() => (status === 'loading' ? null : pickChild(children, savedId)), [status, children, savedId])
  const select = useCallback(
    (id: string) => {
      if (children.some((c) => c.id === id)) setSelected(id)
    },
    [children, setSelected],
  )
  return { child, select }
}
