// Who a circular reaches (Prompt 22; COM-1), resolved inside the school's transaction (RLS) when it is estimated and
// when it is sent:
//
//   all_parents, class, section, class_range   every guardian of an active student enrolled (active) in this year's
//                                              matching sections: ONE recipient per guardian, listing every child the
//                                              audience covers (a parent of 10-A and 6-B gets one "All parents"
//                                              circular). Two guardian records with the same phone are one person.
//   all_staff                                  every staff member who hasn't left. Staff notices never reach parents.
//   custom                                     each number once; a number that is a guardian's is that guardian (so
//                                              they also see it in the app, for their children).
//   route                                      transport routes aren't on the API yet (v1.1): refused.
//
// Each recipient carries their account (if they have signed in: they get the circular in the app and the bell), their
// language, and the paid channel they would get (shared/circulars.ts paidChannelFor: WhatsApp when the circular uses it
// and they have it, else SMS if chosen). Staff are taken to have WhatsApp, as the console has always said.
import { sql } from 'drizzle-orm'
import {
  audienceLabel,
  paidChannelFor,
  type AudienceKind,
  type CircularAudience,
  type CircularChannel,
} from '@shared/circulars'
import { staffAccounts } from '../auth/circular-accounts'
import { parentAccountsByPhone } from '../auth/push-recipients'
import type { SchoolScope } from '../db/school-scope'
import { AppError } from '../lib/errors'

export interface ResolvedRecipient {
  kind: 'parent' | 'staff' | 'number'
  guardianId: string | null
  staffId: string | null
  /** The number a paid message goes to (E.164), if any. */
  phone: string | null
  email: string | null
  name: string
  /** "Parent of Rahul Sharma · 10-A", a designation, or the masked number: for the Sent panel. */
  detail: string
  studentIds: string[]
  /** The account that sees it in the app, if they have one. */
  userId: string | null
  language: string
  paidChannel: 'whatsapp' | 'sms' | null
}

export interface ResolvedAudience {
  label: string
  /** audience_value: the class, "10-A", "6-10" or the route's id. */
  value: string | null
  recipients: ResolvedRecipient[]
}

type GuardianRow = {
  guardian_id: string
  name: string
  phone: string
  email: string | null
  language: string
  has_whatsapp: boolean
  student_ids: string[]
  first_child: string
  first_section: string
}

const CLASS_NAME = /^[A-Za-z0-9]{1,10}$/
const SECTION_NAME = /^[A-Za-z0-9]{1,10}$/

/** The SQL filter on this year's sections (aliases cl, sec) for a parents' audience. */
function sectionFilter(audience: CircularAudience) {
  switch (audience.kind) {
    case 'all_parents':
      return sql`TRUE`
    case 'class':
      return sql`cl.name = ${audience.className}`
    case 'section':
      return sql`cl.name = ${audience.className} AND sec.name = ${audience.sectionName}`
    case 'class_range':
      // Numbered classes ("6" to "10"): by number, so "10" sorts after "9".
      return sql`(CASE WHEN cl.name ~ '^[0-9]{1,2}$' THEN cl.name::int END) BETWEEN ${Number(audience.from)} AND ${Number(audience.to)}`
    default:
      return sql`FALSE`
  }
}

/** Checks the audience's shape beyond what zod can (names, ranges), and that it exists in the school. */
async function checkAudience(scope: SchoolScope, audience: CircularAudience): Promise<string | null> {
  switch (audience.kind) {
    case 'class': {
      if (!CLASS_NAME.test(audience.className)) throw new AppError('bad_request', 'Choose a class.')
      return audience.className
    }
    case 'section': {
      if (!CLASS_NAME.test(audience.className) || !SECTION_NAME.test(audience.sectionName)) {
        throw new AppError('bad_request', 'Choose a section.')
      }
      const { rows } = await scope.tx.execute<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM sections sec
          JOIN classes cl ON cl.school_id = sec.school_id AND cl.id = sec.class_id
          JOIN academic_years y ON y.school_id = sec.school_id AND y.id = sec.academic_year_id AND y.id = (SELECT app_year_id())
         WHERE cl.name = ${audience.className} AND sec.name = ${audience.sectionName}`)
      if (!rows[0]?.n) throw new AppError('not_found', 'That section is not set up this year.')
      return `${audience.className}-${audience.sectionName}`
    }
    case 'class_range': {
      const from = Number(audience.from)
      const to = Number(audience.to)
      if (!/^\d{1,2}$/.test(audience.from) || !/^\d{1,2}$/.test(audience.to) || from > to) {
        throw new AppError('bad_request', 'Choose a range of classes.')
      }
      return `${from}-${to}`
    }
    case 'route':
      throw new AppError(
        'module_unavailable',
        'Transport routes are not on School OS yet, so a route can’t be chosen. Choose the classes instead.',
      )
    default:
      return null
  }
}

const lastFour = (phone: string) => `••••${phone.replace(/\D/g, '').slice(-4)}`

async function parentsOf(scope: SchoolScope, audience: CircularAudience): Promise<GuardianRow[]> {
  const { rows } = await scope.tx.execute<GuardianRow>(sql`
    SELECT g.id AS guardian_id, g.name, g.phone, g.email, g.language, g.has_whatsapp,
           array_agg(DISTINCT s.id ORDER BY s.id) AS student_ids,
           min(s.first_name || coalesce(' ' || s.last_name, '')) AS first_child,
           min(cl.name || '-' || sec.name) AS first_section
      FROM enrolments e
      JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.id = (SELECT app_year_id())
      JOIN sections sec ON sec.school_id = e.school_id AND sec.id = e.section_id
      JOIN classes cl ON cl.school_id = sec.school_id AND cl.id = sec.class_id
      JOIN students s ON s.school_id = e.school_id AND s.id = e.student_id AND s.status = 'active'
      JOIN student_guardians sg ON sg.school_id = s.school_id AND sg.student_id = s.id
      JOIN guardians g ON g.school_id = sg.school_id AND g.id = sg.guardian_id
     WHERE e.status = 'active' AND ${sectionFilter(audience)}
     GROUP BY g.id
     ORDER BY g.phone, g.id`)
  return rows
}

/** One recipient per person: guardian records sharing a phone are one parent (their children merged). */
function oneCopyPerPerson(rows: GuardianRow[]): GuardianRow[] {
  const byPhone = new Map<string, GuardianRow>()
  for (const row of rows) {
    const seen = byPhone.get(row.phone)
    if (!seen) byPhone.set(row.phone, { ...row, student_ids: [...row.student_ids] })
    else seen.student_ids = [...new Set([...seen.student_ids, ...row.student_ids])].sort()
  }
  return [...byPhone.values()]
}

/** Resolves an audience to the people it reaches now (see the header), in a stable order. */
export async function resolveAudience(
  scope: SchoolScope,
  audience: CircularAudience,
  chosen: readonly CircularChannel[],
): Promise<ResolvedAudience> {
  const value = await checkAudience(scope, audience)
  // Only the paid channels the school has: with WhatsApp off, a parent on WhatsApp gets the SMS fallback (if chosen)
  // rather than a message the gateway would turn away.
  const { rows: school } = await scope.tx.execute<{ messaging_channels: string[] | null }>(
    sql`SELECT messaging_channels FROM schools WHERE id = ${scope.schoolId}`,
  )
  const on = new Set(school[0]?.messaging_channels ?? [])
  const channels = chosen.filter((c) => c === 'push' || on.has(c))
  const label = audienceLabel(audience)

  if (audience.kind === 'all_staff') {
    const { rows } = await scope.tx.execute<{
      id: string
      name: string
      designation: string | null
      phone: string | null
      email: string | null
    }>(sql`SELECT id, name, designation, phone, email FROM staff WHERE status <> 'left' ORDER BY name, id`)
    const accounts = new Map(
      (
        await staffAccounts(
          scope,
          rows.map((r) => r.id),
        )
      ).map((a) => [a.staffId, a.userId]),
    )
    return {
      label,
      value,
      recipients: rows.map((r) => ({
        kind: 'staff',
        guardianId: null,
        staffId: r.id,
        phone: r.phone,
        email: r.email,
        name: r.name,
        detail: r.designation ?? 'Staff',
        studentIds: [],
        userId: accounts.get(r.id) ?? null,
        language: 'en',
        paidChannel: r.phone ? paidChannelFor(channels, true) : null,
      })),
    }
  }

  if (audience.kind === 'custom') {
    const phones = [...new Set(audience.phones)]
    // A number that is a guardian's: that guardian, with their children (so it is in their app too).
    const { rows: guardians } = phones.length
      ? await scope.tx.execute<GuardianRow>(sql`
          SELECT g.id AS guardian_id, g.name, g.phone, g.email, g.language, g.has_whatsapp,
                 coalesce(array_agg(DISTINCT s.id ORDER BY s.id) FILTER (WHERE s.id IS NOT NULL), '{}') AS student_ids,
                 coalesce(min(s.first_name || coalesce(' ' || s.last_name, '')), '') AS first_child,
                 '' AS first_section
            FROM guardians g
            LEFT JOIN student_guardians sg ON sg.school_id = g.school_id AND sg.guardian_id = g.id
            LEFT JOIN students s ON s.school_id = sg.school_id AND s.id = sg.student_id AND s.status = 'active'
           WHERE g.phone = ANY(${sql.param(phones)}::text[])
           GROUP BY g.id
           ORDER BY g.phone, g.id`)
      : { rows: [] as GuardianRow[] }
    const guardianOf = new Map(oneCopyPerPerson(guardians).map((g) => [g.phone, g]))
    const accounts = await parentAccountsByPhone(scope, [...guardianOf.keys()])
    const accountOf = new Map(accounts.map((a) => [a.phone, a.userId]))
    return {
      label,
      value,
      recipients: phones.map((phone) => {
        const g = guardianOf.get(phone)
        return {
          kind: 'number',
          guardianId: g?.guardian_id ?? null,
          staffId: null,
          phone,
          email: g?.email ?? null,
          name: g?.name ?? lastFour(phone),
          detail: g ? `Parent · ${lastFour(phone)}` : 'Custom list',
          studentIds: g?.student_ids ?? [],
          userId: g ? (accountOf.get(phone) ?? null) : null,
          language: g?.language ?? 'en',
          // Whether a number on a list has WhatsApp isn't known: WhatsApp if chosen, else SMS.
          paidChannel: paidChannelFor(channels, g ? g.has_whatsapp : true),
        }
      }),
    }
  }

  const parents = oneCopyPerPerson(await parentsOf(scope, audience))
  const accounts = await parentAccountsByPhone(
    scope,
    parents.map((p) => p.phone),
  )
  const accountOf = new Map<string, string>()
  for (const a of accounts) if (!accountOf.has(a.phone)) accountOf.set(a.phone, a.userId)
  return {
    label,
    value,
    recipients: parents.map((p) => ({
      kind: 'parent',
      guardianId: p.guardian_id,
      staffId: null,
      phone: p.phone,
      email: p.email,
      name: p.name,
      detail:
        p.student_ids.length > 1
          ? `Parent of ${p.student_ids.length} children`
          : `Parent of ${p.first_child} · ${p.first_section}`,
      studentIds: p.student_ids,
      userId: accountOf.get(p.phone) ?? null,
      language: p.language,
      paidChannel: paidChannelFor(channels, p.has_whatsapp),
    })),
  }
}

/** The circular's audience as stored, back to the shape audience.ts resolves. */
export function audienceOfRow(row: {
  audience_kind: AudienceKind
  audience_value: string | null
  custom_phones: string[] | null
}): CircularAudience {
  const value = row.audience_value ?? ''
  switch (row.audience_kind) {
    case 'class':
      return { kind: 'class', className: value }
    case 'section': {
      const dash = value.lastIndexOf('-')
      return { kind: 'section', className: value.slice(0, dash), sectionName: value.slice(dash + 1) }
    }
    case 'class_range': {
      const [from = '', to = ''] = value.split('-')
      return { kind: 'class_range', from, to }
    }
    case 'route':
      return { kind: 'route', routeId: value }
    case 'custom':
      return { kind: 'custom', phones: row.custom_phones ?? [] }
    default:
      return { kind: row.audience_kind }
  }
}
