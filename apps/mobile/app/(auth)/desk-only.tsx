import { router } from 'expo-router'
import { Linking } from 'react-native'
import { useT } from '../../src/i18n'
import { schoolWebAddress } from '../../src/session'
import { usePrefs } from '../../src/store/prefs'
import { Button, Card, Screen, Text } from '../../src/ui'

// A person whose only roles here are office roles (admin, accountant, front office, counsellor): the app has no
// screens for them, and an app session never carries those roles. They use the school's web address.
export default function DeskOnly() {
  const t = useT('auth')
  const school = usePrefs((s) => s.school)
  const address = school ? schoolWebAddress(school.subdomain) : 'https://zocampus.in' // i18n-ignore: an address
  return (
    <Screen>
      <Text variant="title" accessibilityRole="header">
        {t('app.desk.title')}
      </Text>
      <Card style={{ gap: 12 }}>
        <Text variant="body" tone="ink2">
          {t('app.desk.body', { school: school?.name ?? '' })}
        </Text>
        <Text variant="heading" selectable>
          {address}
        </Text>
        <Button label={t('app.desk.open')} onPress={() => void Linking.openURL(address)} />
      </Card>
      <Button tone="secondary" label={t('backToSignIn')} onPress={() => router.replace('/sign-in')} />
    </Screen>
  )
}
