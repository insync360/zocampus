import { StyleSheet, View } from 'react-native'
import { useT } from '../i18n'
import { EmptyState, Screen, Text } from '../ui'
import { OutboxBanner } from './OutboxBanner'

export type StaffTabTitleKey =
  | 'nav.today'
  | 'nav.attendance'
  | 'nav.class'
  | 'nav.marks'
  | 'nav.students'
  | 'nav.academics'
  | 'nav.people'
  | 'nav.money'

/**
 * A staff tab before its lane fills it: the tab's title, the offline outbox's banner while anything waits, and
 * "Coming soon". Each tab's lane replaces its own route file.
 */
export function StaffTabPlaceholder({ titleKey }: { titleKey: StaffTabTitleKey }) {
  const shell = useT('shell')
  const t = useT('teacher')
  return (
    <Screen>
      <View style={styles.body}>
        <Text variant="title" accessibilityRole="header">
          {shell(titleKey)}
        </Text>
        <OutboxBanner />
        <EmptyState title={t('native.staff.comingSoon')} description={t('native.staff.comingSoonBody')} />
      </View>
    </Screen>
  )
}

const styles = StyleSheet.create({ body: { gap: 16 } })
