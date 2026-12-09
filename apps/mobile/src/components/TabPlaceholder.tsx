import { View, StyleSheet } from 'react-native'
import { useT } from '../i18n'
import { EmptyState, Screen, Text } from '../ui'
import { ChildSwitcher } from './ChildSwitcher'

/**
 * A parent tab before its lane fills it: the tab's title, the child switcher, and "Coming soon". Each tab's lane
 * replaces its own route file; nothing else imports this.
 */
export function TabPlaceholder({
  titleKey,
}: {
  titleKey: 'nav.attendance' | 'nav.fees' | 'nav.inbox' | 'nav.learning'
}) {
  const shell = useT('shell')
  const t = useT('auth')
  return (
    <Screen>
      <View style={styles.header}>
        <Text variant="title" accessibilityRole="header" style={styles.title}>
          {shell(titleKey)}
        </Text>
        <ChildSwitcher />
      </View>
      <EmptyState title={t('app.home.comingSoon')} description={t('app.home.comingSoonBody')} />
    </Screen>
  )
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { flexShrink: 1 },
})
