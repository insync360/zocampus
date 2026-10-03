import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Copy } from 'lucide-react'
import { authApi } from '@/lib/authApi'
import { ApiError } from '@/lib/api'
import { useT } from '@/i18n'
import { toast, useRoleAccent } from '@/components/app'
import { Button } from '@/components/ui/button'
import { AuthLayout, authErrorText, CodeField, Field } from './authUi'
import { QrCode } from './QrCode'

/**
 * /platform/enrol#token=…: a platform team member's one-time enrolment link (the first owner on a new environment
 * comes from scripts/ops/create-platform-owner.sh). Set a password, then add an authenticator (QR code and key), then
 * confirm a code and land in the console. The token is read once from the fragment and dropped from the address bar.
 */
export default function PlatformEnrol() {
  const t = useT('auth')
  const navigate = useNavigate()
  useRoleAccent('principal')
  const token = useRef(new URLSearchParams(window.location.hash.slice(1)).get('token') ?? '')
  const [person, setPerson] = useState<{ name: string; email: string } | null>()
  const [missing, setMissing] = useState(false)
  const [loadError, setLoadError] = useState<string>()
  const [step, setStep] = useState<'password' | 'totp'>('password')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [key, setKey] = useState<{ secret: string; uri: string }>()
  const [code, setCode] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)

  // A link pasted into this tab only changes the fragment (no page load): start again with it.
  useEffect(() => {
    const reload = () => window.location.reload()
    window.addEventListener('hashchange', reload)
    return () => window.removeEventListener('hashchange', reload)
  }, [])

  // Once: the setup call makes a new key each time, and React's strict mode runs effects twice in development.
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    if (!token.current) {
      // No token: either an incomplete link, or a reload during the authenticator step (the link is used by then, but
      // its enrolling session lives on in a cookie): ask for a key, and carry on if that session is still there.
      authApi
        .platformEnrolTotpSetup()
        .then((k) => {
          setKey(k)
          setStep('totp')
          setPerson({ name: '', email: '' })
        })
        .catch(() => {
          setMissing(true)
          setPerson(null)
        })
      return
    }
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
    authApi
      .platformEnrolPreview(token.current)
      .then(setPerson)
      .catch((e: unknown) => {
        // Only the server saying "no such live link" means the link is dead; anything else (offline, too many
        // requests) is worth a retry, and says so.
        if (!(e instanceof ApiError && e.code === 'invalid_code')) setLoadError(authErrorText(t, e))
        setPerson(null)
      })
  }, [t])

  const stepError = (e: unknown) =>
    e instanceof ApiError && e.code === 'unauthorized' ? t('enrol.sessionEnded') : authErrorText(t, e)

  async function loadKey() {
    try {
      setKey(await authApi.platformEnrolTotpSetup())
    } catch (e) {
      setError(stepError(e))
    }
  }

  async function submitPassword() {
    setError(undefined)
    if (password.length < 10) return setError(t('error.passwordShort'))
    if (password !== confirm) return setError(t('invite.mismatch'))
    setBusy(true)
    try {
      await authApi.platformEnrolPassword(token.current, password)
    } catch (e) {
      setError(authErrorText(t, e))
      setBusy(false)
      return
    }
    // The link is used now: forget it, and the password.
    token.current = ''
    setPassword('')
    setConfirm('')
    setStep('totp')
    await loadKey()
    setBusy(false)
  }

  async function submitCode() {
    setError(undefined)
    setBusy(true)
    try {
      // The key didn't arrive (a network error): this button asks again.
      if (!key) return await loadKey()
      if (!/^\d{6}$/.test(code)) return setError(t('error.code'))
      await authApi.platformEnrolTotpConfirm(code)
      navigate('/platform', { replace: true })
    } catch (e) {
      setError(stepError(e))
    } finally {
      setBusy(false)
    }
  }

  if (person === undefined) return <AuthLayout title={t('enrol.title')} subtitle={t('loading')}>{null}</AuthLayout>
  if (person === null) {
    return (
      <AuthLayout title={t('enrol.title')}>
        <p role="alert" className="text-sm font-medium text-bad">
          {missing ? t('enrol.incomplete') : (loadError ?? t('enrol.invalid'))}
        </p>
      </AuthLayout>
    )
  }

  if (step === 'totp') {
    return (
      <AuthLayout title={t('enrol.totpTitle')} subtitle={t('enrol.totpBody')}>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void submitCode()
          }}
          className="flex flex-col gap-4"
        >
          {key ? (
            <>
              <div className="flex justify-center rounded-card border border-line bg-paper p-3">
                <QrCode value={key.uri} label={t('enrol.qrLabel')} />
              </div>
              <div className="rounded-card border border-line bg-paper2 p-3">
                <p className="text-xs font-semibold text-ink3">{t('totp.key')}</p>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <code className="font-mono text-sm break-all text-ink">
                    {key.secret.replace(/(.{4})/g, '$1 ').trim()}
                  </code>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void navigator.clipboard?.writeText(key.secret).then(() => toast.success(t('totp.copied')))
                    }}
                  >
                    <Copy aria-hidden />
                    {t('totp.copy')}
                  </Button>
                </div>
              </div>
              <p className="text-xs text-ink3">{t('enrol.keepSafe')}</p>
            </>
          ) : (
            !error && <p className="text-sm text-ink3">{t('loading')}</p>
          )}
          <CodeField id="enrol-code" label={t('totp.codeLabel')} value={code} onChange={setCode} error={error} />
          <Button type="submit" disabled={busy} className="w-full">
            {t('enrol.finish')}
          </Button>
        </form>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout title={t('enrol.title')} subtitle={t('enrol.body', { name: person.name, email: person.email })}>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          void submitPassword()
        }}
        className="flex flex-col gap-4"
      >
        {/* For password managers: the account this password belongs to. */}
        <input type="email" name="username" autoComplete="username" value={person.email} readOnly hidden />
        <Field
          id="enrol-password"
          label={t('forgot.newPassword')}
          hint={t('forgot.passwordHint')}
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoFocus
        />
        <Field
          id="enrol-confirm"
          label={t('invite.confirm')}
          type="password"
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          error={error}
        />
        <Button type="submit" disabled={busy} className="w-full">
          {t('enrol.submit')}
        </Button>
      </form>
    </AuthLayout>
  )
}
