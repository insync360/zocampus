import { useEffect, useRef, useState } from 'react'
import { Copy } from 'lucide-react'
import { authApi } from '@/lib/authApi'
import { useT } from '@/i18n'
import { toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { authErrorText, CodeField } from './authUi'

/**
 * The authenticator step after a password (AUTH-4): "setup" shows a new key to add to an authenticator app (text,
 * not a QR code: no extra library), then both modes ask for the 6-digit code.
 */
export function TotpStep({ mode, onDone }: { mode: 'verify' | 'setup'; onDone: () => void }) {
  const t = useT('auth')
  const [secret, setSecret] = useState<string>()
  const [code, setCode] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  // Once: every setup call makes a new key, and React's strict mode runs effects twice in development.
  const requested = useRef(false)

  useEffect(() => {
    if (mode !== 'setup' || requested.current) return
    requested.current = true
    authApi
      .totpSetup()
      .then((r) => setSecret(r.secret))
      .catch((e: unknown) => setError(authErrorText(t, e)))
  }, [mode, t])

  async function submit() {
    if (!/^\d{6}$/.test(code)) {
      setError(t('error.code'))
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      await authApi.totpVerify(code)
      onDone()
    } catch (e) {
      setError(authErrorText(t, e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
      className="flex flex-col gap-4"
    >
      <div>
        <h2 className="text-base font-bold text-ink">{mode === 'setup' ? t('totp.setupTitle') : t('totp.title')}</h2>
        <p className="mt-1 text-sm text-ink3">{mode === 'setup' ? t('totp.setupBody') : t('totp.subtitle')}</p>
      </div>
      {mode === 'setup' && secret && (
        <div className="rounded-card border border-line bg-paper2 p-3">
          <p className="text-xs font-semibold text-ink3">{t('totp.key')}</p>
          <div className="mt-1 flex items-center justify-between gap-2">
            <code className="font-mono text-sm break-all text-ink">{secret.replace(/(.{4})/g, '$1 ').trim()}</code>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void navigator.clipboard?.writeText(secret).then(() => toast.success(t('totp.copied')))
              }}
            >
              <Copy aria-hidden />
              {t('totp.copy')}
            </Button>
          </div>
        </div>
      )}
      <CodeField id="totp-code" label={t('totp.codeLabel')} value={code} onChange={setCode} error={error} />
      <Button type="submit" disabled={busy || (mode === 'setup' && !secret)} className="w-full">
        {t('totp.verify')}
      </Button>
    </form>
  )
}
