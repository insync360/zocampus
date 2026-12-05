import { router, useLocalSearchParams } from 'expo-router'
import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { OTP_RESEND_SECONDS } from '@shared/auth'
import { publicApi } from '../../src/api/client'
import { authErrorMessage } from '../../src/errors'
import { useT } from '../../src/i18n'
import { completeSignIn } from '../../src/session'
import { Button, Card, Screen, Text, TextField, useToast } from '../../src/ui'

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
    <Screen>
      <View style={{ gap: 4 }}>
        <Text variant="title" accessibilityRole="header">
          {t('app.otp.title')}
        </Text>
        <Text variant="body" tone="ink2">
          {t('parent.codeSent', { phone })}
        </Text>
      </View>
      <Card style={{ gap: 16 }}>
        <TextField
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
        <Button label={t('parent.verify')} loading={busy} onPress={() => void verify()} />
        {wait > 0 ? (
          <Text variant="caption" tone="ink3" accessibilityLiveRegion="polite">
            {t('parent.resendIn', { seconds: wait })}
          </Text>
        ) : (
          <Button tone="secondary" label={t('parent.resend')} onPress={() => void resend()} />
        )}
        <Button tone="secondary" label={t('parent.changeNumber')} onPress={() => router.back()} />
      </Card>
    </Screen>
  )
}
