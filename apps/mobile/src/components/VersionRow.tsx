// The app version line on More (parents) and Me (staff). In staging builds only, five long-presses on it trigger a
// Crashlytics test crash, so the owner can check that crash reports reach the staging Firebase project. Production
// builds render plain text: there is nothing to press.
import Constants from 'expo-constants'
import { useRef } from 'react'
import { Pressable, StyleSheet } from 'react-native'
import { config, type Variant } from '../config'
import { useT } from '../i18n'
import { triggerTestCrash } from '../reporting'
import { sizes } from '../theme'
import { Text } from '../ui'

const PRESSES_TO_CRASH = 5

export function VersionRow({ variant = config.variant }: { variant?: Variant }) {
  const shell = useT('shell')
  const presses = useRef(0)
  const version = `${Constants.expoConfig?.version ?? config.versionCode}${variant === 'staging' ? ' (staging)' : ''}`
  const label = shell('native.more.version', { version })
  const text = (
    <Text variant="caption" tone="ink3">
      {label}
    </Text>
  )
  if (variant !== 'staging') return text
  return (
    <Pressable
      testID="version-test-crash"
      accessibilityRole="text"
      accessibilityLabel={label}
      delayLongPress={600}
      style={styles.target}
      onLongPress={() => {
        presses.current += 1
        if (presses.current >= PRESSES_TO_CRASH) {
          presses.current = 0
          triggerTestCrash()
        }
      }}
    >
      {text}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  target: { minHeight: sizes.control, justifyContent: 'center' },
})
