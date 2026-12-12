// The top of the Learning tab (learning / marks / timetable exports): the common header, the page title under an
// "Academics · Updated 2:03 PM" line, and the segmented Homework / Marks / Timetable tabs. Drawn once above the tab
// body (it does not scroll away, unlike the export) so the header's sheets and the focused tab survive a switch.
import { StyleSheet, View } from 'react-native'
import { formatTime } from '@shared/format'
import { useT } from '../../i18n'
import { pSpace } from '../../parentTheme'
import { PText, SegmentedTabs } from '../../ui/parent'
import { ParentHeader } from './ParentHeader'

export type LearningTab = 'homework' | 'marks' | 'timetable'
export const LEARNING_TABS: readonly LearningTab[] = ['homework', 'marks', 'timetable']

export interface LearningTopProps {
  tab: LearningTab
  onTab: (tab: LearningTab) => void
  /** When the tab's data was fetched (0: not yet). */
  updatedAt: number
  /** "10-A": the timetable's line names the class. */
  sectionLabel: string | null
}

export function LearningTop({ tab, onTab, updatedAt, sectionLabel }: LearningTopProps) {
  const t = useT('parentLearn')
  const auth = useT('auth')
  const eyebrow =
    tab === 'timetable' && sectionLabel
      ? t('native.learning.eyebrowClass', { class: sectionLabel })
      : t('native.learning.eyebrow')
  const line = updatedAt ? `${eyebrow} · ${auth('app.updatedAt', { time: formatTime(new Date(updatedAt)) })}` : eyebrow
  const title = tab === 'homework' ? t('title') : t(`native.learning.tab.${tab}`)
  return (
    <View style={styles.top}>
      <ParentHeader />
      <View style={styles.title}>
        <PText variant="label" tone="variant">
          {line}
        </PText>
        <PText variant="display" accessibilityRole="header">
          {title}
        </PText>
      </View>
      <SegmentedTabs
        active={tab}
        onChange={onTab}
        accessibilityLabel={t('title')}
        tabs={LEARNING_TABS.map((key) => ({ key, label: t(`native.learning.tab.${key}`) }))}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  top: { gap: pSpace.lg, paddingHorizontal: pSpace.page, paddingTop: pSpace.sm, paddingBottom: pSpace.md },
  title: { gap: pSpace.xs, paddingTop: pSpace.xs },
})
