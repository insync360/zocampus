// The teacher's class list: a class picker, a search box, and each student with their attendance pill and icons for a
// parent message waiting and a leave request to review.
import { CalendarClock, MessageSquare } from 'lucide-react-native'
import { useState } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import type { ApiLeaveRequest } from '@shared/attendance-office'
import type { ApiStudentFigure } from '@shared/dashboards'
import type { ApiSection, ApiStudent } from '@shared/people'
import { attendanceTone, figureOf, fullName, studentsOf } from '../../data/staff/students'
import { useT } from '../../i18n'
import { colors, sizes } from '../../theme'
import { EmptyState, Text, TextField, useRoleAccent } from '../../ui'
import { Pill } from '../inbox/bits'

export interface RosterProps {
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

export function StudentsRoster({ students, sections, figures, leave, waiting, staffId, sectionId, onSection, onOpen }: RosterProps) {
  const t = useT('students')
  const c = useT('common')
  const accent = useRoleAccent()
  const [query, setQuery] = useState('')
  const pendingLeave = new Set(leave.filter((l) => l.status === 'pending').map((l) => l.student.id))
  if (sections.length === 0 || !sectionId) {
    return <EmptyState title={t('empty.noClasses.title')} description={t('empty.noClasses.desc')} />
  }
  const roster = studentsOf(students, sectionId, '')
  const list = studentsOf(students, sectionId, query)
  const section = sections.find((s) => s.id === sectionId)
  return (
    <View style={styles.wrap}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} accessibilityLabel={c('class')} contentContainerStyle={styles.chips}>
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
      {list.length === 0 ? (
        <EmptyState
          title={query.trim() ? t('empty.noMatch.title', { query: query.trim() }) : t('empty.noMatchAny')}
          description={t('empty.noMatch.desc')}
          action={query ? { label: c('clearSearch'), onPress: () => setQuery('') } : undefined}
        />
      ) : (
        list.map((s) => {
          const f = figureOf(figures, s.id)
          const known = typeof f?.attendancePct === 'number' && (f.attendanceDays ?? 1) > 0
          const name = fullName(s)
          return (
            <Pressable
              key={s.id}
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
              {waiting.has(s.id) ? (
                <View accessible accessibilityLabel={t('legend.message')}>
                  <MessageSquare size={16} color={colors.ink2} />
                </View>
              ) : null}
              {pendingLeave.has(s.id) ? (
                <View accessible accessibilityLabel={t('legend.leave')}>
                  <CalendarClock size={16} color={colors.ink2} />
                </View>
              ) : null}
              <Pill tone={known ? attendanceTone(f!.attendancePct as number) : 'neutral'} label={known ? `${f!.attendancePct}%` : '—'} />
            </Pressable>
          )
        })
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: 12 },
  flex: { flex: 1 },
  chips: { gap: 8 },
  chip: { minHeight: sizes.control, justifyContent: 'center', paddingHorizontal: 16, borderRadius: 999, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.paper },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: sizes.control + 8, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  pressed: { backgroundColor: colors.paper2 },
})
