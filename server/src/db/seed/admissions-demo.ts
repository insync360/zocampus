// Local sample data for Admissions field visits (native app Phase 4, "Done for Phase 4 when"): one real-data school
// with Admissions on, a sales executive (Kiran), a teacher with the "Admissions visits" switch, and leads and visits
// to look at in the website's pipeline, Visits tab and Scoreboard, and in the app. A developer's machine only: it
// runs inside the usage demo (seed-cli: DEMO_PLATFORM_PASSWORD, usageDemoAllowed), on Pilot School One, a school that
// is not the demo school (that stays on its mock data) and that people can sign in to (it is Live).
//
// Everything has a fixed id (seedId), so a re-seed updates the same rows, back to the seeded state, with dates moved
// to the seed's clock: follow-ups today and overdue, visits in the last two days. Nothing is sent to anyone: the
// families' phones are +91 60000 000nn and the new staff's +91 55555 9nnnn (no SMS or WhatsApp provider delivers to
// them, and sign-in refuses a 55555 number), emails are @<school>.example.com (RFC 2606).
import { getTableColumns, sql, type SQL } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { CONSENT_VERSION, defaultAdmissionYear } from '@shared/admissions-field'
import type { SchoolRole } from '@shared/auth'
import { istDayOf, shiftDay } from '@shared/usage'
import type { PasswordHasher } from '../../auth/password'
import { visitPhotoKey } from '../../admissions/photos'
import { admissionLeadNotes, admissionLeads, admissionVisits } from '../admissions-schema'
import { auditLog } from '../core-schema'
import type { Database } from '../pool'
import { withSchool } from '../school-scope'
import type { SeedData } from './data'
import { seedId } from './ids'
import { seedSchoolUsers } from './users'
import { DEVICE, LEADS, NOTES, VISITS } from './admissions-demo-data'

/** The people Admissions needs that a synthetic school lacks: the front office, a counsellor and Kiran. */
export function withAdmissionsStaff(data: SeedData): SeedData {
  const domain = `${data.school.subdomain}.example.com`
  const person = (key: string, employeeId: string, name: string, designation: string, n: number) => ({
    key,
    employeeId,
    name,
    type: 'non-teaching' as const,
    department: 'Administration',
    designation,
    joiningDate: '2026-06-01',
    basicPay: 22_000,
    phone: `+91 55555 ${90_000 + n}`,
    email: `${key}@${domain}`,
    employmentType: 'Permanent' as const,
    status: 'Active' as const,
    reportingToKey: 'stf-head',
  })
  return {
    ...data,
    staff: [
      ...data.staff,
      person('stf-front', 'N-002', 'Lakshmi Prasanna', 'Front office executive', 1),
      person('stf-counsellor', 'N-003', 'Sravani Reddy', 'Admissions counsellor', 2),
      person('stf-kiran', 'N-004', 'Kiran Naidu', 'Sales executive', 3),
    ],
  }
}

/** Who signs in, by staff key (the school admin is the usage demo's office administrator). */
export const ADMISSIONS_PEOPLE: { staffKey: string; roles: SchoolRole[] }[] = [
  { staffKey: 'stf-office', roles: ['admin'] },
  { staffKey: 'stf-head', roles: ['principal'] },
  { staffKey: 'stf-front', roles: ['front_office'] },
  { staffKey: 'stf-counsellor', roles: ['counsellor'] },
  { staffKey: 'stf-kiran', roles: ['sales_executive'] },
  { staffKey: 'stf-t1', roles: ['teacher'] },
  // Teacher Two recorded visits in the app until the switch went off (2 hours before the seed's clock).
  { staffKey: 'stf-t2', roles: ['teacher'] },
]

export interface AdmissionsDemoResult {
  leads: number
  visits: number
  notes: number
  photos: number
  [key: string]: number
}

/**
 * Turns Admissions on at the school, gives its people sign-ins (passwords only when `staffPassword` is given), switches
 * Teacher One's "Admissions visits" on (and Teacher Two's off, 2 hours ago), and writes the leads, notes and visits.
 * Refuses the demo school. The school must already be loaded with withAdmissionsStaff's people.
 */
export async function seedAdmissionsDemo(
  app: Database,
  input: {
    schoolId: string
    schoolKey: string
    now: Date
    hasher: PasswordHasher
    staffPassword?: string
  },
): Promise<AdmissionsDemoResult> {
  const { schoolId, schoolKey, now } = input
  const id = (kind: string, key: string) => seedId(schoolKey, `admissions-demo:${kind}:${key}`)
  const staffId = (key: string) => seedId(schoolKey, `staff:${key}`)

  // 1. The school: never the demo school; Admissions on (merged into its own switches, as Settings → Modules does).
  await withSchool(app, schoolId, async ({ tx }) => {
    const { rows } = await tx.execute<{ is_demo: boolean }>(sql`SELECT is_demo FROM schools WHERE id = ${schoolId}`)
    if (!rows[0]) throw new Error('admissions demo: the school is not loaded')
    if (rows[0].is_demo) throw new Error('admissions demo: refusing the demo school (it stays on its mock data)')
    await tx.execute(sql`
      UPDATE schools SET settings = jsonb_set(settings, '{modules}',
                                              coalesce(settings -> 'modules', '{}'::jsonb) || '{"adm": true}'::jsonb, true)
       WHERE id = ${schoolId}`)
  })

  // 2. Sign-ins, as the loader stored each person (E.164 phone, email).
  const people = await withSchool(app, schoolId, ({ tx }) =>
    tx.execute<{ id: string; name: string; phone: string | null; email: string | null }>(
      sql`SELECT id, name, phone, email FROM staff WHERE id = ANY(${sql.param(ADMISSIONS_PEOPLE.map((p) => staffId(p.staffKey)))}::uuid[])`,
    ),
  )
  const byId = new Map(people.rows.map((r) => [r.id, r]))
  const { userIds } = await seedSchoolUsers(
    app,
    schoolId,
    ADMISSIONS_PEOPLE.map(({ staffKey, roles }) => {
      const s = byId.get(staffId(staffKey))
      if (!s)
        throw new Error(`admissions demo: staff ${staffKey} is missing (load the school with withAdmissionsStaff)`)
      return {
        name: s.name,
        phone: s.phone,
        email: s.email,
        roles,
        staffId: s.id,
        ...(input.staffPassword ? { password: input.staffPassword } : {}),
      }
    }),
    { hasher: input.hasher, now },
  )
  const userOf = (staffKey: string) => userIds[ADMISSIONS_PEOPLE.findIndex((p) => p.staffKey === staffKey)]!
  const users = {
    admin: userOf('stf-office'),
    counsellor: userOf('stf-counsellor'),
    kiran: userOf('stf-kiran'),
    teacher: userOf('stf-t1'),
    teacher2: userOf('stf-t2'),
  }
  const owners = { kiran: staffId('stf-kiran'), teacher: staffId('stf-t1'), counsellor: staffId('stf-counsellor') }
  const visitors = { kiran: owners.kiran, teacher: owners.teacher, teacher2: staffId('stf-t2') }

  const today = istDayOf(now)
  const day = (offset: number | undefined) => (offset === undefined ? null : shiftDay(today, offset))
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000)
  const year = defaultAdmissionYear(now)
  const switchOffAt = ago(120)

  return withSchool(app, schoolId, async ({ tx }) => {
    // 3. The switches: Teacher One on; Teacher Two off since 2 hours ago (V9 was captured before that).
    await tx.execute(sql`UPDATE staff SET admissions_field = true, admissions_field_off_at = NULL
                          WHERE id = ${owners.teacher}::uuid`)
    await tx.execute(sql`UPDATE staff SET admissions_field = false, admissions_field_off_at = ${switchOffAt.toISOString()}::timestamptz
                          WHERE id = ${visitors.teacher2}::uuid`)

    // 4. Leads: back to the seeded state on every run.
    const leadRows = LEADS.map((l) => {
      const owner = l.owner ? owners[l.owner] : null
      // A field lead is made by its first visit: never after it.
      const firstVisit = Math.max(0, ...VISITS.filter((v) => v.lead === l.key).map((v) => v.capturedMinAgo))
      const createdAt = ago(Math.max(l.createdDaysAgo * 24 * 60 + 90, firstVisit))
      return {
        id: id('lead', l.key),
        schoolId,
        childName: l.child,
        classApplying: l.cls,
        parentName: l.parent,
        phoneE164: `+9160000000${String(l.n).padStart(2, '0')}`,
        area: l.area,
        pinCode: l.pin,
        address: l.address ?? null,
        currentSchool: l.currentSchool ?? null,
        source: l.source,
        stage: l.stage,
        lostReason: l.stage === 'lost' ? (l.lostReason ?? 'Not interested') : null,
        ownerId: owner,
        createdBy: users[l.createdBy],
        admissionYear: year,
        nextFollowUp: l.stage === 'admitted' || l.stage === 'lost' ? null : day(l.followUp),
        followUpTime: l.followUpTime ?? null,
        admittedOwnerId: l.stage === 'admitted' ? owner : null,
        admittedStudentId: null,
        reopened: false,
        anonymisedAt: null,
        createdAt,
        updatedAt: l.createdDaysAgo === 0 ? createdAt : ago(60),
      }
    })
    await tx
      .insert(admissionLeads)
      .values(leadRows)
      .onConflictDoUpdate({
        target: admissionLeads.id,
        set: excluded(admissionLeads, [
          'childName',
          'classApplying',
          'parentName',
          'phoneE164',
          'area',
          'pinCode',
          'address',
          'currentSchool',
          'source',
          'stage',
          'lostReason',
          'ownerId',
          'createdBy',
          'admissionYear',
          'nextFollowUp',
          'followUpTime',
          'admittedOwnerId',
          'admittedStudentId',
          'reopened',
          'anonymisedAt',
          'createdAt',
          'updatedAt',
        ]),
      })

    // The Admitted lead's move, as the office's Admitted button records it: the Scoreboard credits an admission by the
    // audit entry's time (src/admissions/scoreboard.ts). The log is append-only and stamps its own time, so one entry
    // per seed day (a fixed id per day): a re-seed the same day adds nothing.
    await tx
      .insert(auditLog)
      .values(
        LEADS.filter((l) => l.stage === 'admitted').map((l) => ({
          id: seedId(schoolKey, `admissions-demo:admitted:${l.key}:${today}`),
          schoolId,
          actorType: 'user' as const,
          actorId: users.counsellor,
          action: 'admission_lead.stage',
          entityType: 'admission_lead',
          entityId: id('lead', l.key),
          before: { stage: 'offered' },
          after: { stage: 'admitted' },
          requestId: 'seed:admissions-demo',
        })),
      )
      .onConflictDoNothing({ target: auditLog.id })

    // 5. Notes (text only: kept as they are once written).
    await tx
      .insert(admissionLeadNotes)
      .values(
        NOTES.map((n) => ({
          id: id('note', n.key),
          schoolId,
          leadId: id('lead', n.lead),
          authorId: users[n.by],
          body: n.body,
          createdAt: ago(n.minutesAgo),
        })),
      )
      .onConflictDoNothing({ target: admissionLeadNotes.id })

    // 6. Visits, with their flags as the API would have set them.
    const visitRows = VISITS.map((v) => {
      const captured = ago(v.capturedMinAgo)
      const received = v.receivedMinAgo === undefined ? new Date(captured.getTime() + 75_000) : ago(v.receivedMinAgo)
      const visitor = visitors[v.by]
      return {
        id: id('visit', v.key),
        schoolId,
        leadId: id('lead', v.lead),
        visitedBy: visitor,
        clientId: id('visit-client', v.key),
        deviceId: seedId(schoolKey, `admissions-demo:device:${DEVICE[v.by]}`),
        photoKey: v.photo ? visitPhotoKey(schoolId, visitor, id('visit-photo', v.key)) : null,
        photoDeletedAt: null,
        consentGiven: v.consent.given,
        consentParentName: v.consent.given ? v.consent.parent : null,
        consentVersion: CONSENT_VERSION,
        consentLang: v.consent.lang,
        lat: v.lat,
        lng: v.lng,
        accuracyM: v.accuracyM,
        locationAt: new Date(captured.getTime() - 4_000),
        capturedAt: captured,
        receivedAt: received,
        mockLocation: v.mock ?? false,
        outcome: v.outcome,
        note: v.note ?? null,
        nextFollowUp: day(v.followUp),
        flags: v.flags,
        anonymisedAt: null,
      }
    })
    await tx
      .insert(admissionVisits)
      .values(visitRows)
      .onConflictDoUpdate({
        target: admissionVisits.id,
        set: excluded(admissionVisits, [
          'leadId',
          'visitedBy',
          'clientId',
          'deviceId',
          'photoKey',
          'photoDeletedAt',
          'consentGiven',
          'consentParentName',
          'consentVersion',
          'consentLang',
          'lat',
          'lng',
          'accuracyM',
          'locationAt',
          'capturedAt',
          'receivedAt',
          'mockLocation',
          'outcome',
          'note',
          'nextFollowUp',
          'flags',
          'anonymisedAt',
        ]),
      })

    return {
      leads: leadRows.length,
      visits: visitRows.length,
      notes: NOTES.length,
      photos: visitRows.filter((v) => v.photoKey).length,
    }
  })
}

/** ON CONFLICT ... DO UPDATE SET each listed column to the incoming value. */
function excluded<T extends PgTable>(table: T, keys: (keyof T['_']['columns'] & string)[]): Record<string, SQL> {
  const columns = getTableColumns(table) as Record<string, { name: string }>
  return Object.fromEntries(keys.map((k) => [k, sql.raw(`excluded.${columns[k]!.name}`)]))
}
