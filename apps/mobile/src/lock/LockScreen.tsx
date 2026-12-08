import { Lock } from 'lucide-react-native'
import { useState } from 'react'
import { View } from 'react-native'
import { useT } from '../i18n'
import { signOut } from '../session'
import { colors } from '../theme'
import { Button, Screen, Text } from '../ui'

/** Shown over everything while the app is locked. Unlock asks the phone again; Sign out is the normal sign-out. */
export function LockScreen({
  failed,
  onUnlock,
  onSigningOut,
  onSignedOut,
  onSignOutFailed,
}: {
  failed: boolean
  onUnlock: () => void
  onSigningOut?: () => void
  onSignedOut?: () => void
  onSignOutFailed?: () => void
}) {
  const t = useT('shell')
  const auth = useT('auth')
  const [leaving, setLeaving] = useState(false)
  async function leave() {
    setLeaving(true)
    onSigningOut?.()
    try {
      await signOut()
      onSignedOut?.()
    } catch {
      onSignOutFailed?.() // the session is still there: the lock screen works as before
    } finally {
      setLeaving(false)
    }
  }
  return (
    <Screen scroll={false}>
      <View style={{ flex: 1, justifyContent: 'center', gap: 16 }}>
        <Lock color={colors.ink3} size={40} accessibilityElementsHidden importantForAccessibility="no" />
        <Text variant="title" accessibilityRole="header">
          {t('native.lock.title')}
        </Text>
        <Text variant="body" tone="ink2">
          {t('native.lock.hint')}
        </Text>
        <Button label={failed ? t('native.lock.tryAgain') : t('native.lock.unlock')} onPress={onUnlock} />
        <Button tone="secondary" label={auth('app.signOut')} loading={leaving} onPress={() => void leave()} />
      </View>
    </Screen>
  )
}
