// A student's profile for staff (the web's StudentProfile, without remarks: Ruling S-R2): guardians with Call and
// WhatsApp, then Overview (month attendance, latest marks, homework done, fee status when the school's field rule
// allows it) and the parents' leave requests. `readOnly` is for a reader who looks but does not decide (the
// principal's People tab): the requests then show "Waiting for class teacher" instead of Approve and Decline.
import { Linking, StyleSheet, View } from 'react-native'
import { useState } from 'react'
import type { ApiLeaveRequest } from '@shared/attendance-office'
import { formatDate, formatMonthYear, parseISODate } from '@shared/format'
import { gradeVariant } from '@shared/grades'
import type { ApiGuardian, ApiStudent } from '@shared/people'
import { useT } from '../../i18n'
import {
  fullName,
  latestResult,
  telUrl,
  useCanSeeFees,
  useDecideLeave,
  useStudentHomework,
  useStudentMarks,
  useStudentMonth,
  whatsappUrl,
  attendanceTone,
  isStaleDecision,
} from '../../data/staff/students'
import { usePrefs } from '../../store/prefs'
import { colors, radii } from '../../theme'
import { Button, Card, EmptyState, Tabs, Text, useToast } from '../../ui'
import { Loadable } from '../Loadable'
import { MonthCalendar } from '../MonthCalendar'
import { Pill, useWriteError } from '../inbox/bits'
import type { ApiStudentFigure } from '@shared/dashboards'

const RELATION = { father: 'relation.father', mother: 'relation.mother', guardian: 'relation.guardian' } as const
type ProfileTab = 'overview' | 'requests'

export interface StudentProfileProps {
  student: ApiStudent
  /** The school's today ("2026-12-06"). */
  today: string
  /** The year's attendance and fee figure for this student, when the list has it. */
  figure?: ApiStudentFigure
  /** Look only: no Approve or Decline on leave requests. */
  readOnly?: boolean
}

export function StudentProfile({ student, today, figure, readOnly = false }: StudentProfileProps) {
  const t = useT('students')
  const month = useStudentMonth(student.id, today)
  const pending = month.leaves.filter((l) => l.status === 'pending').length
  const [tab, setTab] = useState<ProfileTab>('overview')
  const name = fullName(student)
  const pct = figure?.attendancePct
  return (
    <View style={styles.wrap} accessibilityLabel={t('profile.aria', { name })}>
      <Card style={styles.header}>
        <Text variant="title" accessibilityRole="header">
          {name}
        </Text>
        <Text variant="body" tone="ink2">
          {t('profile.meta', {
            section: student.enrolment?.section.label ?? '',
            roll: student.enrolment?.rollNo ?? '',
            house: student.house ?? '',
          })}
        </Text>
        <Text variant="caption" tone="ink3">
          {t('profile.admissionNo', { no: student.admissionNo })}
        </Text>
        {typeof pct === 'number' && figure?.attendanceDays ? (
          <Pill tone={attendanceTone(pct)} label={t('profile.attendance', { pct })} />
        ) : null}
        <Guardians guardians={student.guardians} />
      </Card>
      <Tabs
        tabs={[
          { key: 'overview', label: t('tabs.overview') },
          { key: 'requests', label: t('native.staff.students.tabRequests'), count: pending || undefined },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'overview' ? (
        <Overview student={student} today={today} figure={figure} month={month} />
      ) : (
        <Requests
          student={student}
          leaves={month.leaves}
          status={month.leavesStatus}
          retry={() => void month.refetchLeaves()}
          readOnly={readOnly}
        />
      )}
      {readOnly ? (
        <Text variant="caption" tone="ink3">
          {t('native.staff.students.readOnlyNote')}
        </Text>
      ) : null}
    </View>
  )
}

// ── Guardians ──────────────────────────────────────────────────────────────────────────────────────────────────────

function Guardians({ guardians }: { guardians: ApiGuardian[] }) {
  const t = useT('students')
  if (guardians.length === 0) return null
  return (
    <View style={styles.guardians}>
      {guardians.map((g) => {
        const tel = g.phone ? telUrl(g.phone) : null
        const wa = g.phone ? whatsappUrl(g.phone) : null
        return (
          <View key={g.id} style={styles.guardian} accessible={false}>
            <Text variant="body" weight="semibold">
              {g.name}
            </Text>
            <Text variant="caption" tone="ink3">
              {g.phone ? `${t(RELATION[g.relation])} · ${g.phone}` : t(RELATION[g.relation])}
            </Text>
            {tel ? (
              <View style={styles.actions}>
                <View style={styles.action}>
                  <Button
                    tone="secondary"
                    label={`${t('guardian.call')}: ${g.name}`}
                    onPress={() => void Linking.openURL(tel)}
                  />
                </View>
                {g.hasWhatsapp && wa ? (
                  <View style={styles.action}>
                    <Button
                      tone="secondary"
                      label={`${t('native.staff.students.whatsapp')}: ${g.name}`}
                      onPress={() => void Linking.openURL(wa!)}
                    />
                  </View>
                ) : (
                  <Text variant="caption" tone="ink3">
                    {t('guardian.noWhatsapp')}
                  </Text>
                )}
              </View>
            ) : !g.phone ? (
              <Text variant="caption" tone="ink3">
                {t('native.staff.students.noPhone')}
              </Text>
            ) : null}
          </View>
        )
      })}
    </View>
  )
}

// ── Overview ───────────────────────────────────────────────────────────────────────────────────────────────────────

function Overview({
  student,
  today,
  figure,
  month,
}: {
  student: ApiStudent
  today: string
  figure?: ApiStudentFigure
  month: ReturnType<typeof useStudentMonth>
}) {
  const t = useT('students')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const marks = useStudentMarks(student.id)
  const homework = useStudentHomework(student.enrolment?.sectionId, student.id)
  const canSeeFees = useCanSeeFees()
  const latest = latestResult(marks.data?.results)
  const summary = month.data?.summary
  const tone = summary?.pct == null ? null : attendanceTone(summary.pct)
  const counts = summary
    ? t('overview.monthCounts', {
        days: summary.working,
        present: summary.present,
        absent: summary.absent,
        late: summary.late,
      })
    : ''
  const fee =
    figure?.feeStatus === 'paid'
      ? { tone: 'good' as const, label: t('fee.allPaid') }
      : figure?.feeStatus === 'due'
        ? { tone: 'warn' as const, label: c('fee.due') }
        : figure?.feeStatus === 'overdue'
          ? { tone: 'bad' as const, label: c('fee.overdue') }
          : null
  return (
    <View style={styles.wrap}>
      <Card style={styles.card}>
        <Text variant="heading" accessibilityRole="header">
          {t('overview.attendance')}
        </Text>
        <Text variant="caption" tone="ink3">
          {formatMonthYear(month.month, lang)}
        </Text>
        <Loadable status={month.status} error={month.error} retry={() => void month.refetch()}>
          {summary ? (
            <View style={styles.gap}>
              {/* A month with no register has no percentage: "—", never 0%. */}
              <Text variant="title" accessibilityLabel={summary.pct == null ? '—' : `${summary.pct}%`}>
                {summary.pct == null ? '—' : `${summary.pct}%`}
              </Text>
              {tone ? (
                <Pill
                  tone={tone}
                  label={
                    tone === 'good'
                      ? t('overview.onTrack')
                      : tone === 'warn'
                        ? t('overview.needsAttention')
                        : t('overview.below75')
                  }
                />
              ) : null}
              <Text variant="caption" tone="ink3">
                {summary.onLeave ? `${counts} · ${t('overview.onLeave', { count: summary.onLeave })}` : counts}
              </Text>
              <MonthCalendar
                month={month.month}
                today={today}
                days={month.data?.days ?? []}
                leaves={month.data?.leaves ?? []}
                holidays={new Map()}
                selected={null}
                onSelect={() => undefined}
                lang={lang}
              />
            </View>
          ) : null}
        </Loadable>
      </Card>

      <Card style={styles.card}>
        <Text variant="heading" accessibilityRole="header">
          {t('overview.latestMarks')}
        </Text>
        <Loadable status={marks.status} error={marks.error} retry={() => void marks.refetch()}>
          {latest ? (
            <View accessibilityLabel={t('overview.marksCaption', { exam: latest.exam.name })}>
              <Text variant="caption" tone="ink3">
                {latest.exam.name}
              </Text>
              {latest.card.subjects.map((r) => (
                <View key={r.subjectId} style={styles.markRow}>
                  <Text variant="body" tone="ink2" style={styles.flex}>
                    {r.name}
                  </Text>
                  {r.absent ? (
                    <Text variant="body" tone="ink3">
                      {c('att.absent')}
                    </Text>
                  ) : r.marks == null ? (
                    <Text variant="body" tone="ink3">
                      —
                    </Text>
                  ) : (
                    <Text variant="body" weight="semibold">{`${r.marks}/${r.maxMarks}`}</Text>
                  )}
                  {r.grade ? <Pill tone={gradeVariant(r.grade)} label={r.grade} /> : null}
                </View>
              ))}
            </View>
          ) : (
            <EmptyState title={t('overview.noResults.title')} description={t('overview.noResults.desc')} />
          )}
        </Loadable>
      </Card>

      <Card style={styles.card}>
        <Text variant="heading" accessibilityRole="header">
          {c('homework')}
        </Text>
        <Loadable status={homework.status} error={homework.error} retry={() => void homework.refetch()}>
          <Text variant="title">{t('overview.homeworkDone', { done: homework.done, total: homework.total })}</Text>
          <View
            accessibilityRole="progressbar"
            accessibilityLabel={t('overview.homeworkAria')}
            accessibilityValue={{ min: 0, max: homework.total, now: homework.done }}
            style={styles.bar}
          >
            <View
              style={[styles.barFill, { width: `${homework.total ? (homework.done / homework.total) * 100 : 0}%` }]}
            />
          </View>
          <Text variant="caption" tone="ink3">
            {t('overview.homeworkNote', { section: student.enrolment?.section.label ?? '' })}
          </Text>
        </Loadable>
      </Card>

      <Card style={styles.card}>
        <Text variant="heading" accessibilityRole="header">
          {c('fees')}
        </Text>
        {canSeeFees && fee ? (
          <Pill tone={fee.tone} label={fee.label} />
        ) : canSeeFees && !figure?.feeStatus ? (
          <Text variant="body" tone="ink2">
            {t('native.staff.students.feeNone')}
          </Text>
        ) : (
          <Text variant="body" tone="ink2">
            {t('overview.feesHidden')}
          </Text>
        )}
      </Card>
    </View>
  )
}

// ── Requests ───────────────────────────────────────────────────────────────────────────────────────────────────────

const rangeText = (l: ApiLeaveRequest, lang: 'en' | 'hi' | 'kn' | 'te') =>
  l.from === l.to
    ? formatDate(parseISODate(l.from), { lang })
    : `${formatDate(parseISODate(l.from), { lang })} – ${formatDate(parseISODate(l.to), { lang })}`

function Requests({
  student,
  leaves,
  status,
  retry,
  readOnly,
}: {
  student: ApiStudent
  leaves: ApiLeaveRequest[]
  status: 'pending' | 'error' | 'success'
  retry: () => void
  readOnly: boolean
}) {
  const t = useT('students')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const toast = useToast()
  const errorText = useWriteError()
  const { decide, deciding } = useDecideLeave()
  const sorted = [...leaves].sort(
    (a, b) => Number(b.status === 'pending') - Number(a.status === 'pending') || b.appliedOn.localeCompare(a.appliedOn),
  )

  async function run(l: ApiLeaveRequest, decision: 'approved' | 'declined') {
    if (deciding) return
    const range = rangeText(l, lang)
    try {
      if ((await decide(l, decision)) === null) return
      toast.show(
        decision === 'approved'
          ? `${t('requests.approved')}\n${t('requests.approvedDesc', { range })}`
          : `${t('native.staff.students.declined')}\n${t('requests.rejectedDesc', { range, name: student.firstName })}`,
      )
    } catch (error) {
      toast.show(
        isStaleDecision(error)
          ? `${t('requests.decideFailed')}\n${t('native.staff.students.alreadyDecided')}`
          : `${t('requests.decideFailed')}\n${errorText(error)}`,
        'error',
      )
    }
  }

  return (
    <Loadable status={status} retry={retry}>
      {sorted.length === 0 ? (
        <EmptyState
          title={t('requests.empty.title', { name: student.firstName })}
          description={readOnly ? t('requests.empty.readOnlyDesc') : t('requests.empty.desc')}
        />
      ) : (
        <View style={styles.wrap} accessibilityLabel={t('requests.aria')}>
          {sorted.map((l) => (
            <Card key={l.id} style={styles.card}>
              <Text variant="body" weight="semibold">
                {rangeText(l, lang)}
              </Text>
              <Text variant="body" tone="ink2">
                {l.note ? `${l.reason} · ${l.note}` : l.reason}
              </Text>
              <Text variant="caption" tone="ink3">
                {t('requests.meta', { who: l.appliedBy.name, date: formatDate(parseISODate(l.appliedOn), { lang }) })}
              </Text>
              {l.status === 'pending' && readOnly ? (
                <Pill tone="neutral" label={t('requests.waiting')} />
              ) : l.status === 'pending' ? (
                <View style={styles.actions}>
                  <View style={styles.action}>
                    <Button
                      tone="secondary"
                      label={`${c('decline')}: ${rangeText(l, lang)}`}
                      disabled={deciding !== null}
                      onPress={() => void run(l, 'declined')}
                    />
                  </View>
                  <View style={styles.action}>
                    <Button
                      label={`${c('approve')}: ${rangeText(l, lang)}`}
                      loading={deciding === l.id}
                      disabled={deciding !== null}
                      onPress={() => void run(l, 'approved')}
                    />
                  </View>
                </View>
              ) : (
                <Pill tone={l.status === 'approved' ? 'good' : 'bad'} label={c(`status.${l.status}`)} />
              )}
            </Card>
          ))}
        </View>
      )}
    </Loadable>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: 12 },
  header: { gap: 4 },
  card: { gap: 8 },
  gap: { gap: 8 },
  flex: { flex: 1 },
  guardians: { gap: 8, marginTop: 8 },
  guardian: { gap: 2, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line, paddingTop: 8 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 4 },
  action: { flexGrow: 1, flexBasis: 140 },
  markRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  bar: { height: 6, borderRadius: radii.control, backgroundColor: colors.paper2, overflow: 'hidden' },
  barFill: { height: 6, backgroundColor: colors.ink3 },
})
