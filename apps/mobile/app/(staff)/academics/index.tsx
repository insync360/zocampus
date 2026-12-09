// The principal's Academics tab: Syllabus (plans by gap, with the filters behind and not updated this week, a plan's
// chapters, and "Nudge teacher") and Exams (status, and a published exam's class averages and analysis).
// Deep links set ?tab=syllabus|exams and ?filter=behind|stale.
import { useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { formatDate, formatDayMonth, parseISODate } from '@shared/format'
import { cbseGrade, gradeVariant } from '@shared/grades'
import type { ApiExam } from '@shared/exams'
import { isBehind, isStale, type ApiSyllabusPlan } from '@shared/learning'
import { Loadable } from '../../../src/components/Loadable'
import { OutboxBanner } from '../../../src/components/OutboxBanner'
import { UpdatedAt } from '../../../src/components/UpdatedAt'
import { BackRow, Pill, useWriteError } from '../../../src/components/inbox/bits'
import { ChipRow } from '../../../src/components/staff/ChipRow'
import {
  examProgress,
  parseSyllabusFilter,
  planMatches,
  useExamAnalysis,
  useMay,
  useNudgeTeacher,
  usePrincipalExams,
  usePrincipalPlans,
  type SyllabusFilter,
} from '../../../src/data/staff/principal-school'
import { useT, type TFunction } from '../../../src/i18n'
import { colors, sizes } from '../../../src/theme'
import { Button, Card, EmptyState, Screen, Tabs, Text, useToast } from '../../../src/ui'

type Tab = 'syllabus' | 'exams'
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
const DAY_MS = 86_400_000
const round1 = (n: number) => Math.round(n * 10) / 10

export default function PrincipalAcademics() {
  const t = useT('principal')
  const c = useT('common')
  const params = useLocalSearchParams<{ tab?: string; filter?: string }>()
  const [tab, setTab] = useState<Tab>(one(params.tab) === 'exams' ? 'exams' : 'syllabus')
  useEffect(() => setTab(one(params.tab) === 'exams' ? 'exams' : 'syllabus'), [params.tab])
  return (
    <Screen>
      <View style={styles.gap}>
        <Text variant="title" accessibilityRole="header">
          {t('aca.title')}
        </Text>
        <OutboxBanner />
        <Tabs
          tabs={[
            { key: 'syllabus', label: c('syllabus') },
            { key: 'exams', label: t('aca.tab.exams') },
          ]}
          active={tab}
          onChange={setTab}
        />
        {tab === 'syllabus' ? <SyllabusPart linkFilter={one(params.filter)} /> : <ExamsPart />}
      </View>
    </Screen>
  )
}

function gapText(gap: number, t: TFunction) {
  return gap > 0 ? t('gap.behind', { n: gap }) : gap < 0 ? t('gap.ahead', { n: -gap }) : t('gap.onTrack')
}

function agoText(iso: string, today: string, t: TFunction) {
  const d = Math.round((parseISODate(today).getTime() - parseISODate(iso).getTime()) / DAY_MS)
  return d <= 0 ? t('ago.today') : d === 1 ? t('ago.yesterday') : t('ago.days', { count: d })
}

// ── Syllabus ──────────────────────────────────────────────────────────────────────────────────────────────────────────

function SyllabusPart({ linkFilter }: { linkFilter?: string }) {
  const t = useT('principal')
  const c = useT('common')
  const data = usePrincipalPlans()
  const [filter, setFilter] = useState<SyllabusFilter>(parseSyllabusFilter(linkFilter))
  const [openId, setOpenId] = useState<string | null>(null)
  useEffect(() => setFilter(parseSyllabusFilter(linkFilter)), [linkFilter])
  const today = data.data?.today ?? ''
  const plans = data.data?.plans ?? []
  const shown = plans.filter((p) => planMatches(p, filter, today)).sort((a, b) => b.gap - a.gap)
  const opened = openId ? plans.find((p) => p.id === openId) : undefined

  return (
    <Loadable status={data.status} error={data.error} retry={() => void data.refetch()}>
      {data.allowed === false ? (
        <EmptyState title={t('fees.notShown')} description={t('fees.notShownDesc')} />
      ) : opened ? (
        <PlanDetail
          plan={opened}
          label={data.label(opened)}
          teacher={data.teacherName(opened.teacherId)}
          today={today}
          onBack={() => setOpenId(null)}
        />
      ) : (
        <View style={styles.gap}>
          <ChipRow
            label={t('aca.filterLabel')}
            active={filter}
            onChange={setFilter}
            chips={[
              { key: 'all', label: `${c('all')} ${plans.length}`, name: c('all') },
              {
                key: 'behind',
                label: `${t('aca.filter.behind')} ${plans.filter((p) => isBehind(p.gap)).length}`,
                name: t('aca.filter.behind'),
              },
              {
                key: 'stale',
                label: `${t('aca.filter.stale')} ${plans.filter((p) => isStale(p.lastUpdated, today)).length}`,
                name: t('aca.filter.stale'),
              },
            ]}
          />
          {data.data ? (
            <Text variant="caption" tone="ink3">
              {t('aca.filterNote', { date: formatDate(parseISODate(data.data.weekStart)) })}
            </Text>
          ) : null}
          {shown.length === 0 ? (
            <EmptyState
              title={filter === 'behind' ? t('aca.empty.behind') : t('aca.empty.stale')}
              description={t('aca.empty.desc')}
              action={{ label: t('aca.empty.action'), onPress: () => setFilter('all') }}
            />
          ) : (
            shown.map((p) => {
              const label = data.label(p)
              return (
                <Pressable
                  key={p.id}
                  accessibilityRole="button"
                  accessibilityLabel={t('native.staff.principal.openPlan', { label })}
                  onPress={() => setOpenId(p.id)}
                  style={({ pressed }) => [styles.row, pressed && styles.pressed]}
                >
                  <View style={styles.between}>
                    <Text variant="body" weight="semibold" style={styles.flex}>
                      {label}
                    </Text>
                    <Pill tone={isBehind(p.gap) ? 'bad' : p.gap > 0 ? 'warn' : 'good'} label={gapText(p.gap, t)} />
                  </View>
                  <Text variant="caption" tone="ink2">
                    {`${data.teacherName(p.teacherId)} · ${t('aca.col.expected')} ${p.expectedPct}% · ${t('aca.col.actual')} ${p.actualPct}%`}
                  </Text>
                  <Text variant="caption" tone="ink3">
                    {p.lastUpdated
                      ? `${t('aca.col.updated')}: ${formatDate(parseISODate(p.lastUpdated))} · ${agoText(p.lastUpdated, today, t)}`
                      : `${t('aca.col.updated')}: ${t('aca.never')}`}
                  </Text>
                </Pressable>
              )
            })
          )}
          <UpdatedAt at={data.updatedAt} />
        </View>
      )}
    </Loadable>
  )
}

function PlanDetail({
  plan,
  label,
  teacher,
  today,
  onBack,
}: {
  plan: ApiSyllabusPlan
  label: string
  teacher: string
  today: string
  onBack: () => void
}) {
  const t = useT('principal')
  const c = useT('common')
  const toast = useToast()
  const writeError = useWriteError()
  const mayNudge = useMay('academics.syllabus.nudge')
  const nudge = useNudgeTeacher()
  async function go() {
    try {
      const result = await nudge.mutateAsync(plan.id)
      if (!result.notified) {
        toast.show(
          result.reason === 'no_account'
            ? t('aca.nudgeNoAccount', { teacher })
            : t('aca.nudgeAlready', { teacher, label }),
          'info',
        )
      } else {
        toast.show(`${t('aca.nudged')}\n${t('aca.nudgedDesc', { teacher, label, gap: gapText(plan.gap, t) })}`)
      }
    } catch (error) {
      toast.show(`${t('aca.nudgeFailed')}\n${writeError(error)}`, 'error')
    }
  }
  return (
    <View style={styles.gap}>
      <BackRow onBack={onBack} />
      <Card style={styles.gap}>
        <Text variant="title" accessibilityRole="header">
          {label}
        </Text>
        <Text variant="body" tone="ink2">
          {plan.lastUpdated
            ? t('aca.panel.updated', {
                teacher,
                date: formatDate(parseISODate(plan.lastUpdated)),
                ago: agoText(plan.lastUpdated, today, t),
              })
            : t('aca.panel.never', { teacher })}
        </Text>
        <View style={styles.wrapRow}>
          <Pill label={`${t('aca.col.expected')} ${plan.expectedPct}%`} />
          <Pill label={`${t('aca.col.actual')} ${plan.actualPct}%`} />
          <Pill tone={isBehind(plan.gap) ? 'bad' : plan.gap > 0 ? 'warn' : 'good'} label={gapText(plan.gap, t)} />
        </View>
        {mayNudge ? <Button label={t('aca.nudge')} loading={nudge.isPending} onPress={() => void go()} /> : null}
      </Card>
      <Text variant="heading" accessibilityRole="header">
        {t('native.staff.principal.chapters')}
      </Text>
      {plan.chapters.length === 0 ? (
        <EmptyState title={t('aca.noPlan.title')} description={t('aca.noPlan.desc')} />
      ) : (
        plan.chapters.map((ch) => (
          <View key={ch.id} style={styles.row}>
            <View style={styles.between}>
              <Text variant="body" weight="semibold" style={styles.flex}>{`${ch.position}. ${ch.title}`}</Text>
              <Pill
                tone={ch.status === 'completed' ? 'good' : ch.status === 'in_progress' ? 'warn' : 'neutral'}
                label={t(`chapter.${ch.status}`)}
              />
            </View>
            <Text variant="caption" tone="ink3">
              {`${formatDayMonth(parseISODate(ch.targetStart))} – ${formatDayMonth(parseISODate(ch.targetEnd))} · ${ch.progressPct}%${ch.actualEnd ? ` · ${c('done')} ${formatDayMonth(parseISODate(ch.actualEnd))}` : ''}`}
            </Text>
            {!ch.actualEnd && ch.targetEnd < today && ch.status !== 'completed' ? (
              <Pill tone="bad" label={t('aca.overdue')} />
            ) : null}
          </View>
        ))
      )}
    </View>
  )
}

// ── Exams ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

function ExamsPart() {
  const t = useT('principal')
  const data = usePrincipalExams()
  const exams = data.data?.exams ?? []
  const [openId, setOpenId] = useState<string | null>(null)
  const opened = exams.find((e) => e.id === openId)
  return (
    <Loadable status={data.status} error={data.error} retry={() => void data.refetch()}>
      {data.allowed === false ? (
        <EmptyState title={t('fees.notShown')} description={t('fees.notShownDesc')} />
      ) : opened ? (
        <View style={styles.gap}>
          <BackRow onBack={() => setOpenId(null)} />
          <ExamAnalysisView exam={opened} />
        </View>
      ) : exams.length === 0 ? (
        <EmptyState title={t('aca.exams.emptyTitle')} description={t('aca.exams.emptyDesc')} />
      ) : (
        <View style={styles.gap}>
          {exams.map((e) => (
            <ExamCard key={e.id} exam={e} onOpen={() => setOpenId(e.id)} />
          ))}
          <UpdatedAt at={data.updatedAt} />
        </View>
      )}
    </Loadable>
  )
}

function ExamCard({ exam, onOpen }: { exam: ApiExam; onOpen: () => void }) {
  const t = useT('principal')
  const published = exam.status === 'published'
  const progress = examProgress(exam.papers)
  const dates = exam.papers.map((p) => p.date).sort()
  const range = dates.length
    ? `${formatDayMonth(parseISODate(dates[0]!))} – ${formatDayMonth(parseISODate(dates[dates.length - 1]!))}`
    : ''
  const pill = published ? (
    <Pill
      tone="good"
      label={
        exam.publishedOn
          ? t('aca.exam.publishedOn', { date: formatDayMonth(parseISODate(exam.publishedOn)) })
          : t('aca.exam.published')
      }
    />
  ) : exam.status === 'marks_entry' ? (
    <Pill tone="warn" label={t('aca.exam.marksEntry', { done: progress.done, total: progress.total })} />
  ) : (
    <Pill label={exam.status === 'moderation' ? t('aca.exam.moderation') : t('aca.exam.draft')} />
  )
  const body = (
    <Card style={styles.gap}>
      <Text variant="caption" tone="ink3">{`${exam.term}${range ? ` · ${range}` : ''}`}</Text>
      <Text variant="heading">{exam.name}</Text>
      {pill}
      <Text variant="caption" tone="ink3">
        {published ? t('aca.exam.view') : t('aca.exam.afterPublish')}
      </Text>
    </Card>
  )
  return published ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('native.staff.principal.openExam', { name: exam.name })}
      onPress={onOpen}
      style={styles.target}
    >
      {body}
    </Pressable>
  ) : (
    <View accessible accessibilityLabel={`${exam.name}. ${t('aca.exam.afterPublish')}`}>
      {body}
    </View>
  )
}

function ExamAnalysisView({ exam }: { exam: ApiExam }) {
  const t = useT('principal')
  const c = useT('common')
  const q = useExamAnalysis(exam.id)
  const a = q.data
  const section = (id: string) => a?.refs.sections.find((s) => s.id === id)?.label ?? ''
  const subject = (id: string) => {
    const s = a?.refs.subjects.find((x) => x.id === id)
    return s?.shortName ?? s?.name ?? ''
  }
  return (
    <Loadable status={q.status} error={q.error} retry={() => void q.refetch()}>
      {!a ? null : (
        <View style={styles.gap}>
          <Text variant="title" accessibilityRole="header">
            {exam.name}
          </Text>
          <Text variant="heading" accessibilityRole="header">
            {t('aca.results.classAverages')}
          </Text>
          {a.byClass.length === 0 ? (
            <EmptyState title={t('aca.results.notYetTitle')} description={t('aca.results.notYetDesc')} />
          ) : (
            a.byClass.map((row) => {
              const grade = row.avgPct == null ? null : cbseGrade(row.avgPct)
              return (
                <Card key={row.sectionId} style={styles.gap}>
                  <View style={styles.between}>
                    <Text variant="body" weight="semibold" style={styles.flex}>
                      {`${section(row.sectionId)} · ${c('students', { count: row.students })}`}
                    </Text>
                    <Text variant="body" weight="semibold">
                      {row.avgPct == null ? '—' : `${round1(row.avgPct)}%`}
                    </Text>
                    {grade ? <Pill tone={gradeVariant(grade)} label={grade} /> : null}
                  </View>
                  <Text variant="label">{t('aca.results.top3')}</Text>
                  {row.top.map((s, i) => (
                    <Text key={s.studentId} variant="caption" tone="ink2">
                      {t('native.staff.principal.topLine', { rank: i + 1, name: s.name, pct: round1(s.pct) })}
                    </Text>
                  ))}
                </Card>
              )
            })
          )}
          <Text variant="heading" accessibilityRole="header">
            {t('aca.results.subjectAverages')}
          </Text>
          {a.bySubject.map((s) => (
            <View key={s.subjectId} style={styles.between}>
              <Text variant="body" style={styles.flex}>
                {subject(s.subjectId)}
              </Text>
              <Text variant="body" weight="semibold">
                {s.avgPct == null ? '—' : `${round1(s.avgPct)}%`}
              </Text>
            </View>
          ))}
        </View>
      )}
    </Loadable>
  )
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  target: { minHeight: sizes.control },
  flex: { flex: 1 },
  between: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  wrapRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  row: {
    gap: 4,
    minHeight: sizes.control,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  pressed: { backgroundColor: colors.paper2 },
})
