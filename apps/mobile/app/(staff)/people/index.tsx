// The principal's People tab: Students (filters all / below 75% / absent today / fee pending, class filter, then a
// read-only profile) and Staff (check-in today, attendance, leave balance, and deciding leave requests). Deep links
// set ?tab=students|staff, ?filter=below75|absent|fees, ?class=6-B and ?dept=.
import { useLocalSearchParams } from 'expo-router'
import { memo, useCallback, useEffect, useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, View, type ListRenderItem } from 'react-native'
import type { ApiStaff, ApiStudent } from '@shared/people'
import { Loadable } from '../../../src/components/Loadable'
import { OutboxBanner } from '../../../src/components/OutboxBanner'
import { UpdatedAt } from '../../../src/components/UpdatedAt'
import { BackRow, Pill } from '../../../src/components/inbox/bits'
import { ChipRow } from '../../../src/components/staff/ChipRow'
import { StaffLeaveCard } from '../../../src/components/staff/StaffLeaveCard'
import { StudentProfile } from '../../../src/components/staff/StudentProfile'
import { useStaffMe } from '../../../src/data/staff/me'
import {
  departmentsOf,
  leaveSummary,
  parseClass,
  parseDepartment,
  parseStudentFilter,
  searchStaff,
  searchStudents,
  studentClasses,
  studentLists,
  useDecideStaffLeave,
  usePrincipalStaff,
  usePrincipalStudents,
  type StudentFilter,
} from '../../../src/data/staff/principal-school'
import { attendanceTone, figureOf, fullName } from '../../../src/data/staff/students'
import { useT } from '../../../src/i18n'
import { colors, sizes } from '../../../src/theme'
import { Card, EmptyState, ListScreen, Tabs, Text, TextField, type ListScreenProps } from '../../../src/ui'

type Tab = 'students' | 'staff'
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
const staffTone = (pct: number): 'good' | 'warn' | 'bad' => (pct >= 95 ? 'good' : pct >= 90 ? 'warn' : 'bad')
const idOf = (r: { id: string }) => r.id

export default function PrincipalPeople() {
  const t = useT('principal')
  const params = useLocalSearchParams<{ tab?: string; filter?: string; class?: string; dept?: string }>()
  const [tab, setTab] = useState<Tab>(one(params.tab) === 'staff' ? 'staff' : 'students')
  // A link that arrives while the tab is open (another notification tapped) moves it.
  useEffect(() => {
    setTab(one(params.tab) === 'staff' ? 'staff' : 'students')
  }, [params.tab])
  // A school's students and staff are virtualised lists. Both tabs are one ListScreen (the parts give it what goes
  // above the rows, and the rows), so pressing a tab never remounts the title and the tab strip. A part that isn't
  // showing reads nothing and goes back to its link's filters, as it did when each tab mounted its own part.
  const students = useStudentsPart(tab === 'students', one(params.filter), one(params.class))
  const staff = useStaffPart(tab === 'staff', one(params.dept))
  const top = (part: ReactNode) => (
    <View style={styles.gap}>
      <Text variant="title" accessibilityRole="header">
        {t('people.title')}
      </Text>
      <OutboxBanner />
      <Tabs
        tabs={[
          { key: 'students', label: t('people.tab.students') },
          { key: 'staff', label: t('people.tab.staff') },
        ]}
        active={tab}
        onChange={setTab}
      />
      {part}
    </View>
  )
  // The same component in both branches, at the same place: React keeps it (and its header) mounted.
  return tab === 'students' ? (
    <ListScreen {...students.list} top={top(students.head)} />
  ) : (
    <ListScreen {...staff.list} top={top(staff.head)} />
  )
}

interface Part<T> {
  /** Under the tabs: the filters and search, or loading, an error, a profile. */
  head: ReactNode
  list: Pick<ListScreenProps<T>, 'data' | 'keyExtractor' | 'renderItem' | 'ListEmptyComponent' | 'bottom'>
}

const NO_STUDENTS: ApiStudent[] = []
const NO_STAFF: ApiStaff[] = []

// ── Students ──────────────────────────────────────────────────────────────────────────────────────────────────────────

function useStudentsPart(active: boolean, linkFilter?: string, linkClass?: string): Part<ApiStudent> {
  const t = useT('principal')
  const c = useT('common')
  const data = usePrincipalStudents(active)
  const [filter, setFilter] = useState<StudentFilter>(parseStudentFilter(linkFilter))
  const [rawClass, setRawClass] = useState<string | null>(linkClass ?? null)
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  useEffect(() => setFilter(parseStudentFilter(linkFilter)), [linkFilter])
  useEffect(() => setRawClass(linkClass ?? null), [linkClass])
  useEffect(() => {
    if (active) return
    setFilter(parseStudentFilter(linkFilter))
    setRawClass(linkClass ?? null)
    setQuery('')
    setOpenId(null)
  }, [active]) // eslint-disable-line react-hooks/exhaustive-deps -- reset only when the tab is left

  const classes = studentClasses(data.students)
  const klass = parseClass(rawClass, classes)
  const { lists } = studentLists(data.students, data.figures, data.absentIds, klass)
  const rows = searchStudents(lists[filter], query)
  const opened = openId ? data.students.find((s) => s.id === openId) : undefined
  const { figures, absentIds } = data
  const renderItem = useCallback<ListRenderItem<ApiStudent>>(
    ({ item }) => (
      <StudentRow
        student={item}
        figure={figureOf(figures, item.id)}
        absent={absentIds.has(item.id)}
        onOpen={setOpenId}
      />
    ),
    [figures, absentIds],
  )

  if (data.status !== 'success' || opened) {
    return {
      head: (
        <Loadable status={data.status} error={data.error} retry={data.refetch}>
          {opened ? (
            <View style={styles.gap}>
              <BackRow onBack={() => setOpenId(null)} />
              <StudentProfile student={opened} today={data.today} figure={figureOf(data.figures, opened.id)} readOnly />
            </View>
          ) : null}
        </Loadable>
      ),
      list: { data: NO_STUDENTS, keyExtractor: idOf, renderItem },
    }
  }

  return {
    head: (
      <>
        <ChipRow
          label={t('native.staff.principal.studentFilters')}
          active={filter}
          onChange={setFilter}
          chips={[
            { key: 'all', label: `${c('all')} ${lists.all.length}`, name: c('all') },
            {
              key: 'below75',
              label: `${t('people.filter.below75')} ${lists.below75.length}`,
              name: t('people.filter.below75'),
            },
            {
              key: 'absent',
              label: `${t('people.filter.absent')} ${lists.absent.length}`,
              name: t('people.filter.absent'),
            },
            { key: 'fees', label: `${t('people.filter.fees')} ${lists.fees.length}`, name: t('people.filter.fees') },
          ]}
        />
        {classes.length > 1 ? (
          <ChipRow
            label={t('native.staff.principal.classes')}
            active={klass ?? ''}
            onChange={(k) => setRawClass(k || null)}
            chips={[{ key: '', label: t('people.allClasses') }, ...classes.map((k) => ({ key: k, label: k }))]}
          />
        ) : null}
        <TextField label={t('people.searchStudents')} value={query} onChangeText={setQuery} />
        <Text variant="caption" tone="ink3">
          {t('native.staff.principal.countOf', { shown: rows.length, total: data.students.length })}
        </Text>
      </>
    ),
    list: {
      data: rows,
      keyExtractor: idOf,
      renderItem,
      ListEmptyComponent: (
        <EmptyState
          title={query.trim() ? t('people.noStudentsQuery', { query: query.trim() }) : t('people.noStudents')}
          description={t('people.noStudentsDesc')}
          action={{
            label: c('clearFilters'),
            onPress: () => {
              setQuery('')
              setFilter('all')
              setRawClass(null)
            },
          }}
        />
      ),
      bottom: <UpdatedAt at={data.updatedAt} />,
    },
  }
}

interface StudentRowProps {
  student: ApiStudent
  figure: ReturnType<typeof figureOf>
  absent: boolean
  onOpen: (id: string) => void
}

const StudentRow = memo(function StudentRow({ student, figure: f, absent, onOpen }: StudentRowProps) {
  const t = useT('principal')
  const c = useT('common')
  const known = typeof f?.attendancePct === 'number' && (f.attendanceDays ?? 1) > 0
  const fee = f?.feeStatus
  const name = fullName(student)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('native.staff.principal.open', { name })}
      onPress={() => onOpen(student.id)}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <View style={styles.flex}>
        <Text variant="body" weight="semibold">
          {name}
        </Text>
        <Text variant="caption" tone="ink3">
          {`${student.enrolment?.section.label ?? ''} · ${c('rollNo', { roll: student.enrolment?.rollNo ?? '' })}`}
        </Text>
      </View>
      {absent ? <Pill tone="bad" label={c('att.absent')} /> : null}
      {fee === 'paid' || fee === 'due' || fee === 'overdue' ? (
        <Pill tone={fee === 'paid' ? 'good' : fee === 'due' ? 'warn' : 'bad'} label={c(`fee.${fee}`)} />
      ) : null}
      <Pill
        tone={known ? attendanceTone(f!.attendancePct as number) : 'neutral'}
        label={known ? `${f!.attendancePct}%` : '—'}
      />
    </Pressable>
  )
})

// ── Staff ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const DAY_LABEL = {
  present: 'att.present',
  late: 'att.late',
  halfday: 'att.halfDay',
  absent: 'att.absent',
  leave: 'att.leave',
  holiday: 'att.holiday',
} as const

function useStaffPart(active: boolean, linkDept?: string): Part<ApiStaff> {
  const t = useT('principal')
  const data = usePrincipalStaff(active)
  const me = useStaffMe()
  const decision = useDecideStaffLeave()
  const [query, setQuery] = useState('')
  const [rawDept, setRawDept] = useState<string | null>(linkDept ?? null)
  useEffect(() => setRawDept(linkDept ?? null), [linkDept])
  useEffect(() => {
    if (active) return
    setQuery('')
    setRawDept(linkDept ?? null)
  }, [active]) // eslint-disable-line react-hooks/exhaustive-deps -- reset only when the tab is left
  const departments = departmentsOf(data.staff)
  const dept = parseDepartment(rawDept, departments)
  const rows = searchStaff(data.staff, query, dept)
  const pending = data.requests.filter((r) => r.status === 'pending')
  const recent = data.requests.filter((r) => r.status !== 'pending').slice(0, 5)
  const { dayOf, attendanceOf, balances, leaveTypes } = data
  const renderItem = useCallback<ListRenderItem<ApiStaff>>(
    ({ item }) => (
      <StaffRow
        staff={item}
        day={dayOf(item.id)}
        pct={attendanceOf(item.id)?.attendancePct}
        leaveLeft={leaveSummary(balances, leaveTypes, item.id)}
      />
    ),
    [dayOf, attendanceOf, balances, leaveTypes],
  )

  if (data.status !== 'success') {
    return {
      head: (
        <Loadable status={data.status} error={data.error} retry={data.refetch}>
          {null}
        </Loadable>
      ),
      list: { data: NO_STAFF, keyExtractor: idOf, renderItem },
    }
  }

  return {
    head: (
      <>
        {departments.length > 1 ? (
          <ChipRow
            label={t('people.department')}
            active={dept ?? ''}
            onChange={(k) => setRawDept(k || null)}
            chips={[{ key: '', label: t('people.allDepartments') }, ...departments.map((d) => ({ key: d, label: d }))]}
          />
        ) : null}
        <TextField label={t('people.searchStaff')} value={query} onChangeText={setQuery} />
        <Text variant="caption" tone="ink3">
          {t('native.staff.principal.countOf', { shown: rows.length, total: data.staff.length })}
        </Text>
      </>
    ),
    list: {
      data: rows,
      keyExtractor: idOf,
      renderItem,
      ListEmptyComponent: (
        <EmptyState
          title={query.trim() ? t('people.noStaffQuery', { query: query.trim() }) : t('people.noStaff')}
          description={t('people.noStaffDesc')}
        />
      ),
      bottom: (
        <>
          <Text variant="heading" accessibilityRole="header">
            {t('people.leaveRequests')}
          </Text>
          <Text variant="caption" tone="ink3">
            {pending.length ? t('people.pending', { count: pending.length }) : t('people.nothingPending')}
          </Text>
          {!data.leaveShown ? (
            <Text variant="caption" tone="ink3">
              {t('native.staff.principal.leaveUnavailable')}
            </Text>
          ) : pending.length + recent.length === 0 ? (
            <EmptyState title={t('people.noLeaveTitle')} description={t('people.noLeaveDesc')} />
          ) : (
            [...pending, ...recent].map((r) => (
              <StaffLeaveCard key={r.id} request={r} myStaffId={me.data?.staffId ?? null} decision={decision} />
            ))
          )}
          <UpdatedAt at={data.updatedAt} />
        </>
      ),
    },
  }
}

interface StaffRowProps {
  staff: ApiStaff
  day: ReturnType<ReturnType<typeof usePrincipalStaff>['dayOf']>
  pct: number | null | undefined
  leaveLeft: string
}

const StaffRow = memo(function StaffRow({ staff, day, pct, leaveLeft }: StaffRowProps) {
  const t = useT('principal')
  const c = useT('common')
  return (
    <Card style={styles.card}>
      <View style={styles.between}>
        <View style={styles.flex}>
          <Text variant="body" weight="semibold">
            {staff.name}
          </Text>
          <Text variant="caption" tone="ink3">
            {staff.designation ?? staff.department ?? ''}
          </Text>
        </View>
        {day ? (
          <Pill
            tone={day.status === 'present' ? 'good' : day.status === 'absent' ? 'bad' : 'warn'}
            label={c(DAY_LABEL[day.status])}
          />
        ) : (
          <Pill label={t('people.notCheckedIn')} />
        )}
      </View>
      <View style={styles.wrapRow}>
        {day?.checkIn ? (
          <Text variant="caption" tone="ink2">
            {t('native.staff.principal.checkedIn', { time: day.checkIn })}
          </Text>
        ) : null}
        {typeof pct === 'number' ? (
          <Pill tone={staffTone(pct)} label={t('native.staff.principal.thisYear', { pct })} />
        ) : null}
        <Text variant="caption" tone="ink2">
          {t('native.staff.principal.leaveLeft', { summary: leaveLeft })}
        </Text>
      </View>
    </Card>
  )
})

const styles = StyleSheet.create({
  gap: { gap: 12 },
  flex: { flex: 1 },
  card: { gap: 8 },
  between: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  wrapRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: sizes.control + 8,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  pressed: { backgroundColor: colors.paper2 },
})
