// Onboarding a school and its settings (Prompt 8; PRD PLAT-4, PLAT-5, CORE-7): the rules the wizard and the API both
// check (subdomain, GSTIN, number series), the seed a new school gets (buildOnboardingSeed), and the API contracts:
//
//   platform:  GET  /api/platform/subdomain-availability?name=      SubdomainAvailability
//              POST /api/platform/schools                           OnboardSchoolRequest → OnboardSchoolResponse
//              POST /api/platform/schools/:id/admin-invite          AdminInviteRequest → AdminInviteResponse
//              GET|PUT /api/platform/schools/:id/settings           PlatformSchoolSettings
//   school:    GET  /api/v1/setup, PUT /api/v1/setup/steps/:step    SetupProgress
//              GET|PUT /api/v1/settings/profile                     SchoolProfileData
//
// Money is integer paise end to end; people type rupees, and rupeesToPaise converts.
import type { BoardKey, GradingSchemeKey, HolidayKind } from './onboarding-catalog'
import { classTemplate, holidaysFor, INDIAN_STATES, subjectsFor } from './onboarding-catalog'
import { DEFAULT_MESSAGE_TEMPLATES, type TemplateLanguage } from './message-templates'
import type { LifecycleState } from './lifecycle'
import type { ModuleKey } from './modules'
import type { PaymentMode } from './uat'

/** The year a school onboarded now starts in (2026-27, April to March). */
export const ONBOARDING_YEAR = '2026-27'

/** ₹10,000 a month (PRD PLAT-4), in rupees as typed. */
export const DEFAULT_MONTHLY_PRICE_RUPEES = 10_000
export const MAX_ANNUAL_DISCOUNT_PCT = 50

/** Rupees as a person types them (₹9,999.50) to integer paise. */
export function rupeesToPaise(rupees: number): number {
  return Math.round(rupees * 100)
}

// ── Subdomains ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Names a school can't have: everything the database refuses (0002's CHECK on schools.subdomain) and the names the
 * platform keeps for itself or that would confuse parents.
 */
export const RESERVED_SUBDOMAINS: readonly string[] = [
  'www',
  'api',
  'app',
  'admin',
  'platform',
  'static',
  'assets',
  'mail',
  'staging',
  'support',
  'help',
  'status',
  'docs',
  'billing',
  'auth',
  'login',
  'signin',
  'sign-in',
  'demo',
  'test',
  'dev',
  'cdn',
  'smtp',
  'ftp',
  'school',
  'schoolos',
]

export const SUBDOMAIN_MIN = 3
/** A school's training sandbox lives at <subdomain>-training (Prompt 11). */
export const TRAINING_SUFFIX = '-training'

export const SUBDOMAIN_MAX = 40

/** What is wrong with a subdomain, in words for the person typing it; null when it is fine. */
export function subdomainProblem(value: string): string | null {
  if (!value) return 'Enter a subdomain.'
  if (value.length < SUBDOMAIN_MIN) return `Use at least ${SUBDOMAIN_MIN} characters.`
  if (value.length > SUBDOMAIN_MAX) return `Use at most ${SUBDOMAIN_MAX} characters.`
  if (!/^[a-z0-9-]+$/.test(value)) return 'Use lowercase letters, digits and hyphens only.'
  if (value.startsWith('-') || value.endsWith('-')) return 'Start and end with a letter or digit.'
  if (value.includes('--')) return 'Don’t use two hyphens in a row.'
  if (RESERVED_SUBDOMAINS.includes(value)) return 'That name is reserved. Choose another.'
  // <school>-training is each school's training sandbox (Prompt 11).
  if (value.endsWith(TRAINING_SUFFIX)) return 'Names ending in “-training” are kept for training sandboxes.'
  return null
}

/** A subdomain from the school's name ("Pilot School One" → "pilot-school-one"); empty when too short. */
export function suggestSubdomain(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SUBDOMAIN_MAX)
    .replace(/-+$/, '')
  return slug.length >= SUBDOMAIN_MIN ? slug : ''
}

// ── GSTIN ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const GSTIN_FORMAT = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/
const BASE36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'

function gstinCheckDigit(first14: string): string {
  let sum = 0
  for (let i = 0; i < 14; i++) {
    const product = BASE36.indexOf(first14[i]!) * (i % 2 === 0 ? 1 : 2)
    sum += Math.floor(product / 36) + (product % 36)
  }
  return BASE36[(36 - (sum % 36)) % 36]!
}

/** Normalised (uppercase, no spaces). */
export function normalizeGstin(value: string): string {
  return value.replace(/\s+/g, '').toUpperCase()
}

/**
 * What is wrong with a GSTIN: the format the database checks, the check digit, a real state code, and (given the
 * school's state) that it is registered there. Null when fine.
 */
export function gstinProblem(value: string, state?: string): string | null {
  const g = normalizeGstin(value)
  if (!GSTIN_FORMAT.test(g)) return 'A GSTIN has 15 characters, like 29ABCDE1234F1Z5.'
  const registered = INDIAN_STATES.find((s) => s.gstCode === g.slice(0, 2))
  if (!registered) return 'That GSTIN doesn’t start with an Indian state code.'
  if (gstinCheckDigit(g.slice(0, 14)) !== g[14]) return 'That GSTIN’s check digit is wrong. Check it for a typo.'
  const own = state ? INDIAN_STATES.find((s) => s.name === state) : undefined
  if (own && own.gstCode !== registered.gstCode) {
    return `That GSTIN is registered in ${registered.name} (${registered.gstCode}), not ${own.name} (${own.gstCode}).`
  }
  return null
}

// ── Number series ───────────────────────────────────────────────────────────────────────────────────────────────────

export const NUMBER_SERIES_KINDS = ['receipt', 'tc', 'invoice'] as const
export type NumberSeriesKind = (typeof NUMBER_SERIES_KINDS)[number]

export const NUMBER_SERIES_LABEL: Record<NumberSeriesKind, string> = {
  receipt: 'Fee receipts',
  tc: 'Transfer certificates',
  invoice: 'Invoices',
}

/** Receipts match the demo school's AY26-0187 series. */
export const DEFAULT_NUMBER_FORMATS: Record<NumberSeriesKind, string> = {
  receipt: 'AY{YY}-{SEQ4}',
  tc: 'TC/{FY}/{SEQ3}',
  invoice: 'INV/{FY}/{SEQ4}',
}

export const NUMBER_FORMAT_MAX = 30
const TOKEN = /\{([A-Z0-9]+)\}/g

/** What is wrong with a number format; null when fine. Parts: {YY} 26, {YYYY} 2026, {FY} 2026-27, {SEQn} 0001. */
export function numberFormatProblem(format: string): string | null {
  if (format.length > NUMBER_FORMAT_MAX) return `Keep it to ${NUMBER_FORMAT_MAX} characters or fewer.`
  if (!/^[A-Z0-9/{}-]+$/.test(format)) return 'Use capital letters, digits, / - and the parts in braces only.'
  const parts = [...format.matchAll(TOKEN)].map((m) => m[1]!)
  const unknown = parts.find((p) => !/^(YY|YYYY|FY|SEQ[1-8])$/.test(p))
  if (unknown) return `Unknown part {${unknown}}. Use {YY}, {YYYY}, {FY} or {SEQ4}.`
  if (format.replace(TOKEN, '').match(/[{}]/)) return 'Close every part with a brace: {SEQ4}.'
  const seq = parts.filter((p) => p.startsWith('SEQ')).length
  if (seq === 0) return 'Include the running number: {SEQ4} (or {SEQ1} to {SEQ8}).'
  if (seq > 1) return 'Use the running number only once.'
  return null
}

/** The number `n` of a series in a financial year ("2026-27"): formatSeriesNumber('AY{YY}-{SEQ4}', ..., 1) → AY26-0001. */
export function formatSeriesNumber(format: string, financialYear: string, n: number): string {
  const startYear = financialYear.slice(0, 4)
  return format.replace(TOKEN, (_, part: string) => {
    if (part === 'YY') return startYear.slice(2)
    if (part === 'YYYY') return startYear
    if (part === 'FY') return financialYear
    return String(n).padStart(Number(part.slice(3)), '0')
  })
}

// ── The seed ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface OnboardingSeed {
  academicYear: { id: string; label: string; startsOn: string; endsOn: string }
  classes: { id: string; name: string; sortOrder: number }[]
  sections: { id: string; classId: string; name: string }[]
  subjects: { id: string; name: string; code: string; shortName: string | null }[]
  holidays: { id: string; date: string; name: string; kind: HolidayKind }[]
  templates: {
    id: string
    key: string
    name: string
    use: string
    title: string
    variables: string[]
    bodies: Record<TemplateLanguage, string>
  }[]
  numberSeries: { id: string; kind: NumberSeriesKind; financialYear: string; nextValue: number }[]
}

/** Everything a new school starts with, as rows (ids from `ids`, so the API can use UUID v7). */
export function buildOnboardingSeed(input: {
  board: BoardKey
  state: string
  classTemplate: string
  yearLabel: string
  ids: () => string
}): OnboardingSeed {
  const template = classTemplate(input.classTemplate)
  if (!template) throw new Error(`unknown class template ${input.classTemplate}`)
  const startYear = Number(input.yearLabel.slice(0, 4))
  const classes = template.classes.map((name, i) => ({ id: input.ids(), name, sortOrder: i + 1 }))
  return {
    academicYear: {
      id: input.ids(),
      label: input.yearLabel,
      startsOn: `${startYear}-04-01`,
      endsOn: `${startYear + 1}-03-31`,
    },
    classes,
    sections: classes.flatMap((c) => template.sections.map((name) => ({ id: input.ids(), classId: c.id, name }))),
    subjects: subjectsFor(input.board, input.state, template.classes).map((s) => ({
      id: input.ids(),
      name: s.name,
      code: s.code,
      shortName: s.shortName ?? null,
    })),
    holidays: holidaysFor(input.state, input.yearLabel).map((h) => ({ id: input.ids(), ...h })),
    templates: DEFAULT_MESSAGE_TEMPLATES.map((t) => ({
      id: input.ids(),
      key: t.id,
      name: t.name,
      use: t.use,
      title: t.title,
      variables: [...t.variables],
      bodies: { ...t.bodies },
    })),
    numberSeries: NUMBER_SERIES_KINDS.map((kind) => ({
      id: input.ids(),
      kind,
      financialYear: input.yearLabel,
      nextValue: 1,
    })),
  }
}

// ── Platform settings per school ────────────────────────────────────────────────────────────────────────────────────

/** Brand colours a school may pick: the design system's role accents (CLAUDE.md "Role accents"). */
export const BRAND_ACCENTS = ['admin', 'principal', 'teacher', 'parent', 'accountant'] as const
export type BrandAccent = (typeof BRAND_ACCENTS)[number]
export const BRAND_ACCENT_LABEL: Record<BrandAccent, string> = {
  admin: 'Blue',
  principal: 'Indigo',
  teacher: 'Teal',
  parent: 'Rose',
  accountant: 'Green',
}

/** The languages the app and messages come in (the template languages). English is always on. */
export const SCHOOL_LANGUAGES = ['en', 'hi', 'kn', 'te'] as const satisfies readonly TemplateLanguage[]
export type SchoolLanguage = (typeof SCHOOL_LANGUAGES)[number]
export const SCHOOL_LANGUAGE_LABEL: Record<SchoolLanguage, string> = {
  en: 'English',
  hi: 'Hindi',
  kn: 'Kannada',
  te: 'Telugu',
}

/** Paid channels; push and in-app messages are always on and free. */
export const MESSAGING_CHANNELS = ['sms', 'whatsapp'] as const
export type MessagingChannel = (typeof MESSAGING_CHANNELS)[number]
export const MESSAGING_CHANNEL_LABEL: Record<MessagingChannel, string> = { sms: 'SMS', whatsapp: 'WhatsApp' }

export const DEFAULT_MARKUP_PCT = 20
export const MAX_WHITELIST_ENTRIES = 50

export interface PlatformSchoolSettings {
  branding: {
    accent: BrandAccent
    /** The logo, once file storage arrives (Prompt 9's FileStore); null until then. */
    logoUrl: string | null
  }
  gradingScheme: GradingSchemeKey
  numberFormats: Record<NumberSeriesKind, string>
  languages: SchoolLanguage[]
  channels: MessagingChannel[]
  /** The most the school's SMS and WhatsApp may cost in a month, in paise (0: none). */
  messagingCapPaise: number
  /** Added to the provider's cost when billing the school, in whole percent. */
  markupPct: number
  /** Staging and UAT send only to these (E.164 phones and lowercase emails). */
  uatWhitelist: { phones: string[]; emails: string[] }
  /**
   * The payment gateway mode the platform configures (Prompt 11). The gateway runs in it only once the school is live:
   * UAT, Handover and every earlier state force test mode, and a training sandbox is always test
   * (shared/uat.ts effectivePaymentMode; the database computes the same, schools.payment_mode_effective).
   */
  paymentMode: PaymentMode
}

export type PlatformSchoolSettingsUpdate = Partial<Omit<PlatformSchoolSettings, 'branding'>> & {
  branding?: { accent: BrandAccent }
}

/** GET /api/platform/schools/:id/settings: the settings and the first admin's invite, if any. */
export interface PlatformSchoolSettingsView {
  settings: PlatformSchoolSettings
  adminInvite: {
    name: string
    channel: 'email' | 'phone'
    /** 'link': copied for the platform owner to share by hand (nothing was sent). */
    delivery: 'sent' | 'link'
    sentAt: string
    expiresAt: string
    status: 'pending' | 'accepted' | 'expired'
  } | null
  /** The mode the payment gateway actually runs in now. */
  paymentModeEffective: PaymentMode
  /** A training sandbox: its payment mode is always test. */
  isTraining: boolean
}

// ── Onboarding contracts ────────────────────────────────────────────────────────────────────────────────────────────

export interface SubdomainAvailability {
  subdomain: string
  available: boolean
  /** Why not, in words. */
  problem: string | null
}

export interface OnboardSchoolRequest {
  /** Made by the wizard when it opens, so a retried Create finds the school it already made. */
  schoolId: string
  name: string
  board: BoardKey
  city: string
  state: string
  address: string
  gstin?: string
  contactPhone: string
  contactEmail: string
  subdomain: string
  plan: 'monthly' | 'annual'
  monthlyPricePaise: number
  annualDiscountPct: number
  /** v1 modules switched off (all are on by default); v1.1 modules are off and can't be switched on. */
  modulesOff: ModuleKey[]
  classTemplate: string
  admin: { name: string; channel: 'email' | 'phone'; email?: string; phone?: string }
  /** Move to Setup straight away, so the invited admin can sign in (Draft schools can't be signed in to). */
  startSetup: boolean
}

export interface OnboardSchoolResponse {
  schoolId: string
  subdomain: string
  lifecycleState: LifecycleState
  /** False when this request had already created the school (a retry). */
  created: boolean
  seeded: {
    classes: number
    sections: number
    subjects: number
    holidays: number
    templates: number
    numberSeries: number
  }
  invite: { channel: 'email' | 'phone'; expiresAt: string } | null
  /**
   * Set when the school moved to Setup but no invite was made because nothing here can deliver on the admin's channel
   * (production with no provider): the owner copies a link from the school's Settings tab instead.
   */
  inviteNotSent?: 'channel_not_configured'
}

export interface AdminInviteRequest {
  name: string
  channel: 'email' | 'phone'
  email?: string
  phone?: string
}

export interface AdminInviteResponse {
  staffId: string
  channel: 'email' | 'phone'
  expiresAt: string
}

/** POST /api/platform/schools/:id/admin-invite/link: the same invite, nothing sent; the link is returned this once. */
export interface AdminInviteLinkResponse extends AdminInviteResponse {
  name: string
  link: string
}

// ── The school's own setup and profile ──────────────────────────────────────────────────────────────────────────────

/** The setup wizard's steps, in order (src/pages/admin/settings/setup/steps.tsx SETUP_STEP_LABELS). */
export const SETUP_STEPS = ['profile', 'year', 'classes', 'staff', 'students', 'fees', 'messages'] as const
export type SetupStep = (typeof SETUP_STEPS)[number]

export interface SetupProgress {
  /** Completed steps in a row from the first: the wizard opens at the next one. */
  done: number
  total: number
  steps: Partial<Record<SetupStep, { completedAt: string; data: Record<string, unknown> }>>
  /** What the school was seeded with, for the steps that show it. */
  structure: {
    board: string | null
    classes: { name: string; sections: string[] }[]
    subjects: string[]
    staff: number
    students: number
    /** The platform's choices: which paid channels and languages the school has. */
    channels: MessagingChannel[]
    languages: SchoolLanguage[]
  }
}

/** Completed steps in a row from the first. */
export function setupDone(completed: ReadonlySet<string>): number {
  let n = 0
  while (n < SETUP_STEPS.length && completed.has(SETUP_STEPS[n]!)) n++
  return n
}

export interface SchoolProfileData {
  name: string
  board: string
  academicYear: string
  /** The school's academic years, newest first. */
  academicYears: string[]
  address: string
  phone: string
  email: string
  website: string
  financialYear: 'apr-mar' | 'jan-dec'
  languages: string[]
}
