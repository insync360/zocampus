import { Link } from 'expo-router'
import { formatINR } from '@shared/format'
import { config } from '../src/config'
import { colors } from '../src/theme'
import { Card, Screen, Text } from '../src/ui'

// Phase 0 foundation screen. The rupee line proves @shared/ resolves through Metro (Indian lakh grouping).
export default function Index() {
  return (
    <Screen>
      <Text variant="title" accessibilityRole="header">
        ZoCampus
      </Text>
      <Card>
        <Text variant="caption" tone="ink3">
          Outstanding fees (shared/format)
        </Text>
        <Text variant="display" testID="shared-smoke">
          {formatINR(620000)}
        </Text>
      </Card>
      <Text variant="caption" tone="ink3">
        {config.variant} · {config.apiBase}
      </Text>
      {__DEV__ ? (
        <Link href="/kit">
          <Text variant="label" tone="accent" accent={colors.brand}>
            Open the component kit
          </Text>
        </Link>
      ) : null}
    </Screen>
  )
}
