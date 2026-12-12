import { formatTime } from '@shared/format'
import { useT } from '../../i18n'
import { PText } from '../../ui/parent'

/**
 * "Updated 10:42 AM" in the parent look (body-sm, on-surface-variant, as the attendance export's month card): when the
 * data on screen was fetched, so a parent reading the saved copy offline knows how old it is. Nothing before the first
 * answer (`at` 0). The staff screens keep the shared UpdatedAt.
 */
export function PUpdatedAt({ at }: { at: number }) {
  const t = useT('auth')
  if (!at) return null
  return (
    <PText variant="bodySm" tone="variant" tabular>
      {t('app.updatedAt', { time: formatTime(new Date(at)) })}
    </PText>
  )
}
