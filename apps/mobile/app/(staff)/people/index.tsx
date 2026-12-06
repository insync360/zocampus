// The principal's People tab: Students (filters all / below 75% / absent today / fee pending, class filter, then a
// read-only profile) and Staff (check-in today, attendance, leave balance, and deciding leave requests). Deep links
// set ?tab=students|staff, ?filter=below75|absent|fees, ?class=6-B and ?dept=.
import { useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { formatDate, parseISODate } from '@shared/format'
import { halfDaysToDays, mayDecideLeave, type ApiStaffLeaveRequest } from '@shared/hr'
import type { ApiStaff, ApiStudent } from '@shared/people'
import { Loadable } from '../../../src/components/Loadable'
import { OutboxBanner } from '../../../src/components/OutboxBanner'
import { UpdatedAt } from '../../../src/components/UpdatedAt'
import { BackRow, Pill, useWriteError } from '../../../src/components/inbox/bits'
import { ChipRow } from '../../../src/components/staff/ChipRow'
import { StudentProfile } from '../../../src/components/staff/StudentProfile'
import { useStaffMe } from '../../../src/data/staff/me'
import {
  departmentsOf,
  isStaleLeaveDecision,
  leaveSummary,
  parseClass,
  parseDepartment,
  parseStudentFilter,
  searchStaff,
  searchStudents,
  studentClasses,
  studentLists,
  useDecideStaffLeave,
  useMay,
  usePrincipalStaff,
  usePrincipalStudents,
  type StudentFilter,
} from '../../../src/data/staff/principal-school'
import { attendanceTone, figureOf, fullName } from '../../../src/data/staff/students'
import { useT } from '../../../src/i18n'
import { colors, sizes } from '../../../src/theme'
import { Button, Card, EmptyState, Screen, Tabs, Text, TextField, useToast } from '../../../src/ui'

type Tab = 'students' | 'staff'
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
const staffTone = (pct: number): 'good' | 'warn' | 'bad' => (pct >= 95 ? 'good' : pct >= 90 ? 'warn' : 'bad')

export default function PrincipalPeople() {
  const t = useT('principal')
  const params = useLocalSearchParams<{ tab?: string; filter?: string; class?: string; dept?: string }>()
  const [tab, setTab] = useState<Tab>(one(params.tab) === 'staff' ? 'staff' : 'students')
  // A link that arrives while the tab is open (another notification tapped) moves it.
  useEffect(() => {
    setTab(one(params.tab) === 'staff' ? 'staff' : 'students')
  }, [params.tab])
  return (
    <Screen>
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
        {tab === 'students' ? <StudentsPart linkFilter={one(params.filter)} linkClass={one(params.class)} /> : <StaffPart linkDept={one(params.dept)} />}
      </View>
    </Screen>
  )
}

// ── Students ──────────────────────────────────────────────────────────────────────────────────────────────────────────

function StudentsPart({ linkFilter, linkClass }: { linkFilter?: string; linkClass?: string }) {
  const t = useT('principal')
  const c = useT('common')
  const data = usePrincipalStudents()
  const [filter, setFilter] = useState<StudentFilter>(parseStudentFilter(linkFilter))
  const [rawClass, setRawClass] = useState<string | null>(linkClass ?? null)
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  useEffect(() => setFilter(parseStudentFilter(linkFilter)), [linkFilter])
  useEffect(() => setRawClass(linkClass ?? null), [linkClass])

  const classes = studentClasses(data.students)
  const klass = parseClass(rawClass, classes)
  const { lists } = studentLists(data.students, data.figures, data.absentIds, klass)
  const rows = searchStudents(lists[filter], query)
  const opened = openId ? data.students.find((s) => s.id === openId) : undefined

  return (
    <Loadable status={data.status} error={data.error} retry={data.refetch}>
      {opened ? (
        <View style={styles.gap}>
          <BackRow onBack={() => setOpenId(null)} />
          <StudentProfile student={opened} today={data.today} figure={figureOf(data.figures, opened.id)} readOnly />
        </View>
      ) : (
        <View style={styles.gap}>
          <ChipRow
            label={t('native.staff.principal.studentFilters')}
            active={filter}
            onChange={setFilter}
            chips={[
              { key: 'all', label: `${c('all')} ${lists.all.length}`, name: c('all') },
              { key: 'below75', label: `${t('people.filter.below75')} ${lists.below75.length}`, name: t('people.filter.below75') },
              { key: 'absent', label: `${t('people.filter.absent')} ${lists.absent.length}`, name: t('people.filter.absent') },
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
          {rows.length === 0 ? (
            <EmptyState
              title={query.trim() ? t('people.noStudentsQuery', { query: query.trim() }) : t('people.noStudents')}
              description={t('people.noStudentsDesc')}
              action={{ label: c('clearFilters'), onPress: () => { setQuery(''); setFilter('all'); setRawClass(null) } }}
            />
          ) : (
            rows.map((s) => <StudentRow key={s.id} student={s} data={data} onOpen={() => setOpenId(s.id)} />)
          )}
          <UpdatedAt at={data.updatedAt} />
        </View>
      )}
    </Loadable>
  )
}

function StudentRow({ student, data, onOpen }: { student: ApiStudent; data: ReturnType<typeof usePrincipalStudents>; onOpen: () => void }) {
  const t = useT('principal')
  const c = useT('common')
  const f = figureOf(data.figures, student.id)
  const known = typeof f?.attendancePct === 'number' && (f.attendanceDays ?? 1) > 0
  const fee = f?.feeStatus
  const name = fullName(student)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('native.staff.principal.open', { name })}
      onPress={onOpen}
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
      {data.absentIds.has(student.id) ? <Pill tone="bad" label={c('att.absent')} /> : null}
      {fee === 'paid' || fee === 'due' || fee === 'overdue' ? <Pill tone={fee === 'paid' ? 'good' : fee === 'due' ? 'warn' : 'bad'} label={c(`fee.${fee}`)} /> : null}
      <Pill tone={known ? attendanceTone(f!.attendancePct as number) : 'neutral'} label={known ? `${f!.attendancePct}%` : '—'} />
    </Pressable>
  )
}

// ── Staff ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const DAY_LABEL = { present: 'att.present', late: 'att.late', halfday: 'att.halfDay', absent: 'att.absent', leave: 'att.leave', holiday: 'att.holiday' } as const

function StaffPart({ linkDept }: { linkDept?: string }) {
  const t = useT('principal')
  const data = usePrincipalStaff()
  const me = useStaffMe()
  const decision = useDecideStaffLeave()
  const [query, setQuery] = useState('')
  const [rawDept, setRawDept] = useState<string | null>(linkDept ?? null)
  useEffect(() => setRawDept(linkDept ?? null), [linkDept])
  const departments = departmentsOf(data.staff)
  const dept = parseDepartment(rawDept, departments)
  const rows = searchStaff(data.staff, query, dept)
  const pending = data.requests.filter((r) => r.status === 'pending')
  const recent = data.requests.filter((r) => r.status !== 'pending').slice(0, 5)

  return (
    <Loadable status={data.status} error={data.error} retry={data.refetch}>
      <View style={styles.gap}>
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
        {rows.length === 0 ? (
          <EmptyState title={query.trim() ? t('people.noStaffQuery', { query: query.trim() }) : t('people.noStaff')} description={t('people.noStaffDesc')} />
        ) : (
          rows.map((s) => <StaffRow key={s.id} staff={s} data={data} />)
        )}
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
          [...pending, ...recent].map((r) => <LeaveCard key={r.id} request={r} myStaffId={me.data?.staffId ?? null} decision={decision} />)
        )}
        <UpdatedAt at={data.updatedAt} />
      </View>
    </Loadable>
  )

}

function StaffRow({ staff, data }: { staff: ApiStaff; data: ReturnType<typeof usePrincipalStaff> }) {
  const t = useT('principal')
  const c = useT('common')
  const day = data.dayOf(staff.id)
  const att = data.attendanceOf(staff.id)
  const pct = att?.attendancePct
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
          <Pill tone={day.status === 'present' ? 'good' : day.status === 'absent' ? 'bad' : 'warn'} label={c(DAY_LABEL[day.status])} />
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
        {typeof pct === 'number' ? <Pill tone={staffTone(pct)} label={t('native.staff.principal.thisYear', { pct })} /> : null}
        <Text variant="caption" tone="ink2">
          {t('native.staff.principal.leaveLeft', { summary: leaveSummary(data.balances, data.leaveTypes, staff.id) })}
        </Text>
      </View>
    </Card>
  )
}

function LeaveCard({ request, myStaffId, decision: shared }: { request: ApiStaffLeaveRequest; myStaffId: string | null; decision: ReturnType<typeof useDecideStaffLeave> }) {
  const t = useT('principal')
  const c = useT('common')
  const toast = useToast()
  const writeError = useWriteError()
  const mayDecide = useMay('hr.leave.decide')
  const { decide, deciding } = shared
  const range = request.from === request.to ? formatDate(parseISODate(request.from)) : `${formatDate(parseISODate(request.from))} – ${formatDate(parseISODate(request.to))}`
  const days = halfDaysToDays(request.halfDays)
  const canAct = request.status === 'pending' && mayDecide && mayDecideLeave({ staffId: myStaffId }, { staffId: request.staff.id })

  async function go(decision: 'approved' | 'rejected') {
    try {
      const done = await decide(request, decision)
      // Another decision is on its way (null): this tap did nothing, so there is nothing to announce.
      if (done === null) return
      toast.show(decision === 'approved' ? t('waiting.leaveApproved') : t('waiting.leaveRejected'), decision === 'approved' ? 'success' : 'info')
    } catch (error) {
      toast.show(isStaleLeaveDecision(error) ? t('native.staff.principal.alreadyDecided') : writeError(error), 'error')
    }
  }
  return (
    <Card style={styles.card}>
      <View style={styles.between}>
        <Text variant="body" weight="semibold" style={styles.flex}>
          {request.staff.name}
        </Text>
        <Pill
          tone={request.status === 'approved' ? 'good' : request.status === 'rejected' ? 'bad' : 'neutral'}
          label={c(`status.${request.status}`)}
        />
      </View>
      <Text variant="caption" tone="ink2">
        {t('native.staff.principal.leaveLine', { type: request.typeCode, range })}
        {` · ${c('days', { count: days })}`}
      </Text>
      <Text variant="caption" tone="ink3">
        {request.reason}
      </Text>
      {canAct ? (
        <View style={styles.between}>
          <View style={styles.flex}>
            <Button tone="secondary" label={t('native.staff.principal.reject', { name: request.staff.name })} loading={deciding === request.id} disabled={deciding !== null} onPress={() => void go('rejected')} />
          </View>
          <View style={styles.flex}>
            <Button label={t('native.staff.principal.approve', { name: request.staff.name })} loading={deciding === request.id} disabled={deciding !== null} onPress={() => void go('approved')} />
          </View>
        </View>
      ) : request.status === 'pending' && mayDecide && !mayDecideLeave({ staffId: myStaffId }, { staffId: request.staff.id }) ? (
        <Text variant="caption" tone="ink3">
          {t('native.staff.principal.ownRequest')}
        </Text>
      ) : null}
    </Card>
  )
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  flex: { flex: 1 },
  card: { gap: 8 },
  between: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  wrapRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: sizes.control + 8, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  pressed: { backgroundColor: colors.paper2 },
})
