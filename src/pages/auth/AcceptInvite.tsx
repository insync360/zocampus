import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { authApi } from '@/lib/authApi'
import { useT } from '@/i18n'
import { useRoleAccent } from '@/components/app'
import { Button } from '@/components/ui/button'
import { ApiError } from '@/lib/api'
import { AuthLayout, authErrorText, Field } from './authUi'
import { inviteLinkProblem } from './authErrors'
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
  // A copied invite link onto an account with no password: the server sent a code to the address (sentTo, masked),
  // and the same password with that code finishes.
  const [codeStep, setCodeStep] = useState<{ sentTo: string }>()
  const [code, setCode] = useState('')
  // No token at all (the address lost its #token, e.g. a reload after it was read): the link is incomplete, which is
  // not the same as the server saying it expired or was used.
  const [missing, setMissing] = useState(false)
  // Why the link couldn't be opened: only the server refusing the link is "invalid"; too many tries from the school's
  // network (429) or a network/server failure keeps the token and offers to try again.
  const [problem, setProblem] = useState<{ kind: 'invalid' | 'retry'; text: string }>()

  const load = useCallback(() => {
    setProblem(undefined)
    setInvite(undefined)
    authApi
      .previewInvite(token.current)
      .then((r) => setInvite(r))
      .catch((e: unknown) => {
        setProblem(inviteLinkProblem(t, e))
        setInvite(null)
      })
  }, [t])

  useEffect(() => {
    if (!token.current) {
      setMissing(true)
      setInvite(null)
      return
    }
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
    load()
    // Once, on arrival: the token is read from the address only then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function submit(options: { newCode?: boolean } = {}) {
    setError(undefined)
    if (!invite?.hasPassword && password.length < 10) return setError(t('error.passwordShort'))
    if (!invite?.hasPassword && password !== confirm) return setError(t('invite.mismatch'))
    if (!password) return setError(t('error.required'))
    const withCode = codeStep && !options.newCode
    if (withCode && !/^\d{6}$/.test(code)) return setError(t('error.code'))
    setBusy(true)
    try {
      const result = await authApi.acceptInvite(token.current, password, withCode ? code : undefined)
      if (result.status === 'code_required') {
        setCode('')
        setCodeStep({ sentTo: result.sentTo })
      } else if (result.status === 'totp_required') setTotp('verify')
      else if (result.status === 'totp_setup_required') setTotp('setup')
      else await finish(t, navigate)
    } catch (e) {
      const limited = e instanceof ApiError && (e.code === 'rate_limited' || e.status === 429)
      setError(limited ? inviteLinkProblem(t, e).text : authErrorText(t, e))
    } finally {
      setBusy(false)
    }
  }

  if (invite === undefined) return <AuthLayout title={t('invite.title')} subtitle={t('loading')}>{null}</AuthLayout>
  if (invite === null) {
    return (
      <AuthLayout title={t('invite.title')}>
        <p role="alert" className="text-sm font-medium text-bad">
          {missing ? t('invite.incomplete') : (problem?.text ?? t('invite.invalid'))}
        </p>
        {!missing && problem?.kind === 'retry' && (
          <Button type="button" variant="outline" className="mt-4 w-full" onClick={load}>
            {t('invite.tryAgain')}
          </Button>
        )}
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
              error={codeStep ? undefined : error}
            />
          )}
          {codeStep && (
            <>
              <p className="text-sm text-ink2">{t('invite.codeSent', { sentTo: codeStep.sentTo })}</p>
              <Field
                id="invite-code"
                label={t('invite.codeLabel')}
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                error={error}
                autoFocus
              />
              <Button type="button" variant="ghost" disabled={busy} onClick={() => void submit({ newCode: true })}>
                {t('invite.resendCode')}
              </Button>
            </>
          )}
          <Button type="submit" disabled={busy} className="w-full">
            {invite.hasPassword ? t('signIn') : t('invite.submit')}
          </Button>
        </form>
      )}
    </AuthLayout>
  )
}
