import { useState } from 'react'
import { View } from 'react-native'
import { useT } from '../../i18n'
import { LockSetting } from '../../lock/LockSetting'
import { signOut } from '../../session'
import { Button, Text, useToast } from '../../ui'
import { LanguageSwitch } from '../LanguageSwitch'
import { VersionRow } from '../VersionRow'

/** The language switch and Sign out: reachable from Me for every staff role. */
export function AccountControls() {
  const t = useT('auth')
  const toast = useToast()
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
    <View style={{ gap: 12 }}>
      <View style={{ gap: 8 }}>
        <Text variant="label">{t('app.language')}</Text>
        <LanguageSwitch />
      </View>
      <LockSetting />
      <VersionRow />
      <Button tone="secondary" label={t('app.signOut')} loading={leaving} onPress={() => void leave()} />
    </View>
  )
}
