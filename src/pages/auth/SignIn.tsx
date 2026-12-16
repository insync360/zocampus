import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { OTP_RESEND_SECONDS, type SchoolContext, type SignInResult } from '@shared/auth'
import { authApi, schoolAddress } from '@/lib/authApi'
import { isDevMode } from '@/lib/dev'
import { useT, type TFunction } from '@/i18n'
import { homeForCurrentRole, refreshServerSession, signOutEverywhere, useSession } from '@/store'
import { usePushPrompt } from '@/data/notifications/device'
import { chooseAnotherSchoolUrl, isSchoolLabel, openedFromApp, rememberSchool, rootDomainOf, schoolHome } from '@/lib/appHome'
import { Tabs, TabsList, TabsTrigger, toast, useRoleAccent } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { AuthLayout, authErrorText, CodeField, DevSwitcherLink, Field, useSchoolContext } from './authUi'
import { TotpStep } from './TotpStep'

/**
 * /sign-in: parents (mobile number → 6-digit code, with a school picker when the number is at two schools) and staff
 * (email or mobile + password, then an authenticator code when needed). The school comes from the address
 * (<school>.<domain>, or ?school= locally).
 */
export default function SignIn() {
  const t = useT('auth')
  const navigate = useNavigate()
  const source = useSession((s) => s.source)
  const role = useSession((s) => s.currentRole)
  const context = useSchoolContext()
  const [tab, setTab] = useState<'parent' | 'staff'>('parent')
  useRoleAccent(tab === 'parent' ? 'parent' : 'teacher')

  // Arriving from the school picker at the root address: finish with the single-use ticket.
  const ticketDone = useRef(false)
  useEffect(() => {
    const ticket = new URLSearchParams(window.location.hash.slice(1)).get('ticket')
    if (!ticket || ticketDone.current) return
    ticketDone.current = true
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
    authApi
      .chooseSchool(ticket)
      .then(() => finish(t, navigate))
      .catch((error: unknown) => toast.error(authErrorText(t, error)))
  }, [t, navigate])

  if (source === 'server' && role) return <Navigate to={homeForCurrentRole()} replace />

  const school = context.school
  const subtitle = context.loading ? t('loading') : school ? t('toSchool', { school: school.name }) : t('toYourSchool')

  return (
    <AuthLayout title={t('signIn')} subtitle={subtitle} footer={<DevSwitcherLink t={t} />}>
      {context.error ? (
        <p role="alert" className="text-sm font-medium text-bad">
          {authErrorText(t, context.error)}
        </p>
      ) : (
        <Tabs value={tab} onValueChange={(v) => setTab(v as 'parent' | 'staff')}>
          <TabsList className="mb-6">
            <TabsTrigger value="parent">{t('tab.parent')}</TabsTrigger>
            <TabsTrigger value="staff">{t('tab.staff')}</TabsTrigger>
          </TabsList>
          {tab === 'parent' ? <ParentSignIn t={t} /> : <StaffSignIn t={t} school={school} />}
        </Tabs>
      )}
      <AnotherSchoolLink t={t} />
    </AuthLayout>
  )
}

/**
 * Prompt 38: in the Play app the root address sends a returning person to the school it remembers. From that school's
 * sign-in page (also when the address turned out to be wrong) this goes back and forgets it. Nothing in a browser.
 */
function AnotherSchoolLink({ t }: { t: TFunction<'auth'> }) {
  const href = chooseAnotherSchoolUrl()
  if (!href) return null
  return (
    <p className="mt-6 text-center text-sm">
      <a href={href} className="font-semibold text-role hover:underline">
        {t('school.another')}
      </a>
    </p>
  )
}

/** Prompt 38: at the app's root address a staff member names their school once; this device remembers it. */
function SchoolAddressForm({ t, domain }: { t: TFunction<'auth'>; domain: string }) {
  const [value, setValue] = useState('')
  const [error, setError] = useState<string>()
  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        // People paste the whole link: keep its first label.
        const label = value.trim().toLowerCase().replace(/^https?:\/\//, '').split(/[./]/)[0] ?? ''
        if (!isSchoolLabel(label)) {
          setError(t('school.invalid'))
          return
        }
        rememberSchool(label)
        window.location.assign(schoolHome(label, domain, '/sign-in', openedFromApp()))
      }}
    >
      <p className="text-sm text-ink2">{t('staff.needSchool')}</p>
      <Field
        id="school-address"
        label={t('school.label')}
        hint={t('school.hint')}
        error={error}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        inputMode="url"
        placeholder="aarambh" // i18n-ignore: an example address
      />
      <Button type="submit" className="w-full">
        {t('school.continue')}
      </Button>
    </form>
  )
}

/** After any successful step: load the person from the API, greet them, go to their home. */
export async function finish(t: TFunction<'auth'>, navigate: ReturnType<typeof useNavigate>) {
  const me = await refreshServerSession()
  if (!me) {
    toast.error(t('error.generic'))
    return
  }
  // Admissions field visits (Phase 4): a sales executive works only in the app. The website signs them out again
  // and says where to go, rather than open a portal with nothing in it for them.
  if (me.activeRole === 'sales_executive' || me.activeRole === 'warden') {
    await signOutEverywhere()
    toast.error(t('useApp.title'), { description: t('useApp.body'), duration: 15_000 })
    return
  }
  toast.success(t('signedIn', { name: useSession.getState().currentUser?.name ?? me.user.name }))
  // Prompt 15: the shell offers notifications on this device now (a sign-in, not a page load).
  usePushPrompt.getState().markSignedIn()
  navigate(homeForCurrentRole(), { replace: true })
}

function ParentSignIn({ t }: { t: TFunction<'auth'> }) {
  const navigate = useNavigate()
  const [step, setStep] = useState<'phone' | 'code' | 'pick'>('phone')
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [wait, setWait] = useState(0)
  const [choices, setChoices] = useState<{ ticket: string; schools: { name: string; subdomain: string }[] }>()

  useEffect(() => {
    if (wait <= 0) return
    const timer = window.setTimeout(() => setWait((w) => w - 1), 1000)
    return () => window.clearTimeout(timer)
  }, [wait])

  async function send(again = false) {
    const digits = phone.replace(/\D/g, '')
    if (digits.length < 10) {
      setError(t('error.phone'))
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      await authApi.requestCode(phone)
      setStep('code')
      setCode('')
      setWait(OTP_RESEND_SECONDS)
      if (again) toast.info(t('parent.codeResent'))
    } catch (e) {
      setError(authErrorText(t, e))
    } finally {
      setBusy(false)
    }
  }

  async function verify() {
    if (!/^\d{6}$/.test(code)) {
      setError(t('error.code'))
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      const result: SignInResult = await authApi.verifyCode(phone, code)
      if (result.status === 'choose_school') {
        // One school: straight to its address (the session starts there); several: the picker.
        if (result.schools.length === 1) {
          // Prompt 38: the root address remembers the school, so the Play app opens it directly next time.
          rememberSchool(result.schools[0]!.subdomain)
          window.location.assign(schoolAddress(result.schools[0]!.subdomain, result.ticket))
        } else {
          // Only real school labels (schoolAddress refuses anything else; Prompt 36).
          setChoices({ ticket: result.ticket, schools: result.schools.filter((s) => isSchoolLabel(s.subdomain)) })
          setStep('pick')
        }
      } else await finish(t, navigate)
    } catch (e) {
      setError(authErrorText(t, e))
    } finally {
      setBusy(false)
    }
  }

  if (step === 'pick' && choices) {
    return (
      <div>
        <h2 className="text-base font-bold text-ink">{t('picker.title')}</h2>
        <p className="mt-1 text-sm text-ink3">{t('picker.subtitle')}</p>
        <ul className="mt-4 flex flex-col gap-2">
          {choices.schools.map((s) => (
            <li key={s.subdomain}>
              <a
                href={schoolAddress(s.subdomain, choices.ticket)}
                onClick={() => rememberSchool(s.subdomain)}
                className="flex items-center justify-between rounded-card border border-line px-4 py-3 font-semibold text-ink hover:border-role hover:bg-role-tint"
              >
                {s.name}
                <span className="text-sm text-role">{t('picker.continue')}</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    )
  }

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        void (step === 'phone' ? send() : verify())
      }}
      className="flex flex-col gap-4"
    >
      {step === 'phone' ? (
        <Field
          id="parent-phone"
          label={t('parent.phoneLabel')}
          hint={t('parent.phoneHint')}
          error={error}
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="98450 22187" // i18n-ignore: an example number
          autoFocus
        />
      ) : (
        <>
          <p className="rounded-control bg-paper2 px-3 py-2 text-sm text-ink2" aria-live="polite">
            {t('parent.codeSent', { phone })}
          </p>
          <CodeField id="parent-code" label={t('parent.codeLabel')} value={code} onChange={setCode} error={error} />
        </>
      )}
      <Button type="submit" disabled={busy} className="w-full">
        {step === 'phone' ? t('parent.sendCode') : t('parent.verify')}
      </Button>
      {step === 'code' && (
        <div className="flex items-center justify-between text-sm">
          <button
            type="button"
            className="cursor-pointer font-semibold text-ink2 hover:text-ink hover:underline"
            onClick={() => {
              setStep('phone')
              setError(undefined)
            }}
          >
            {t('parent.changeNumber')}
          </button>
          {wait > 0 ? (
            <span className="text-ink3 tabular-nums">{t('parent.resendIn', { seconds: wait })}</span>
          ) : (
            <button
              type="button"
              disabled={busy}
              className="cursor-pointer font-semibold text-role hover:underline"
              onClick={() => void send(true)}
            >
              {t('parent.resend')}
            </button>
          )}
        </div>
      )}
    </form>
  )
}

function StaffSignIn({ t, school }: { t: TFunction<'auth'>; school: SchoolContext['school'] }) {
  const navigate = useNavigate()
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState(false)
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [totp, setTotp] = useState<'verify' | 'setup'>()

  if (!school) {
    // Prompt 38: at the app's root address (app.<domain>, which the Play app opens) staff name their school.
    const domain = rootDomainOf(window.location.hostname)
    if (domain) return <SchoolAddressForm t={t} domain={domain} />
    return (
      <p className="rounded-control bg-paper2 px-3 py-3 text-sm text-ink2">
        {t('staff.needSchool')}
        {isDevMode() && (
          <span className="mt-2 block text-xs text-ink3">
            Locally, add ?school=aarambh to the address. {/* i18n-ignore: a developer hint, development only */}
          </span>
        )}
      </p>
    )
  }
  if (totp) return <TotpStep mode={totp} onDone={() => void finish(t, navigate)} />

  async function submit() {
    if (!identifier.trim() || !password) {
      setError(t('error.required'))
      return
    }
    setBusy(true)
    setError(undefined)
    try {
      const result = await authApi.passwordSignIn(identifier, password, remember)
      if (result.status === 'totp_required') setTotp('verify')
      else if (result.status === 'totp_setup_required') setTotp('setup')
      else await finish(t, navigate)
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
      <Field
        id="staff-identifier"
        label={t('staff.identifierLabel')}
        value={identifier}
        onChange={(e) => setIdentifier(e.target.value)}
        autoComplete="username"
        autoFocus
      />
      <Field
        id="staff-password"
        label={t('staff.passwordLabel')}
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        autoComplete="current-password"
        error={error}
      />
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor="staff-remember" className="flex cursor-pointer items-center gap-2 text-sm text-ink2">
          <Checkbox id="staff-remember" checked={remember} onCheckedChange={(v) => setRemember(v === true)} />
          {t('staff.remember')}
        </Label>
        <Link to="/sign-in/forgot" className="text-sm font-semibold whitespace-nowrap text-role hover:underline">
          {t('staff.forgot')}
        </Link>
      </div>
      <Button type="submit" disabled={busy} className="w-full">
        {t('signIn')}
      </Button>
    </form>
  )
}
