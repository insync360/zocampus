// The teacher's class list: a class picker, a search box, and each student with their attendance pill and icons for a
// parent message waiting and a leave request to review. A class can pass 50 students, so the rows are a virtualised
// list. The Students screen owns that list (one ListScreen for both of its tabs, so a tab press never remounts its
// title and tab strip): this hook gives it what goes above the rows, and the rows.
import { CalendarClock, MessageSquare } from 'lucide-react-native'
import { memo, useCallback, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import { Pressable, ScrollView, StyleSheet, View, type ListRenderItem } from 'react-native'
import type { ApiLeaveRequest } from '@shared/attendance-office'
import type { ApiStudentFigure } from '@shared/dashboards'
import type { ApiSection, ApiStudent } from '@shared/people'
import { attendanceTone, figureOf, fullName, studentsOf } from '../../data/staff/students'
import { useT } from '../../i18n'
import { colors, sizes } from '../../theme'
import { EmptyState, Text, TextField, useRoleAccent } from '../../ui'
import { Pill } from '../inbox/bits'

export interface RosterProps {
  /** The class list is on screen. When it isn't, the search box empties, as it did when the list closed. */
  active: boolean
  students: ApiStudent[]
  sections: ApiSection[]
  figures: { students: ApiStudentFigure[] } | undefined
  leave: ApiLeaveRequest[]
  waiting: Set<string>
  staffId: string | null
  sectionId: string | null
  onSection: (id: string) => void
  onOpen: (student: ApiStudent) => void
}

export interface Roster {
  /** Above the rows: the class picker, the class line and the search box (or "no classes"). */
  head: ReactNode
  data: ApiStudent[]
  keyExtractor: (s: ApiStudent) => string
  renderItem: ListRenderItem<ApiStudent>
  ListEmptyComponent: ReactElement | undefined
}

const idOf = (s: ApiStudent) => s.id
const NONE: ApiStudent[] = []

export function useStudentsRoster({
  active,
  students,
  sections,
  figures,
  leave,
  waiting,
  staffId,
  sectionId,
  onSection,
  onOpen,
}: RosterProps): Roster {
  const t = useT('students')
  const c = useT('common')
  const accent = useRoleAccent()
  const [query, setQuery] = useState('')
  useEffect(() => {
    if (!active) setQuery('')
  }, [active])
  const pendingLeave = useMemo(
    () => new Set(leave.filter((l) => l.status === 'pending').map((l) => l.student.id)),
    [leave],
  )
  const renderItem = useCallback<ListRenderItem<ApiStudent>>(
    ({ item }) => (
      <RosterRow
        student={item}
        figure={figureOf(figures, item.id)}
        waiting={waiting.has(item.id)}
        leave={pendingLeave.has(item.id)}
        onOpen={onOpen}
      />
    ),
    [figures, waiting, pendingLeave, onOpen],
  )
  if (sections.length === 0 || !sectionId) {
    return {
      head: <EmptyState title={t('empty.noClasses.title')} description={t('empty.noClasses.desc')} />,
      data: NONE,
      keyExtractor: idOf,
      renderItem,
      ListEmptyComponent: undefined,
    }
  }
  const roster = studentsOf(students, sectionId, '')
  const list = studentsOf(students, sectionId, query)
  const section = sections.find((s) => s.id === sectionId)
  return {
    data: list,
    keyExtractor: idOf,
    renderItem,
    ListEmptyComponent: (
      <EmptyState
        title={query.trim() ? t('empty.noMatch.title', { query: query.trim() }) : t('empty.noMatchAny')}
        description={t('empty.noMatch.desc')}
        action={query ? { label: c('clearSearch'), onPress: () => setQuery('') } : undefined}
      />
    ),
    head: (
      <View style={styles.wrap}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          accessibilityLabel={c('class')}
          contentContainerStyle={styles.chips}
        >
          {sections.map((s) => {
            const selected = s.id === sectionId
            return (
              <Pressable
                key={s.id}
                accessibilityRole="button"
                accessibilityLabel={s.label}
                accessibilityState={{ selected }}
                onPress={() => {
                  setQuery('')
                  onSection(s.id)
                }}
                style={[styles.chip, selected && { backgroundColor: accent, borderColor: accent }]}
              >
                <Text variant="label" style={{ color: selected ? colors.paper : colors.ink }}>
                  {s.label}
                </Text>
              </Pressable>
            )
          })}
        </ScrollView>
        <Text variant="caption" tone="ink3">
          {`${t('subtitle', { section: section?.label ?? '', count: roster.length })}${section?.classTeacherId && section.classTeacherId === staffId ? ` · ${t('yourClass')}` : ''}`}
        </Text>
        <TextField label={t('search.aria')} value={query} onChangeText={setQuery} />
      </View>
    ),
  }
}

interface RosterRowProps {
  student: ApiStudent
  figure: ReturnType<typeof figureOf>
  waiting: boolean
  leave: boolean
  onOpen: (student: ApiStudent) => void
}

const RosterRow = memo(function RosterRow({ student: s, figure: f, waiting, leave, onOpen }: RosterRowProps) {
  const t = useT('students')
  const c = useT('common')
  const known = typeof f?.attendancePct === 'number' && (f.attendanceDays ?? 1) > 0
  const name = fullName(s)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('native.staff.students.openProfile', { name })}
      onPress={() => onOpen(s)}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <View style={styles.flex}>
        <Text variant="body" weight="semibold">
          {name}
        </Text>
        <Text variant="caption" tone="ink3">
          {c('rollNo', { roll: s.enrolment?.rollNo ?? '' })}
        </Text>
      </View>
      {waiting ? (
        <View accessible accessibilityLabel={t('legend.message')}>
          <MessageSquare size={16} color={colors.ink2} />
        </View>
      ) : null}
      {leave ? (
        <View accessible accessibilityLabel={t('legend.leave')}>
          <CalendarClock size={16} color={colors.ink2} />
        </View>
      ) : null}
      <Pill
        tone={known ? attendanceTone(f!.attendancePct as number) : 'neutral'}
        label={known ? `${f!.attendancePct}%` : '—'}
      />
    </Pressable>
  )
})

const styles = StyleSheet.create({
  wrap: { gap: 12 },
  flex: { flex: 1 },
  chips: { gap: 8 },
  chip: {
    minHeight: sizes.control,
    justifyContent: 'center',
    paddingHorizontal: 16,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: sizes.control + 8,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  pressed: { backgroundColor: colors.paper2 },
})
