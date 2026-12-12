import { StyleSheet, View } from 'react-native'
import { pSpace } from '../../parentTheme'
import { PButton, PText } from '../../ui/parent'

export interface PEmptyStateProps {
  title: string
  description?: string
  /** Empty states say what to do next, so the action is the point. */
  action?: { label: string; onPress: () => void }
}

/** The kit's EmptyState in the parent look: a title-lg header, body-md in on-surface-variant, a pill action. */
export function PEmptyState({ title, description, action }: PEmptyStateProps) {
  return (
    <View style={styles.wrap} accessible={false}>
      <PText variant="titleLg" accessibilityRole="header" style={styles.center}>
        {title}
      </PText>
      {description ? (
        <PText variant="body" tone="variant" style={styles.center}>
          {description}
        </PText>
      ) : null}
      {action ? (
        <View style={styles.action}>
          <PButton label={action.label} onPress={action.onPress} />
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center', gap: pSpace.sm, paddingVertical: pSpace.lg },
  center: { textAlign: 'center' },
  action: { alignSelf: 'stretch', marginTop: pSpace.sm },
})
