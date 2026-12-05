import { Linking } from 'react-native'
import { config } from '../src/config'
import { useT } from '../src/i18n'
import { EmptyState, Screen } from '../src/ui'

/** The Play Store listing of this build's package (the staging build updates the staging listing). */
export function storeUrl(packageId: string): string {
  return `https://play.google.com/store/apps/details?id=${packageId}`
}

export default function UpdateRequired() {
  const t = useT('auth')
  return (
    <Screen>
      <EmptyState
        title={t('app.update.title')}
        description={t('app.update.body')}
        action={{
          label: t('app.update.action'),
          onPress: () => void Linking.openURL(storeUrl(config.packageId)),
        }}
      />
    </Screen>
  )
}
