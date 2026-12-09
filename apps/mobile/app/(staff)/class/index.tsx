// The teacher's Class tab: pick a class and subject, then its Syllabus (progress in steps of 5) or its Homework (and
// Post homework). A notification or link arrives as `section`, `subject` (the API's ids) and `tab`; `compose=1` opens
// Post homework.
import { useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { ClassHomework } from '../../../src/components/staff/ClassHomework'
import { ClassSyllabus } from '../../../src/components/staff/ClassSyllabus'
import { HomeworkComposer } from '../../../src/components/staff/HomeworkComposer'
import { Loadable } from '../../../src/components/Loadable'
import { OutboxBanner } from '../../../src/components/OutboxBanner'
import { UpdatedAt } from '../../../src/components/UpdatedAt'
import { useMyClasses, useSectionHomework, useSyllabusPlans, type ClassSubject } from '../../../src/data/staff/class'
import { useT } from '../../../src/i18n'
import { colors, radii, sizes } from '../../../src/theme'
import { EmptyState, Screen, Tabs, Text, useRoleAccent } from '../../../src/ui'

type ClassTab = 'syllabus' | 'homework'
const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? undefined : v)
const tabOf = (v: string | string[] | undefined): ClassTab => (one(v) === 'homework' ? 'homework' : 'syllabus')

export default function StaffClass() {
  const shell = useT('shell')
  const t = useT('teacher')
  const c = useT('common')
  const params = useLocalSearchParams<{
    section?: string | string[]
    subject?: string | string[]
    tab?: string | string[]
    compose?: string | string[]
  }>()
  const classes = useMyClasses()
  const plans = useSyllabusPlans()
  const [tab, setTab] = useState<ClassTab>(tabOf(params.tab))
  const [picked, setPicked] = useState<{ sectionId?: string; subjectId?: string }>({
    sectionId: one(params.section),
    subjectId: one(params.subject),
  })
  const [composing, setComposing] = useState(one(params.compose) === '1')

  // A link that arrives while the tab is open moves it.
  useEffect(() => {
    setTab(tabOf(params.tab))
    setPicked({ sectionId: one(params.section), subjectId: one(params.subject) })
    if (one(params.compose) === '1') setComposing(true)
  }, [params.tab, params.section, params.subject, params.compose])

  const options = classes.data ?? []
  const current: ClassSubject | undefined =
    options.find((o) => o.sectionId === picked.sectionId && (!picked.subjectId || o.subjectId === picked.subjectId)) ??
    // An unknown subject on a section she teaches opens that section's first subject.
    options.find((o) => o.sectionId === picked.sectionId) ??
    options[0]
  const homework = useSectionHomework(current?.sectionId)
  const label = current ? `${current.sectionLabel} ${current.subjectShort}` : ''

  const status =
    classes.status === 'error' || plans.status === 'error'
      ? 'error'
      : classes.isPending || plans.isPending
        ? 'pending'
        : 'success'
  const retry = () => {
    void classes.refetch()
    void plans.refetch()
  }

  return (
    <Screen scroll={false}>
      <Text variant="title" accessibilityRole="header">
        {shell('nav.class')}
      </Text>
      <OutboxBanner />
      <Loadable status={status} error={classes.error ?? plans.error} retry={retry}>
        {!current ? (
          <EmptyState title={t('class.emptyTitle')} description={t('class.emptyDesc')} />
        ) : (
          <View style={styles.body}>
            <ClassPicker
              options={options}
              current={current}
              onPick={(c) => setPicked({ sectionId: c.sectionId, subjectId: c.subjectId })}
            />
            <Text variant="caption" tone="ink3">
              {current.subjectName}
              {current.isClassTeacher ? ` · ${t('class.youAreClassTeacher')}` : ''}
            </Text>
            <Tabs
              active={tab}
              onChange={setTab}
              tabs={[
                { key: 'syllabus', label: c('syllabus') },
                {
                  key: 'homework',
                  label: c('homework'),
                  count: homework.data?.filter((h) => h.subjectId === current.subjectId).length,
                },
              ]}
            />
            <ScrollView contentContainerStyle={styles.pane} keyboardShouldPersistTaps="handled">
              {tab === 'syllabus' ? (
                <ClassSyllabus
                  key={`${current.sectionId}|${current.subjectId}`}
                  plan={plans.data?.plans.find(
                    (p) => p.sectionId === current.sectionId && p.subjectId === current.subjectId,
                  )}
                  label={label}
                  days={{ today: plans.data?.today ?? '' }}
                />
              ) : (
                <Loadable status={homework.status} error={homework.error} retry={() => void homework.refetch()}>
                  <ClassHomework
                    homework={(homework.data ?? []).filter((h) => h.subjectId === current.subjectId)}
                    label={label}
                    sectionLabel={current.sectionLabel}
                    onPost={() => setComposing(true)}
                  />
                </Loadable>
              )}
              <UpdatedAt at={tab === 'syllabus' ? plans.dataUpdatedAt : homework.dataUpdatedAt} />
            </ScrollView>
            {plans.data ? (
              <HomeworkComposer
                visible={composing}
                onClose={() => setComposing(false)}
                subjects={options.filter((o) => o.sectionId === current.sectionId)}
                current={current}
                today={plans.data.today}
                onPosted={(subjectId) => {
                  setPicked({ sectionId: current.sectionId, subjectId })
                  setTab('homework')
                }}
              />
            ) : null}
          </View>
        )}
      </Loadable>
    </Screen>
  )
}

function ClassPicker({
  options,
  current,
  onPick,
}: {
  options: ClassSubject[]
  current: ClassSubject
  onPick: (c: ClassSubject) => void
}) {
  const t = useT('teacher')
  const accent = useRoleAccent()
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityLabel={t('native.staff.class.pick')}
      contentContainerStyle={styles.chips}
    >
      {options.map((o) => {
        const selected = o.sectionId === current.sectionId && o.subjectId === current.subjectId
        const name = `${o.sectionLabel} ${o.subjectShort}`
        return (
          <Pressable
            key={`${o.sectionId}|${o.subjectId}`}
            accessibilityRole="button"
            accessibilityLabel={name}
            accessibilityState={{ selected }}
            onPress={() => onPick(o)}
            style={[styles.chip, selected && { borderColor: accent, backgroundColor: colors.paper }]}
          >
            <Text variant="label" tone={selected ? 'accent' : 'ink2'} accent={accent}>
              {name}
            </Text>
          </Pressable>
        )
      })}
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  body: { flex: 1, gap: 10 },
  pane: { gap: 12, paddingBottom: 24 },
  chips: { gap: 8 },
  chip: {
    minHeight: sizes.control,
    justifyContent: 'center',
    paddingHorizontal: 14,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.line,
  },
})
