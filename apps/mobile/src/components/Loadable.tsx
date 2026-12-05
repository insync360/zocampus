import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { ApiError } from '@shared/api/client'
import { useT } from '../i18n'
import { colors, radii } from '../theme'
import { Button, Card, Text } from '../ui'

/** A query's state: TanStack's names ('pending', 'success') and useChildren's ('loading', 'ready') both fit. */
export type LoadStatus = 'loading' | 'pending' | 'ready' | 'success' | 'error'

export interface LoadableProps {
  status: LoadStatus
  error?: unknown
  retry: () => void
  children: ReactNode
}

/** The loading skeleton, the error with "Try again", or the content. */
export function Loadable({ status, error, retry, children }: LoadableProps) {
  const t = useT('auth')
  const common = useT('common')
  if (status === 'loading' || status === 'pending') {
    return (
      <View style={styles.skeleton} accessible accessibilityLabel={t('loading')} accessibilityRole="progressbar">
        <View style={[styles.bar, { width: '60%' }]} />
        <View style={styles.block} />
        <View style={styles.block} />
      </View>
    )
  }
  if (status === 'error') {
    const offline = error instanceof ApiError && (error.code === 'network_error' || error.code === 'timeout')
    return (
      <Card style={styles.error}>
        <Text variant="body" tone="bad">
          {t(offline ? 'error.network' : 'error.generic')}
        </Text>
        <Button tone="secondary" label={common('retry')} onPress={retry} />
      </Card>
    )
  }
  return <>{children}</>
}

const styles = StyleSheet.create({
  skeleton: { gap: 12 },
  bar: { height: 20, borderRadius: radii.control, backgroundColor: colors.line },
  block: { height: 88, borderRadius: radii.card, backgroundColor: colors.line },
  error: { gap: 12 },
})
