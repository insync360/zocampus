import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { authApi } from '@/lib/authApi'
import { useT } from '@/i18n'
import { toast, useRoleAccent } from '@/components/app'
import { Button } from '@/components/ui/button'
import { AuthLayout, authErrorText, CodeField, Field } from './authUi'

/** /sign-in/forgot: a reset code to the phone on the account, then a new password (AUTH-3). */
export default function ForgotPassword() {
  const t = useT('auth')
  const navigate = useNavigate()
  useRoleAccent('teacher')
  const [step, setStep] = useState<'ask' | 'reset'>('ask')
  const [identifier, setIdentifier] = useState('')
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  async function submit() {
    setError(undefined)
    if (step === 'ask') {
      if (!identifier.trim()) return setError(t('error.required'))
    } else {
      if (!/^\d{6}$/.test(code)) return setError(t('error.code'))
      if (password.length < 10) return setError(t('error.passwordShort'))
    }
    setBusy(true)
    try {
      if (step === 'ask') {
        await authApi.forgot(identifier)
        setStep('reset')
      } else {
        await authApi.reset(identifier, code, password)
        toast.success(t('forgot.done'))
        navigate(`/sign-in${window.location.search}`, { replace: true })
      }
    } catch (e) {
      setError(authErrorText(t, e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout
      title={t('forgot.title')}
      subtitle={step === 'ask' ? t('forgot.body') : t('forgot.sent')}
      footer={
        <Link to={`/sign-in${window.location.search}`} className="font-semibold text-ink2 hover:text-ink hover:underline">
          {t('backToSignIn')}
        </Link>
      }
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
        className="flex flex-col gap-4"
      >
        {step === 'ask' ? (
          <Field
            id="forgot-identifier"
            label={t('staff.identifierLabel')}
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            autoComplete="username"
            error={error}
            autoFocus
          />
        ) : (
          <>
            <CodeField id="forgot-code" label={t('parent.codeLabel')} value={code} onChange={setCode} />
            <Field
              id="forgot-password"
              label={t('forgot.newPassword')}
              hint={t('forgot.passwordHint')}
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              error={error}
            />
          </>
        )}
        <Button type="submit" disabled={busy} className="w-full">
          {step === 'ask' ? t('forgot.send') : t('forgot.reset')}
        </Button>
      </form>
    </AuthLayout>
  )
}
