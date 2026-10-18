import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { SchoolContext } from '@shared/auth'
import { cn } from '@/lib/utils'
import { ApiError } from '@/lib/api'
import { authApi } from '@/lib/authApi'
import { isDevMode } from '@/lib/dev'
import { LANGUAGES, useT, type TFunction } from '@/i18n'
import { useSession } from '@/store'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

/** The centred sign-in card: logo, title, the school this address is for, and a language choice. */
export function AuthLayout({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string
  subtitle?: ReactNode
  children: ReactNode
  footer?: ReactNode
}) {
  const language = useSession((s) => s.language)
  const setLanguage = useSession((s) => s.setLanguage)
  const shell = useT('shell')
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-paper2 px-4 py-10">
      <main className="w-full max-w-md rounded-panel border border-line bg-paper p-6 shadow-xs sm:p-8">
        <div className="flex items-center gap-3">
          <img src="/logo.svg" alt="" className="size-9" />
          <span className="text-lg font-extrabold tracking-tight text-ink">School OS</span> {/* i18n-ignore: product name */}
        </div>
        <h1 className="mt-6 text-2xl font-extrabold tracking-tight text-ink">{title}</h1>
        {subtitle && <div className="mt-1 text-sm text-ink3">{subtitle}</div>}
        <div className="mt-6">{children}</div>
      </main>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-sm text-ink3">
        <div className="flex gap-1" role="group" aria-label={shell('language')}>
          {LANGUAGES.map((l) => (
            <button
              key={l.value}
              type="button"
              lang={l.value}
              aria-pressed={language === l.value}
              onClick={() => setLanguage(l.value)}
              className={cn(
                'cursor-pointer rounded-control px-2.5 py-1 font-semibold hover:bg-paper',
                language === l.value ? 'bg-paper text-ink shadow-xs' : 'text-ink3',
              )}
            >
              {l.name}
            </button>
          ))}
        </div>
        {footer}
      </div>
    </div>
  )
}

/** The school this address is for (null at the root address), and whether the address is unknown. */
export function useSchoolContext() {
  const [state, setState] = useState<{ loading: boolean; school: SchoolContext['school']; error: ApiError | null }>({
    loading: true,
    school: null,
    error: null,
  })
  useEffect(() => {
    let live = true
    authApi
      .school()
      .then((r) => live && setState({ loading: false, school: r.school, error: null }))
      .catch((error: unknown) =>
        live && setState({ loading: false, school: null, error: error instanceof ApiError ? error : null }),
      )
    return () => {
      live = false
    }
  }, [])
  return state
}

const KNOWN = new Set([
  'invalid_code',
  'invalid_credentials',
  'account_locked',
  'rate_limited',
  'school_not_found',
  'school_unavailable',
])

/** The code of the server's refusal of the password field, if that is what it refused. */
function passwordProblem(details: unknown): string | undefined {
  if (!Array.isArray(details)) return undefined
  const found = details.find((d) => (d as { path?: unknown } | null)?.path === 'password') as { code?: unknown } | undefined
  return found ? String(found.code ?? 'weak_password') : undefined
}

/** A sign-in failure in the person's language. Server wording is never shown raw. */
export function authErrorText(t: TFunction<'auth'>, error: unknown): string {
  if (error instanceof ApiError) {
    if (KNOWN.has(error.code)) return t(`error.${error.code}` as Parameters<TFunction<'auth'>>[0])
    if (error.code === 'network_error' || error.code === 'timeout') return t('error.network')
    if (error.code === 'school_required') return t('staff.needSchool')
    // A new password the server refused as too easy to guess (Prompt 36).
    if (error.code === 'validation_failed' && passwordProblem(error.details)) {
      return passwordProblem(error.details) === 'context_password' ? t('error.contextPassword') : t('error.weakPassword')
    }
  }
  return t('error.generic')
}

export function FieldError({ id, children }: { id: string; children?: ReactNode }) {
  if (!children) return null
  return (
    <p id={id} role="alert" className="mt-1.5 text-sm font-medium text-bad">
      {children}
    </p>
  )
}

/** A labelled input with its error under it. */
export function Field({
  id,
  label,
  hint,
  error,
  ...input
}: { id: string; label: string; hint?: string; error?: string } & React.ComponentProps<typeof Input>) {
  return (
    <div>
      <Label htmlFor={id} className="mb-1.5 block text-sm font-semibold text-ink2">
        {label}
      </Label>
      <Input id={id} aria-invalid={Boolean(error)} aria-describedby={error ? `${id}-error` : undefined} {...input} />
      {hint && !error && <p className="mt-1.5 text-xs text-ink3">{hint}</p>}
      <FieldError id={`${id}-error`}>{error}</FieldError>
    </div>
  )
}

/** A 6-digit code box that phones fill from the SMS. */
export function CodeField(props: { id: string; label: string; value: string; onChange: (v: string) => void; error?: string }) {
  return (
    <Field
      id={props.id}
      label={props.label}
      error={props.error}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="\d{6}"
      maxLength={6}
      className="text-lg tracking-[0.4em] tabular-nums"
      autoFocus
    />
  )
}

/** The dev role switcher, offered on the sign-in screens in development only. */
export function DevSwitcherLink({ t }: { t: TFunction<'auth'> }) {
  if (!isDevMode()) return null
  return (
    <Link to="/switch" className="font-semibold text-ink2 hover:text-ink hover:underline">
      {t('devSwitcher')}
    </Link>
  )
}
