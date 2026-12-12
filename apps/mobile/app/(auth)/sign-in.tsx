import { Redirect, router } from 'expo-router'
import type { LucideIcon } from 'lucide-react-native'
import { useState, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { ApiError } from '@shared/api/client'
import { publicApi } from '../../src/api/client'
import { authErrorMessage } from '../../src/errors'
import { useT } from '../../src/i18n'
import { changeSchool, completeSignIn } from '../../src/session'
import { usePrefs } from '../../src/store/prefs'
import { pSizes, pSpace, pTones } from '../../src/parentTheme'
import { GlassCard, iconFor, LanguagePills, PButton, PScreen, PText, PTextField, StatusPill } from '../../src/ui/parent'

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

  const heading =
    mode === 'parent'
      ? t('app.signIn.parentHeading')
      : mode === 'staff'
        ? t('app.signIn.staffHeading')
        : t('app.signIn.welcome')

  return (
    <PScreen keyboardAware>
      <LanguagePills />
      <View style={styles.greeting}>
        <StatusPill tone="warn" icon={iconFor('school')} label={school.name} />
        <PText variant="display" accessibilityRole="header">
          {heading}
        </PText>
        <PButton
          tone="ghost"
          label={t('school.another')}
          onPress={() => {
            void changeSchool(null).then(() => router.replace('/school'))
          }}
        />
      </View>

      {mode === 'choose' ? (
        <View style={styles.cards}>
          <RoleCard
            icon={iconFor('family_restroom')}
            tone="good"
            title={t('app.signIn.parentTitle')}
            hint={t('app.signIn.parentHint')}
          >
            <PButton label={t('app.signIn.parent')} onPress={() => switchMode('parent')} />
          </RoleCard>
          <RoleCard
            icon={iconFor('badge')}
            tone="info"
            title={t('app.signIn.staffTitle')}
            hint={t('app.signIn.staffHint')}
          >
            <PButton tone="secondary" label={t('app.signIn.staff')} onPress={() => switchMode('staff')} />
          </RoleCard>
        </View>
      ) : null}

      {mode === 'parent' ? (
        <GlassCard style={styles.form}>
          <PTextField
            label={t('parent.phoneLabel')}
            hint={t('parent.phoneHint')}
            icon={iconFor('phone_iphone')}
            value={phone}
            onChangeText={setPhone}
            keyboardType="phone-pad"
            autoComplete="tel"
            textContentType="telephoneNumber"
            maxLength={20}
            error={error}
            onSubmitEditing={() => void sendCode()}
          />
          <View style={styles.buttons}>
            <PButton label={t('parent.sendCode')} loading={busy} onPress={() => void sendCode()} />
            <PButton tone="secondary" label={t('app.signIn.back')} onPress={() => switchMode('choose')} />
          </View>
        </GlassCard>
      ) : null}

      {mode === 'staff' ? (
        <GlassCard style={styles.form}>
          <PTextField
            label={t('staff.identifierLabel')}
            value={identifier}
            onChangeText={setIdentifier}
            autoCapitalize="none"
            autoComplete="username"
            textContentType="username"
            inputMode="email"
            maxLength={254}
          />
          <PTextField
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
          <View style={styles.buttons}>
            <PButton label={t('signIn')} loading={busy} onPress={() => void staffSignIn()} />
            <PButton tone="secondary" label={t('app.signIn.back')} onPress={() => switchMode('choose')} />
          </View>
        </GlassCard>
      ) : null}
    </PScreen>
  )
}

/** A role card (sign_in_choose_role): a tinted icon circle, the role's name and how it signs in, then its button. */
function RoleCard({
  icon: Icon,
  tone,
  title,
  hint,
  children,
}: {
  icon: LucideIcon
  tone: 'good' | 'info'
  title: string
  hint: string
  children: ReactNode
}) {
  const colour = pTones[tone]
  return (
    <GlassCard style={styles.form}>
      <View style={styles.roleTop}>
        <View style={[styles.roleIcon, { backgroundColor: colour.bg }]}>
          <Icon color={colour.fg} size={pSizes.icon} strokeWidth={2} />
        </View>
        <View style={styles.roleText}>
          <PText variant="titleLg" accessibilityRole="header">
            {title}
          </PText>
          <PText variant="body" tone="variant">
            {hint}
          </PText>
        </View>
      </View>
      {children}
    </GlassCard>
  )
}

const styles = StyleSheet.create({
  greeting: { gap: pSpace.sm, paddingTop: pSpace.sm },
  cards: { gap: pSpace.lg },
  form: { gap: pSpace.lg },
  buttons: { gap: pSpace.sm, paddingTop: pSpace.xs },
  roleTop: { flexDirection: 'row', alignItems: 'flex-start', gap: pSpace.md },
  roleIcon: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  roleText: { flex: 1, gap: pSpace.xs },
})
