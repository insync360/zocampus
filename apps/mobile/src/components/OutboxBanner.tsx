// "N waiting to send": the staff app's offline outbox (src/data/staff/outbox.ts) while anything waits, with a way to
// try now; above it, what the outbox couldn't send in the background (src/components/staff/outboxReports.tsx).
import { StyleSheet, View } from 'react-native'
import { useOutbox } from '../data/staff/outbox'
import { OutboxReports } from './staff/outboxReports'
import { useT } from '../i18n'
import { colors, radii } from '../theme'
import { Button, Text } from '../ui'

export function OutboxBanner() {
  const t = useT('teacher')
  const { pending, flushNow } = useOutbox()
  if (!pending.length) return <OutboxReports />
  return (
    <>
      <OutboxReports />
      <View style={styles.banner} accessibilityRole="summary" accessibilityLiveRegion="polite">
        <View style={styles.text}>
          <Text variant="body" weight="semibold">
            {t('native.staff.outbox.waiting', { count: pending.length })}
          </Text>
          <Text variant="caption" tone="ink2">
            {t('native.staff.outbox.waitingDesc')}
          </Text>
        </View>
        <Button
          label={t('native.staff.outbox.sendNow')}
          tone="secondary"
          onPress={() => void flushNow().catch(() => undefined)}
        />
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.warn,
    backgroundColor: colors.paper,
  },
  text: { flex: 1, gap: 2 },
})
