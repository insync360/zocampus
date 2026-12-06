// The principal's Today: a placeholder until lane P1 builds it (it replaces this component). It keeps the title and
// the outbox banner so the screen is never blank.
import { StyleSheet, View } from 'react-native'
import { useT } from '../../i18n'
import { EmptyState, Screen, Text } from '../../ui'
import { OutboxBanner } from '../OutboxBanner'

export function PrincipalToday() {
  const shell = useT('shell')
  const t = useT('teacher')
  return (
    <Screen>
      <View style={styles.body}>
        <Text variant="title" accessibilityRole="header">
          {shell('nav.today')}
        </Text>
        <OutboxBanner />
        <EmptyState title={t('native.staff.comingSoon')} description={t('native.staff.comingSoonBody')} />
      </View>
    </Screen>
  )
}

const styles = StyleSheet.create({ body: { gap: 16 } })
