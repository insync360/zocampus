import { useState } from 'react'
import { Pressable, StyleSheet, Switch, View } from 'react-native'
import { useT } from '../i18n'
import { colors, sizes } from '../theme'
import { Text, useToast } from '../ui'
import { useLock } from './lockStore'
import { useBiometricsAvailable } from './useAppLock'

/** The "Unlock with fingerprint" row on More (parents) and Me (staff). Hidden when the phone can't do it. */
export function LockSetting() {
  const t = useT('shell')
  const toast = useToast()
  const available = useBiometricsAvailable()
  const enabled = useLock((s) => s.enabled)
  const [busy, setBusy] = useState(false)
  if (!available && !enabled) return null

  async function toggle() {
    if (busy) return
    if (enabled) {
      useLock.getState().disable()
      return
    }
    setBusy(true)
    try {
      if (!(await useLock.getState().enable())) toast.show(t('native.lock.notOn'), 'error')
    } finally {
      setBusy(false)
    }
  }

  const label = t('native.lock.setting')
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityHint={t('native.lock.settingHint')}
      accessibilityState={{ checked: enabled, busy }}
      onPress={() => void toggle()}
      style={styles.row}
    >
      <View style={styles.text}>
        <Text variant="body" weight="semibold">
          {label}
        </Text>
        <Text variant="caption" tone="ink3">
          {t('native.lock.settingHint')}
        </Text>
      </View>
      <Switch
        value={enabled}
        disabled={busy}
        onValueChange={() => void toggle()}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
        trackColor={{ true: colors.brand }}
      />
    </Pressable>
  )
}

const styles = StyleSheet.create({
  row: { minHeight: sizes.control + 8, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
  text: { flex: 1, gap: 2 },
})
