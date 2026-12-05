import { formatTime } from '@shared/format'
import { useT } from '../i18n'
import { Text } from '../ui'

/**
 * "Updated 10:42 AM": when the data on screen was fetched (a query's `dataUpdatedAt`). Shown so a parent reading the
 * saved copy offline knows how old it is. Nothing before the first answer (`at` 0).
 */
export function UpdatedAt({ at }: { at: number }) {
  const t = useT('auth')
  if (!at) return null
  return (
    <Text variant="caption" tone="ink3">
      {t('app.updatedAt', { time: formatTime(new Date(at)) })}
    </Text>
  )
}
