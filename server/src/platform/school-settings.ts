// A school's settings on the platform side (Prompt 8; PRD PLAT-5): branding (the role-accent colour; the logo waits
// for Prompt 9's FileStore), grading scheme, number formats, languages, paid messaging channels, the monthly cap, the
// markup and the UAT whitelist. They are schools columns only platform_app may change (migration 0008); the school
// reads them. Each change writes one platform_audit row (school.settings_changed) with the changed keys before and
// after, in the same transaction. The whitelist is audited as counts, not the numbers and addresses themselves.
import { sql } from 'drizzle-orm'
import {
  BRAND_ACCENTS,
  DEFAULT_NUMBER_FORMATS,
  MAX_WHITELIST_ENTRIES,
  MESSAGING_CHANNELS,
  NUMBER_SERIES_KINDS,
  NUMBER_SERIES_LABEL,
  numberFormatProblem,
  SCHOOL_LANGUAGES,
  type BrandAccent,
  type MessagingChannel,
  type NumberSeriesKind,
  type PlatformSchoolSettings,
  type PlatformSchoolSettingsUpdate,
  type PlatformSchoolSettingsView,
  type SchoolLanguage,
} from '@shared/onboarding'
import { GRADING_SCHEME_KEYS, type GradingSchemeKey } from '@shared/onboarding-catalog'
import { PAYMENT_MODES, type PaymentMode } from '@shared/uat'
import { normalizeEmail, normalizePhone } from '../auth/phone'
import type { PlatformTx } from '../db/school-scope'
import { AppError } from '../lib/errors'
import { requireOwner } from './onboarding'

type SettingsRow = {
  brand_accent: string
  logo_key: string | null
  grading_scheme: string
  number_formats: Record<string, string> | null
  languages: string[]
  messaging_channels: string[]
  messaging_cap_paise: string | number
  messaging_markup_pct: number
  uat_whitelist: { phones?: unknown; emails?: unknown } | null
  payment_mode: string
  payment_mode_effective: string
  is_training: boolean
}

const invalid = (path: string, message: string) =>
  new AppError('validation_failed', message, { details: [{ path, message, code: 'custom' }] })
const notFound = () => new AppError('not_found', 'There is no such school.')

const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const oneOf = <T extends string>(list: readonly T[], v: string, fallback: T) =>
  (list as readonly string[]).includes(v) ? (v as T) : fallback

function toSettings(r: SettingsRow): PlatformSchoolSettings {
  const formats = r.number_formats ?? {}
  return {
    branding: { accent: oneOf<BrandAccent>(BRAND_ACCENTS, r.brand_accent, 'admin'), logoUrl: null },
    gradingScheme: oneOf<GradingSchemeKey>(GRADING_SCHEME_KEYS, r.grading_scheme, 'cbse'),
    numberFormats: Object.fromEntries(
      NUMBER_SERIES_KINDS.map((k) => [k, formats[k] ?? DEFAULT_NUMBER_FORMATS[k]]),
    ) as Record<NumberSeriesKind, string>,
    languages: r.languages.filter((l): l is SchoolLanguage => (SCHOOL_LANGUAGES as readonly string[]).includes(l)),
    channels: r.messaging_channels.filter((c): c is MessagingChannel =>
      (MESSAGING_CHANNELS as readonly string[]).includes(c),
    ),
    messagingCapPaise: Number(r.messaging_cap_paise),
    markupPct: r.messaging_markup_pct,
    uatWhitelist: { phones: strings(r.uat_whitelist?.phones), emails: strings(r.uat_whitelist?.emails) },
    paymentMode: oneOf<PaymentMode>(PAYMENT_MODES, r.payment_mode, 'test'),
  }
}

async function loadRow(tx: PlatformTx, schoolId: string, forUpdate = false): Promise<SettingsRow> {
  const { rows } = await tx.execute<SettingsRow>(sql`
    SELECT brand_accent, logo_key, grading_scheme, number_formats, languages, messaging_channels,
           messaging_cap_paise, messaging_markup_pct, uat_whitelist, payment_mode, payment_mode_effective, is_training
      FROM schools WHERE id = ${schoolId} ${forUpdate ? sql`FOR UPDATE` : sql``}`)
  if (!rows[0]) throw notFound()
  return rows[0]
}

export async function schoolSettingsView(
  tx: PlatformTx,
  schoolId: string,
  now: Date,
): Promise<PlatformSchoolSettingsView> {
  const row = await loadRow(tx, schoolId)
  const settings = toSettings(row)
  const { rows } = await tx.execute<{
    name: string
    channel: 'email' | 'phone'
    delivery: 'sent' | 'link'
    created_at: Date
    expires_at: Date
    accepted_at: Date | null
    revoked_at: Date | null
  }>(sql`
    SELECT st.name, i.channel, i.delivery, i.created_at, i.expires_at, i.accepted_at, i.revoked_at
      FROM staff_invites i JOIN staff st ON st.school_id = i.school_id AND st.id = i.staff_id
     WHERE i.school_id = ${schoolId} AND i.created_by_platform IS NOT NULL
     ORDER BY i.created_at DESC, i.id DESC
     LIMIT 1`)
  const invite = rows[0]
  return {
    settings,
    adminInvite: invite
      ? {
          name: invite.name,
          channel: invite.channel,
          delivery: invite.delivery,
          sentAt: new Date(invite.created_at).toISOString(),
          expiresAt: new Date(invite.expires_at).toISOString(),
          status: invite.accepted_at
            ? 'accepted'
            : invite.revoked_at || new Date(invite.expires_at).getTime() <= now.getTime()
              ? 'expired'
              : 'pending',
        }
      : null,
    paymentModeEffective: oneOf<PaymentMode>(PAYMENT_MODES, row.payment_mode_effective, 'test'),
    isTraining: row.is_training,
  }
}

/** The update, checked and normalised (phones to E.164, emails lowercased, both deduplicated). */
export function normaliseUpdate(update: PlatformSchoolSettingsUpdate): PlatformSchoolSettingsUpdate {
  const out: PlatformSchoolSettingsUpdate = { ...update }
  if (update.numberFormats) {
    for (const kind of NUMBER_SERIES_KINDS) {
      const format = update.numberFormats[kind]
      const problem = format === undefined ? 'Enter a format.' : numberFormatProblem(format)
      if (problem) throw invalid(`numberFormats.${kind}`, `${NUMBER_SERIES_LABEL[kind]}: ${problem}`)
    }
  }
  if (update.languages) {
    if (!update.languages.includes('en')) throw invalid('languages', 'English is always on.')
    out.languages = SCHOOL_LANGUAGES.filter((l) => update.languages!.includes(l))
  }
  if (update.channels) out.channels = MESSAGING_CHANNELS.filter((c) => update.channels!.includes(c))
  if (update.uatWhitelist) {
    const phones: string[] = []
    update.uatWhitelist.phones.forEach((p, i) => {
      const phone = normalizePhone(p)
      if (!phone) throw invalid(`uatWhitelist.phones.${i}`, `Number ${i + 1} isn’t a 10-digit mobile number.`)
      if (!phones.includes(phone)) phones.push(phone)
    })
    const emails: string[] = []
    update.uatWhitelist.emails.forEach((e, i) => {
      const email = normalizeEmail(e)
      if (!email) throw invalid(`uatWhitelist.emails.${i}`, `Email ${i + 1} isn’t an email address.`)
      if (!emails.includes(email)) emails.push(email)
    })
    if (phones.length > MAX_WHITELIST_ENTRIES || emails.length > MAX_WHITELIST_ENTRIES) {
      throw invalid('uatWhitelist', `At most ${MAX_WHITELIST_ENTRIES} numbers and ${MAX_WHITELIST_ENTRIES} emails.`)
    }
    out.uatWhitelist = { phones, emails }
  }
  return out
}

/** What the audit keeps: the whitelist as counts. */
function auditable(s: Partial<PlatformSchoolSettings>): Record<string, unknown> {
  const { uatWhitelist, ...rest } = s
  return uatWhitelist
    ? { ...rest, uatWhitelist: { phones: uatWhitelist.phones.length, emails: uatWhitelist.emails.length } }
    : rest
}

export async function updateSchoolSettings(
  tx: PlatformTx,
  input: {
    schoolId: string
    update: PlatformSchoolSettingsUpdate
    platformUserId: string
    requestId: string
    now: Date
  },
): Promise<PlatformSchoolSettingsView> {
  await requireOwner(tx, input.platformUserId, 'change a school’s settings')
  const beforeRow = await loadRow(tx, input.schoolId, true)
  const before = toSettings(beforeRow)
  const update = normaliseUpdate(input.update)
  // A training sandbox is never live: its payment gateway stays in test mode (the database refuses nothing here, since
  // payment_mode_effective is test for a sandbox anyway, but saying "live" for one would only mislead).
  if (update.paymentMode === 'live' && beforeRow.is_training) {
    throw invalid('paymentMode', 'A training sandbox always runs payments in test mode.')
  }
  const after: PlatformSchoolSettings = {
    ...before,
    ...update,
    branding: update.branding ? { ...before.branding, accent: update.branding.accent } : before.branding,
  }
  const changed = (Object.keys(after) as (keyof PlatformSchoolSettings)[]).filter(
    (k) => JSON.stringify(after[k]) !== JSON.stringify(before[k]),
  )
  if (changed.length) {
    await tx.execute(sql`
      UPDATE schools SET
        brand_accent = ${after.branding.accent},
        grading_scheme = ${after.gradingScheme},
        number_formats = ${JSON.stringify(after.numberFormats)}::jsonb,
        languages = ${sql`ARRAY[${sql.join(
          after.languages.map((l) => sql`${l}`),
          sql`, `,
        )}]::text[]`},
        messaging_channels = ${
          after.channels.length
            ? sql`ARRAY[${sql.join(
                after.channels.map((c) => sql`${c}`),
                sql`, `,
              )}]::text[]`
            : sql`'{}'::text[]`
        },
        messaging_cap_paise = ${after.messagingCapPaise},
        messaging_markup_pct = ${after.markupPct},
        uat_whitelist = ${JSON.stringify(after.uatWhitelist)}::jsonb,
        payment_mode = ${after.paymentMode}
      WHERE id = ${input.schoolId}`)
    const pick = (s: PlatformSchoolSettings) => auditable(Object.fromEntries(changed.map((k) => [k, s[k]])))
    await tx.execute(sql`
      INSERT INTO platform_audit (id, realm, actor_type, actor_id, action, entity_type, entity_id, school_id, before,
                                  after, request_id)
      VALUES (gen_random_uuid(), 'platform', 'platform', ${input.platformUserId}, 'school.settings_changed', 'school',
              ${input.schoolId}, ${input.schoolId}, ${JSON.stringify(pick(before))}::jsonb,
              ${JSON.stringify(pick(after))}::jsonb, ${input.requestId.slice(0, 128)})`)
  }
  return schoolSettingsView(tx, input.schoolId, input.now)
}
