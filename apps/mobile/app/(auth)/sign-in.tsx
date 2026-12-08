import { Redirect, router } from 'expo-router'
import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { ApiError } from '@shared/api/client'
import { publicApi } from '../../src/api/client'
import { LanguageSwitch } from '../../src/components/LanguageSwitch'
import { authErrorMessage } from '../../src/errors'
import { useT } from '../../src/i18n'
import { changeSchool, completeSignIn } from '../../src/session'
import { usePrefs } from '../../src/store/prefs'
import { sizes } from '../../src/theme'
import { Button, Card, Screen, Text, TextField } from '../../src/ui'

type Mode = 'choose' | 'parent' | 'staff'

/** At least 10 digits (the server normalises +91, spaces and dashes, and has the last word). */
export const looksLikePhone = (v: string) => v.replace(/\D/g, '').length >= 10

export default function SignIn() {
  const t = useT('auth')
  const school = usePrefs((s) => s.school)
  const [mode, setMode] = useState<Mode>('choose')
  const [phone, setPhone] = useState('')
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (!school) return <Redirect href="/school" />

  function switchMode(next: Mode) {
    setError(null)
    setMode(next)
  }

  async function sendCode() {
    if (!looksLikePhone(phone)) return setError(t('error.phone'))
    setBusy(true)
    setError(null)
    try {
      await publicApi.post('/v1/auth/app/otp/request', { phone: phone.trim() })
      router.push({ pathname: '/otp', params: { phone: phone.trim() } })
    } catch (e) {
      setError(authErrorMessage(t, e, t('error.phone')))
    } finally {
      setBusy(false)
    }
  }

  async function staffSignIn() {
    if (identifier.trim().length < 3 || !password) return setError(t('error.required'))
    setBusy(true)
    setError(null)
    try {
      const body = await publicApi.post('/v1/auth/app/password/sign-in', { identifier: identifier.trim(), password })
      router.replace(await completeSignIn(body))
    } catch (e) {
      if (e instanceof ApiError && e.code === 'desk_role_only') {
        router.replace('/desk-only')
        return
      }
      setError(authErrorMessage(t, e, t('error.invalid_credentials')))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Screen>
      <LanguageSwitch />
      <View style={{ gap: 4 }}>
        <Text variant="title" accessibilityRole="header">
          {t('toSchool', { school: school.name })}
        </Text>
        <Pressable
          accessibilityRole="button"
          style={{ minHeight: sizes.control, justifyContent: 'center', alignSelf: 'flex-start' }}
          onPress={() => {
            void changeSchool(null).then(() => router.replace('/school'))
          }}
        >
          <Text variant="label" tone="accent">
            {t('school.another')}
          </Text>
        </Pressable>
      </View>

      {mode === 'choose' ? (
        <View style={{ gap: 12 }}>
          <Card style={{ gap: 12 }}>
            <Text variant="body" tone="ink2">
              {t('app.signIn.parentHint')}
            </Text>
            <Button label={t('app.signIn.parent')} onPress={() => switchMode('parent')} />
          </Card>
          <Card style={{ gap: 12 }}>
            <Text variant="body" tone="ink2">
              {t('app.signIn.staffHint')}
            </Text>
            <Button tone="secondary" label={t('app.signIn.staff')} onPress={() => switchMode('staff')} />
          </Card>
        </View>
      ) : null}

      {mode === 'parent' ? (
        <Card style={{ gap: 16 }}>
          <TextField
            label={t('parent.phoneLabel')}
            hint={t('parent.phoneHint')}
            value={phone}
            onChangeText={setPhone}
            keyboardType="phone-pad"
            autoComplete="tel"
            textContentType="telephoneNumber"
            maxLength={20}
            error={error}
            onSubmitEditing={() => void sendCode()}
          />
          <Button label={t('parent.sendCode')} loading={busy} onPress={() => void sendCode()} />
          <Button tone="secondary" label={t('app.signIn.back')} onPress={() => switchMode('choose')} />
        </Card>
      ) : null}

      {mode === 'staff' ? (
        <Card style={{ gap: 16 }}>
          <TextField
            label={t('staff.identifierLabel')}
            value={identifier}
            onChangeText={setIdentifier}
            autoCapitalize="none"
            autoComplete="username"
            textContentType="username"
            inputMode="email"
            maxLength={254}
          />
          <TextField
            label={t('staff.passwordLabel')}
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoCapitalize="none"
            autoComplete="current-password"
            textContentType="password"
            error={error}
            onSubmitEditing={() => void staffSignIn()}
          />
          <Button label={t('signIn')} loading={busy} onPress={() => void staffSignIn()} />
          <Button tone="secondary" label={t('app.signIn.back')} onPress={() => switchMode('choose')} />
        </Card>
      ) : null}
    </Screen>
  )
}
