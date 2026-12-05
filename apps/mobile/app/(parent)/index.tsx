import { ActivityIndicator, StyleSheet, View } from 'react-native'
import { ChildSwitcher } from '../../src/components/ChildSwitcher'
import { useMe } from '../../src/data/me'
import { useT } from '../../src/i18n'
import { colors } from '../../src/theme'
import { Button, Card, EmptyState, Screen, Text } from '../../src/ui'

/** Placeholder until the Home lane fills this tab: the greeting, the child switcher and "Coming soon". */
export default function ParentHome() {
  const t = useT('auth')
  const me = useMe()
  return (
    <Screen>
      <View style={styles.header}>
        {me.data ? (
          <Text variant="title" accessibilityRole="header" style={styles.title}>
            {t('app.home.hello', { name: me.data.user.name })}
          </Text>
        ) : me.isError ? null : (
          <ActivityIndicator color={colors.brand} accessibilityLabel={t('loading')} />
        )}
        <ChildSwitcher />
      </View>
      {me.isError && !me.data ? (
        <Card style={{ gap: 12 }}>
          <Text variant="body" tone="bad">
            {t('app.home.loadFailed')}
          </Text>
          <Button tone="secondary" label={t('app.retry')} onPress={() => void me.refetch()} />
        </Card>
      ) : null}
      <EmptyState title={t('app.home.comingSoon')} description={t('app.home.comingSoonBody')} />
    </Screen>
  )
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { flexShrink: 1 },
})
