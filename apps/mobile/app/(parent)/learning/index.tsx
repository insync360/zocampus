// The parent's Learning tab: Homework, Marks and Timetable for the selected child. There is no monthly Reports tab
// (Ruling R1: it has no API yet). A notification or deep link arrives as `tab` (homework | marks | timetable) with
// `hw` (a homework id) or `exam` (an exam id); the tab and the item follow the link.
import { useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { ParentHeader } from '../../../src/components/parent/ParentHeader'
import { HomeworkTab } from '../../../src/components/learning/HomeworkTab'
import { MarksTab } from '../../../src/components/learning/MarksTab'
import { TimetableTab } from '../../../src/components/learning/TimetableTab'
import { Loadable } from '../../../src/components/Loadable'
import { useSelectedChild, useChildren } from '../../../src/data/children'
import { useT } from '../../../src/i18n'
import { EmptyState, Tabs } from '../../../src/ui'
import { PScreen } from '../../../src/ui/parent'

type LearningTab = 'homework' | 'marks' | 'timetable'
const TABS: readonly LearningTab[] = ['homework', 'marks', 'timetable']

/** A route param is a string, or an array when it repeats; anything else is no tab. */
const one = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? undefined : value)
const tabOf = (value: string | string[] | undefined): LearningTab => {
  const v = one(value)
  return TABS.find((t) => t === v) ?? 'homework'
}

export default function ParentLearning() {
  const t = useT('parentLearn')
  const params = useLocalSearchParams<{ tab?: string | string[]; hw?: string | string[]; exam?: string | string[] }>()
  const { status, retry } = useChildren()
  const { child } = useSelectedChild()
  const [tab, setTab] = useState<LearningTab>(tabOf(params.tab))
  // A link that arrives while the tab is open moves it.
  useEffect(() => {
    setTab(tabOf(params.tab))
  }, [params.tab, params.hw, params.exam])

  // A linked homework is opened once: after it has opened (or turned out not to be there), or when the parent switches
  // child, the same ?hw= is ignored, so going back to the list or to another child does not open it again.
  const hw = one(params.hw)
  const [spentHw, setSpentHw] = useState<string | null>(null)
  useEffect(() => {
    if (!hw) setSpentHw(null)
  }, [hw])
  // Set while rendering (not in an effect), so the new child's list never mounts with the old link.
  const childId = child?.id
  const [shownChildId, setShownChildId] = useState(childId)
  if (childId !== shownChildId) {
    setShownChildId(childId)
    if (shownChildId && hw) setSpentHw(hw)
  }
  const openHw = hw && hw !== spentHw ? hw : null

  return (
    <PScreen scroll={false} header={<ParentHeader />}>
      <Loadable status={status} retry={retry}>
        {child ? (
          <View style={styles.body}>
            <Tabs
              active={tab}
              onChange={setTab}
              tabs={TABS.map((key) => ({ key, label: t(`native.learning.tab.${key}`) }))}
            />
            <View style={styles.pane}>
              {tab === 'homework' ? (
                <HomeworkTab key={child.id} child={child} openId={openHw} onLinkHandled={() => hw && setSpentHw(hw)} />
              ) : null}
              {tab === 'marks' ? <MarksTab key={child.id} child={child} examId={one(params.exam)} /> : null}
              {tab === 'timetable' ? <TimetableTab key={child.id} child={child} /> : null}
            </View>
          </View>
        ) : (
          <EmptyState title={t('noChildren.title')} description={t('noChildren.description')} />
        )}
      </Loadable>
    </PScreen>
  )
}

const styles = StyleSheet.create({
  body: { flex: 1, gap: 12 },
  pane: { flex: 1 },
})
