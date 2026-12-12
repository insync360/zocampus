// The parent's Learning tab: Homework, Marks and Timetable for the selected child. There is no monthly Reports tab
// (Ruling R1: it has no API yet). A notification or deep link arrives as `tab` (homework | marks | timetable) with
// `hw` (a homework id) or `exam` (an exam id); the tab and the item follow the link.
import { useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { ScrollView, StyleSheet, View, type ScrollViewInstance } from 'react-native'
import { LearningEmpty, LearningFrame, useLearningContent } from '../../../src/components/parent/learningLayout'
import { LEARNING_TABS, LearningTop, type LearningTab } from '../../../src/components/parent/learningTop'
import { HomeworkTab } from '../../../src/components/learning/HomeworkTab'
import { MarksTab } from '../../../src/components/learning/MarksTab'
import { TimetableTab } from '../../../src/components/learning/TimetableTab'
import { Loadable } from '../../../src/components/Loadable'
import { useSelectedChild, useChildren } from '../../../src/data/children'
import { useT } from '../../../src/i18n'
import { useScrollTopOnBlur } from '../../../src/ui/parent/useScrollTopOnBlur'

/** A route param is a string, or an array when it repeats; anything else is no tab. */
const one = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? undefined : value)
const tabOf = (value: string | string[] | undefined): LearningTab => {
  const v = one(value)
  return LEARNING_TABS.find((t) => t === v) ?? 'homework'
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

  // When the tab's data was fetched, for the line over the title. Each tab reports its own query's time.
  // (A new tab or child reports on mount, 0 while it loads, so no reset is needed here.)
  const [updatedAt, setUpdatedAt] = useState(0)
  const content = useLearningContent()
  const scrollRef = useScrollTopOnBlur<ScrollViewInstance>()

  // The header, title and tabs are drawn once, above the tab body, and stay mounted across tabs, children and loading,
  // so an open sheet in the header (apply leave, child picker) or TalkBack's focus on a tab is never torn down.
  return (
    <LearningFrame>
      <LearningTop tab={tab} onTab={setTab} updatedAt={updatedAt} sectionLabel={child?.sectionLabel ?? null} />
      <View style={styles.body}>
        {!child || status !== 'ready' ? (
          <ScrollView ref={scrollRef} contentContainerStyle={content}>
            <Loadable status={status} retry={retry}>
              {child ? null : <LearningEmpty title={t('noChildren.title')} description={t('noChildren.description')} />}
            </Loadable>
          </ScrollView>
        ) : tab === 'homework' ? (
          <HomeworkTab
            key={child.id}
            child={child}
            onUpdatedAt={setUpdatedAt}
            openId={openHw}
            onLinkHandled={() => hw && setSpentHw(hw)}
          />
        ) : tab === 'marks' ? (
          <MarksTab key={child.id} child={child} onUpdatedAt={setUpdatedAt} examId={one(params.exam)} />
        ) : (
          <TimetableTab key={child.id} child={child} onUpdatedAt={setUpdatedAt} />
        )}
      </View>
    </LearningFrame>
  )
}

const styles = StyleSheet.create({
  body: { flex: 1 },
})
