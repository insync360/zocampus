// Loads a seed school's privacy records (Prompt 35), inside loadSchool's withSchool transaction: the grievance officer,
// and consent answers for its guardians. Seed schools only (the demo school and the synthetic test schools): a real
// school starts with no answers at all, and gets them from its parents or from signed paper forms.
//
// `consent.mode: 'granted'` writes one "agreed" answer per guardian for each optional use (their own SMS and WhatsApp,
// and photographs and bus location for each child), dated the day the school's year opened, as if given in the app.
// Guardians listed in `consent.unanswered` get none, so the app asks them at their next sign-in (the demo's Sharma
// family). Ids derive from the seed's keys and inserts are "where missing": a re-seed keeps what a parent has answered
// since, because a later answer is a later row.
import { CHILD_PURPOSES, GUARDIAN_PURPOSES } from '@shared/privacy'
import { CURRENT_NOTICE_VERSION } from '@shared/privacy-notice'
import type { z } from 'zod'
import { consentEvents, privacySettings } from '../privacy-schema'
import type { SchoolScope } from '../school-scope'
import type { seedDataSchema } from './data'

type Seed = z.output<typeof seedDataSchema>

const CHUNK = 500

export async function loadPrivacy(
  { tx, schoolId }: SchoolScope,
  data: Pick<Seed, 'privacy' | 'guardians' | 'studentGuardians'>,
  ctx: { id: (kind: string, key: string) => string; yearStartsOn: string },
): Promise<void> {
  const { id } = ctx
  const officer = data.privacy.officer
  if (officer) {
    await tx
      .insert(privacySettings)
      .values({
        schoolId,
        officerName: officer.name,
        officerEmail: officer.email ?? null,
        officerPhone: officer.phone ?? null,
      })
      .onConflictDoNothing()
  }
  if (data.privacy.consent.mode !== 'granted') return
  const skip = new Set(data.privacy.consent.unanswered)
  const decidedAt = new Date(`${ctx.yearStartsOn}T10:00:00+05:30`)
  const rows: (typeof consentEvents.$inferInsert)[] = []
  const base = (guardianKey: string, name: string) => ({
    schoolId,
    guardianId: id('guardian', guardianKey),
    decision: 'granted' as const,
    noticeVersion: CURRENT_NOTICE_VERSION,
    language: 'en',
    method: 'app' as const,
    recordedBy: id('guardian', guardianKey),
    recordedByName: name,
    decidedAt,
  })
  const names = new Map(data.guardians.map((g) => [g.key, g.name]))
  for (const g of data.guardians) {
    if (skip.has(g.key)) continue
    for (const purpose of GUARDIAN_PURPOSES) {
      rows.push({ ...base(g.key, g.name), id: id('consent', `${g.key}:${purpose}`), studentId: null, purpose })
    }
  }
  for (const link of data.studentGuardians) {
    if (skip.has(link.guardianKey)) continue
    for (const purpose of CHILD_PURPOSES) {
      rows.push({
        ...base(link.guardianKey, names.get(link.guardianKey) ?? 'Guardian'),
        id: id('consent', `${link.guardianKey}:${link.studentKey}:${purpose}`),
        studentId: id('student', link.studentKey),
        purpose,
      })
    }
  }
  for (let i = 0; i < rows.length; i += CHUNK) {
    await tx
      .insert(consentEvents)
      .values(rows.slice(i, i + CHUNK))
      .onConflictDoNothing()
  }
  // Nothing else to load: requests, exports and retention periods are made by people.
}
