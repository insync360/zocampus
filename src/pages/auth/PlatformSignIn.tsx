import { useEffect, useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import type { PlatformMeResponse } from '@shared/auth'
import { authApi } from '@/lib/authApi'
import { useT } from '@/i18n'
import { useRoleAccent } from '@/components/app'
import { Button } from '@/components/ui/button'
import { AuthLayout, authErrorText, CodeField, Field } from './authUi'

/** /platform/sign-in: the School OS team (PLAT-1). Email + password, then an authenticator code, always. */
export default function PlatformSignIn() {
  const t = useT('auth')
  const navigate = useNavigate()
  useRoleAccent('principal')
  const [step, setStep] = useState<'password' | 'code'>('password')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  async function submit() {
    setError(undefined)
    if (step === 'password' && (!email.trim() || !password)) return setError(t('error.required'))
    if (step === 'code' && !/^\d{6}$/.test(code)) return setError(t('error.code'))
    setBusy(true)
    try {
      if (step === 'password') {
        await authApi.platformSignIn(email, password)
        setStep('code')
      } else {
        await authApi.platformTotp(code)
        navigate('/platform', { replace: true })
      }
    } catch (e) {
      setError(authErrorText(t, e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout title={t('platform.title')} subtitle={step === 'password' ? t('platform.subtitle') : t('totp.subtitle')}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
        className="flex flex-col gap-4"
      >
        {step === 'password' ? (
          <>
            <Field
              id="platform-email"
              label={t('platform.email')}
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoFocus
            />
            <Field
              id="platform-password"
              label={t('staff.passwordLabel')}
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              error={error}
            />
          </>
        ) : (
          <CodeField id="platform-code" label={t('totp.codeLabel')} value={code} onChange={setCode} error={error} />
        )}
        <Button type="submit" disabled={busy} className="w-full">
          {step === 'password' ? t('platform.continue') : t('totp.verify')}
        </Button>
      </form>
    </AuthLayout>
  )
}

/** /platform: a placeholder until the console (Prompt 7); shows who is signed in and signs out. */
export function PlatformHome() {
  const t = useT('auth')
  const navigate = useNavigate()
  useRoleAccent('principal')
  const [me, setMe] = useState<PlatformMeResponse | null>()
  useEffect(() => {
    authApi
      .platformMe()
      .then(setMe)
      .catch(() => setMe(null))
  }, [])
  if (me === null) return <Navigate to="/platform/sign-in" replace />
  return (
    <AuthLayout title={t('platform.home')} subtitle={me ? t('platform.homeBody', { name: me.user.name }) : t('loading')}>
      <Button
        variant="outline"
        className="w-full"
        onClick={async () => {
          await authApi.platformSignOut().catch(() => undefined)
          navigate('/platform/sign-in', { replace: true })
        }}
      >
        {t('platform.signOut')}
      </Button>
    </AuthLayout>
  )
}
