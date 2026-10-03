import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { authApi } from '@/lib/authApi'
import { useT } from '@/i18n'
import { useRoleAccent } from '@/components/app'
import { Button } from '@/components/ui/button'
import { AuthLayout, authErrorText, Field } from './authUi'
import { finish } from './SignIn'
import { TotpStep } from './TotpStep'

/** /sign-in/invite#token=…: set a password from a staff invite (AUTH-3), single use, 7 days. */
export default function AcceptInvite() {
  const t = useT('auth')
  const navigate = useNavigate()
  useRoleAccent('teacher')
  // The token is in the fragment, which never reaches a server log; read it once and drop it from the address bar.
  const token = useRef(new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '')
  const [invite, setInvite] = useState<{ name: string; schoolName: string; hasPassword: boolean } | null>()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [totp, setTotp] = useState<'verify' | 'setup'>()
  // No token at all (the address lost its #token, e.g. a reload after it was read): the link is incomplete, which is
  // not the same as the server saying it expired or was used.
  const [missing, setMissing] = useState(false)

  useEffect(() => {
    if (!token.current) {
      setMissing(true)
      setInvite(null)
      return
    }
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
    authApi
      .previewInvite(token.current)
      .then((r) => setInvite(r))
      .catch(() => setInvite(null))
  }, [])

  async function submit() {
    setError(undefined)
    if (!invite?.hasPassword && password.length < 10) return setError(t('error.passwordShort'))
    if (!invite?.hasPassword && password !== confirm) return setError(t('invite.mismatch'))
    if (!password) return setError(t('error.required'))
    setBusy(true)
    try {
      const result = await authApi.acceptInvite(token.current, password)
      if (result.status === 'totp_required') setTotp('verify')
      else if (result.status === 'totp_setup_required') setTotp('setup')
      else await finish(t, navigate)
    } catch (e) {
      setError(authErrorText(t, e))
    } finally {
      setBusy(false)
    }
  }

  if (invite === undefined) return <AuthLayout title={t('invite.title')} subtitle={t('loading')}>{null}</AuthLayout>
  if (invite === null) {
    return (
      <AuthLayout title={t('invite.title')}>
        <p role="alert" className="text-sm font-medium text-bad">
          {missing ? t('invite.incomplete') : t('invite.invalid')}
        </p>
      </AuthLayout>
    )
  }
  return (
    <AuthLayout
      title={t('invite.title')}
      subtitle={
        invite.hasPassword ? t('invite.existingBody') : t('invite.body', { name: invite.name, school: invite.schoolName })
      }
    >
      {totp ? (
        <TotpStep mode={totp} onDone={() => void finish(t, navigate)} />
      ) : (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
          className="flex flex-col gap-4"
        >
          <Field
            id="invite-password"
            label={invite.hasPassword ? t('staff.passwordLabel') : t('forgot.newPassword')}
            hint={invite.hasPassword ? undefined : t('forgot.passwordHint')}
            type="password"
            autoComplete={invite.hasPassword ? 'current-password' : 'new-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={invite.hasPassword ? error : undefined}
            autoFocus
          />
          {!invite.hasPassword && (
            <Field
              id="invite-confirm"
              label={t('invite.confirm')}
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              error={error}
            />
          )}
          <Button type="submit" disabled={busy} className="w-full">
            {invite.hasPassword ? t('signIn') : t('invite.submit')}
          </Button>
        </form>
      )}
    </AuthLayout>
  )
}
