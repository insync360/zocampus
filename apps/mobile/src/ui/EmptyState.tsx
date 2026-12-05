import { StyleSheet, View } from 'react-native'
import { Button } from './Button'
import { Text } from './Text'

export interface EmptyStateProps {
  title: string
  description?: string
  /** Empty states say what to do next, so the action is the point. */
  action?: { label: string; onPress: () => void }
}

export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <View style={styles.wrap} accessible={false}>
      <Text variant="heading" accessibilityRole="header" style={styles.center}>
        {title}
      </Text>
      {description ? (
        <Text variant="body" tone="ink2" style={styles.center}>
          {description}
        </Text>
      ) : null}
      {action ? (
        <View style={styles.action}>
          <Button label={action.label} onPress={action.onPress} />
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: 8, padding: 32 },
  center: { textAlign: 'center' },
  action: { alignSelf: 'stretch', marginTop: 8 },
})
