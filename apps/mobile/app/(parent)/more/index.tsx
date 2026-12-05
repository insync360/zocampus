import { useState } from 'react'
import { View } from 'react-native'
import { LanguageSwitch } from '../../../src/components/LanguageSwitch'
import { useT } from '../../../src/i18n'
import { signOut } from '../../../src/session'
import { usePrefs } from '../../../src/store/prefs'
import { Button, Screen, Text, useToast } from '../../../src/ui'

/** More: the school, language and sign-out. The privacy lane adds Privacy here. */
export default function ParentMore() {
  const shell = useT('shell')
  const t = useT('auth')
  const toast = useToast()
  const school = usePrefs((s) => s.school)
  const [leaving, setLeaving] = useState(false)

  async function leave() {
    setLeaving(true)
    try {
      await signOut()
      toast.show(t('app.signedOut'))
    } finally {
      setLeaving(false)
    }
  }

  return (
    <Screen>
      <Text variant="title" accessibilityRole="header">
        {shell('nav.more')}
      </Text>
      {school ? (
        <Text variant="label" tone="ink3">
          {school.name}
        </Text>
      ) : null}
      <View style={{ gap: 8 }}>
        <Text variant="label">{t('app.language')}</Text>
        <LanguageSwitch />
      </View>
      <Button tone="secondary" label={t('app.signOut')} loading={leaving} onPress={() => void leave()} />
    </Screen>
  )
}
