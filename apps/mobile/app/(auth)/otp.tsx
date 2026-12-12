import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { OTP_RESEND_SECONDS } from '@shared/auth'
import { publicApi } from '../../src/api/client'
import { authErrorMessage } from '../../src/errors'
import { useT } from '../../src/i18n'
import { completeSignIn } from '../../src/session'
import { pSpace } from '../../src/parentTheme'
import { useToast } from '../../src/ui'
import { GlassCard, PButton, PScreen, PText, PTextField } from '../../src/ui/parent'

export default function Otp() {
  const t = useT('auth')
  const toast = useToast()
  const { phone = '' } = useLocalSearchParams<{ phone?: string }>()
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [wait, setWait] = useState(OTP_RESEND_SECONDS)

  // "Resend code" unlocks after OTP_RESEND_SECONDS (counted on screen, not compared with the phone's clock).
  useEffect(() => {
    if (wait <= 0) return undefined
    const timer = setTimeout(() => setWait((s) => s - 1), 1000)
    return () => clearTimeout(timer)
  }, [wait])

  async function verify() {
    if (!/^\d{6}$/.test(code)) return setError(t('error.code'))
    setBusy(true)
    setError(null)
    try {
      const body = await publicApi.post('/v1/auth/app/otp/verify', { phone, code })
      router.replace(await completeSignIn(body))
    } catch (e) {
      setError(authErrorMessage(t, e, t('error.code')))
    } finally {
      setBusy(false)
    }
  }

  async function resend() {
    setError(null)
    try {
      await publicApi.post('/v1/auth/app/otp/request', { phone })
      setWait(OTP_RESEND_SECONDS)
      toast.show(t('parent.codeResent'))
    } catch (e) {
      setError(authErrorMessage(t, e))
    }
  }

  return (
    <PScreen keyboardAware>
      <View style={styles.greeting}>
        <PText variant="display" accessibilityRole="header">
          {t('app.otp.title')}
        </PText>
        <PText variant="bodyLg" tone="variant">
          {t('parent.codeSent', { phone })}
        </PText>
      </View>
      <GlassCard style={styles.form}>
        <PTextField
          label={t('parent.codeLabel')}
          value={code}
          onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 6))}
          keyboardType="number-pad"
          autoComplete="one-time-code"
          textContentType="oneTimeCode"
          maxLength={6}
          autoFocus
          error={error}
          onSubmitEditing={() => void verify()}
        />
        <View style={styles.buttons}>
          <PButton label={t('parent.verify')} loading={busy} onPress={() => void verify()} />
          {wait > 0 ? (
            <PText variant="bodySm" tone="variant" accessibilityLiveRegion="polite" style={styles.wait}>
              {t('parent.resendIn', { seconds: wait })}
            </PText>
          ) : (
            <PButton tone="secondary" label={t('parent.resend')} onPress={() => void resend()} />
          )}
          <PButton tone="secondary" label={t('parent.changeNumber')} onPress={() => router.back()} />
        </View>
      </GlassCard>
    </PScreen>
  )
}

const styles = StyleSheet.create({
  greeting: { gap: pSpace.sm, paddingTop: pSpace.xl },
  form: { gap: pSpace.lg },
  buttons: { gap: pSpace.sm, paddingTop: pSpace.xs },
  wait: { textAlign: 'center', paddingVertical: pSpace.sm },
})
