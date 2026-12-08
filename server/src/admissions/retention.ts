// Keeping and deleting admissions data (native app Phase 4, lane A2; the spec's decision 7). Runs every night with the
// privacy retention job (src/privacy/retention.ts runRetentionJob), for every school that takes writes, whether or not
// Admissions is on (the data is there either way). The clock is injected; dates are IST.
//
// A lead's admission season ends on the school's season end (schools.settings.admissions.seasonEnd, "MM-DD", default
// DEFAULT_SEASON_END "07-31") in the first year of its admission year: "2027-28" → 31 July 2027.
//   - Not Admitted: from the day after the season end, its visit photos are deleted from the file store and the visits
//     keep their time and place without them. A photo also waits for its own visit's season: the first season end on
//     or after the day it was taken (IST), so a visit on 15 August keeps its photo until next 31 July, even on a lead
//     whose season already ended (review I1).
//   - Not Admitted, ANONYMISE_AFTER_MONTHS (12) after the season end: the family's names, phone, address, area, PIN
//     code, current school, lost reason and notes are cleared (notes deleted), and so are its visits' coordinates,
//     notes and the parent's name in the consent; anonymised_at is set. The rows stay (stage, source, owner, dates,
//     outcomes), so the scoreboard still adds up.
//   - Admitted and linked to a student: kept as it is.
//   - Admitted but never linked to a student: keeps its data; its photos go at the same 12 months.
//   - Photos uploaded but never named by a visit (the visit was refused, discarded, or never sent): deleted once the
//     upload is ORPHAN_PHOTO_DAYS old (its age is in its upload id, a UUID v7), one audit entry with the count.
// Each lead is its own transaction and its own audit entry (actor 'system'): a failure leaves whole leads done, and the
// next night picks up the rest. Files are deleted before their keys are cleared, so a failure between the two only
// repeats the (harmless) delete tomorrow.
import { sql } from 'drizzle-orm'
import { ANONYMISE_AFTER_MONTHS, DEFAULT_SEASON_END } from '@shared/admissions-field'
import { auditLog } from '../db/core-schema'
import type { Database } from '../db/pool'
import { withSchool, type SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import type { Logger } from '../lib/logger'
import { isUuid, uuidv7, uuidv7Timestamp } from '../lib/uuid'
import type { FileStore } from '../storage/files'
import { lockPhoto, visitPhotoPrefix } from './photos'

/** How long an uploaded photo may wait for its visit before the sweep deletes it (a stuck outbox retries for days). */
export const ORPHAN_PHOTO_DAYS = 7

const SEASON_END = /^(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

/** Whether "MM-DD" is a day every year has (29 February is not). */
export function isSeasonEnd(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const m = SEASON_END.exec(value)
  return Boolean(m && Number(m[2]) <= DAYS_IN_MONTH[Number(m[1]) - 1]!)
}

/** The school's admission-season end ("MM-DD"): its setting, or DEFAULT_SEASON_END when unset or not a valid day. */
export async function admissionsSeasonEnd({ tx }: SchoolScope): Promise<string> {
  const { rows } = await tx.execute<{ season_end: unknown }>(
    sql`SELECT settings -> 'admissions' ->> 'seasonEnd' AS season_end FROM schools`,
  )
  const value = rows[0]?.season_end
  return isSeasonEnd(value) ? value : DEFAULT_SEASON_END
}

/**
 * The latest admission year (its first calendar year) whose season has ended by `today` (YYYY-MM-DD, IST): its
 * season end is before today. With "07-31": on 31 Jul 2027 → 2026 ("2026-27"), on 1 Aug 2027 → 2027 ("2027-28").
 */
export function lastEndedSeason(today: string, seasonEnd: string): number {
  const year = Number(today.slice(0, 4))
  return `${year}-${seasonEnd}` < today ? year : year - 1
}

export interface AdmissionsRetentionResult {
  /** Visits whose photo was deleted. */
  photosDeleted: number
  /** Leads anonymised (with their visits). */
  leadsAnonymised: number
  /** Uploaded photos no visit named, deleted. */
  orphansDeleted: number
  failed: number
}

export interface AdmissionsRetentionDeps {
  db: Database
  files: FileStore
  clock: Clock
  log: Logger
}

const startYear = sql`substr(l.admission_year, 1, 4)::int`
/** The year of the first season end on or after the visit's IST day (its own season). */
const visitSeason = (seasonEnd: string) => sql`(CASE
    WHEN to_char((v.captured_at AT TIME ZONE 'Asia/Kolkata')::date, 'MM-DD') <= ${seasonEnd}
    THEN extract(year FROM (v.captured_at AT TIME ZONE 'Asia/Kolkata')::date)::int
    ELSE extract(year FROM (v.captured_at AT TIME ZONE 'Asia/Kolkata')::date)::int + 1 END)`
const yearsOf = ANONYMISE_AFTER_MONTHS / 12

async function systemAudit(scope: SchoolScope, action: string, leadId: string, after: Record<string, unknown>) {
  await scope.tx.insert(auditLog).values({
    id: uuidv7(),
    schoolId: scope.schoolId,
    actorType: 'system',
    actorId: null,
    action,
    entityType: 'admission_lead',
    entityId: leadId,
    before: null,
    after,
  })
}

/** One school's run: photos past their season, then leads past their 12 months. */
export async function runAdmissionsRetention(
  deps: AdmissionsRetentionDeps,
  schoolId: string,
): Promise<AdmissionsRetentionResult> {
  const { db, files, clock, log } = deps
  const now = clock.now()
  const today = clock.todayIST()
  const run = <T>(fn: (scope: SchoolScope) => Promise<T>) => withSchool(db, schoolId, fn)
  const seasonEnd = await run(admissionsSeasonEnd)
  const ended = lastEndedSeason(today, seasonEnd)
  // A season ended ANONYMISE_AFTER_MONTHS before today (whole years: the setting is a day of the year).
  const longEnded = ended - yearsOf
  const result: AdmissionsRetentionResult = { photosDeleted: 0, leadsAnonymised: 0, orphansDeleted: 0, failed: 0 }
  // A photo goes when its lead's season and its own visit's season have both ended.
  const photoDue = sql`((l.stage <> 'admitted' AND ${startYear} <= ${ended})
      OR (l.stage = 'admitted' AND l.admitted_student_id IS NULL AND ${startYear} <= ${longEnded}))
    AND ${visitSeason(seasonEnd)} <= ${ended}`

  // ── Photos ──
  const withPhotos = await run(async ({ tx }) => {
    const { rows } = await tx.execute<{ id: string; admitted: boolean }>(sql`
      SELECT l.id, l.stage = 'admitted' AS admitted FROM admission_leads l
       WHERE EXISTS (SELECT 1 FROM admission_visits v
                      WHERE v.school_id = l.school_id AND v.lead_id = l.id AND v.photo_key IS NOT NULL
                        AND ${photoDue})
       ORDER BY l.id`)
    return rows
  })
  for (const lead of withPhotos) {
    try {
      result.photosDeleted += await run(async (scope) => {
        // Locked, and checked again: the office may have linked the student (or admitted it) since the list was read.
        const { rows } = await scope.tx.execute<{ id: string; photo_key: string }>(sql`
          SELECT v.id, v.photo_key FROM admission_visits v
            JOIN admission_leads l ON l.school_id = v.school_id AND l.id = v.lead_id
           WHERE v.lead_id = ${lead.id}::uuid AND v.photo_key IS NOT NULL AND ${photoDue}
           FOR UPDATE OF v`)
        if (!rows.length) return 0
        for (const v of rows) await files.delete(v.photo_key)
        await scope.tx.execute(sql`
          UPDATE admission_visits SET photo_key = NULL, photo_deleted_at = ${now}
           WHERE id = ANY(${sql.param(rows.map((r) => r.id))}::uuid[])`)
        await systemAudit(scope, 'admission_lead.photos_deleted', lead.id, {
          by: 'retention',
          visits: rows.length,
          seasonEnd,
          reason: lead.admitted ? 'admitted_not_linked' : 'season_ended',
        })
        return rows.length
      })
    } catch (error) {
      result.failed++
      log.error({ err: error, school_id: schoolId, lead_id: lead.id }, 'admissions retention: photos not deleted')
    }
  }

  // ── Anonymising ──
  const stale = await run(async ({ tx }) => {
    const { rows } = await tx.execute<{ id: string }>(sql`
      SELECT l.id FROM admission_leads l
       WHERE l.anonymised_at IS NULL AND l.stage <> 'admitted' AND ${startYear} <= ${longEnded}
       ORDER BY l.id`)
    return rows
  })
  for (const lead of stale) {
    try {
      const done = await run(async (scope) => {
        const { rows: locked } = await scope.tx.execute(sql`
          SELECT 1 FROM admission_leads l
           WHERE l.id = ${lead.id}::uuid AND l.anonymised_at IS NULL AND l.stage <> 'admitted'
             AND ${startYear} <= ${longEnded}
           FOR UPDATE`)
        if (!locked.length) return false
        // Any photo still there (a failed night) goes first.
        const { rows: photos } = await scope.tx.execute<{ photo_key: string }>(
          sql`SELECT photo_key FROM admission_visits WHERE lead_id = ${lead.id}::uuid AND photo_key IS NOT NULL`,
        )
        for (const p of photos) await files.delete(p.photo_key)
        const { rowCount: notes } = await scope.tx.execute(
          sql`DELETE FROM admission_lead_notes WHERE lead_id = ${lead.id}::uuid`,
        )
        await scope.tx.execute(sql`
          UPDATE admission_leads
             SET child_name = NULL, parent_name = NULL, phone_e164 = NULL, address = NULL, area = NULL,
                 pin_code = NULL, current_school = NULL, lost_reason = NULL, anonymised_at = ${now}
           WHERE id = ${lead.id}::uuid`)
        const { rowCount: visits } = await scope.tx.execute(sql`
          UPDATE admission_visits
             SET lat = NULL, lng = NULL, note = NULL, consent_parent_name = NULL, anonymised_at = ${now},
                 photo_deleted_at = CASE WHEN photo_key IS NOT NULL THEN ${now} ELSE photo_deleted_at END,
                 photo_key = NULL
           WHERE lead_id = ${lead.id}::uuid`)
        await systemAudit(scope, 'admission_lead.anonymised', lead.id, {
          by: 'retention',
          seasonEnd,
          months: ANONYMISE_AFTER_MONTHS,
          visits: visits ?? 0,
          notes: notes ?? 0,
        })
        return true
      })
      if (done) result.leadsAnonymised++
    } catch (error) {
      result.failed++
      log.error({ err: error, school_id: schoolId, lead_id: lead.id }, 'admissions retention: lead not anonymised')
    }
  }
  // ── Orphan uploads ──
  try {
    result.orphansDeleted = await deleteOrphanPhotos(deps, schoolId)
  } catch (error) {
    result.failed++
    log.error({ err: error, school_id: schoolId }, 'admissions retention: orphan photos not swept')
  }
  return result
}

/** Deletes uploads under the school's visit-photo folder that no visit names and that are ORPHAN_PHOTO_DAYS old. */
async function deleteOrphanPhotos(deps: AdmissionsRetentionDeps, schoolId: string): Promise<number> {
  const { db, files, clock } = deps
  const cutoff = clock.now().getTime() - ORPHAN_PHOTO_DAYS * 86_400_000
  const old: string[] = []
  for await (const object of files.list(visitPhotoPrefix(schoolId))) {
    const uploadId =
      object.key
        .split('/')
        .pop()
        ?.replace(/\.jpg$/, '') ?? ''
    // The key is <prefix><staff>/<uploadId>.jpg; anything else isn't ours to judge.
    if (isUuid(uploadId) && uuidv7Timestamp(uploadId) < cutoff) old.push(object.key)
  }
  if (!old.length) return 0
  return withSchool(db, schoolId, async (scope) => {
    const orphans: string[] = []
    for (const key of old) {
      // Under the photo's lock (photos.ts lockPhoto): a visit naming it either committed (and is seen here) or waits,
      // then finds the photo gone and answers 409 photo_missing (the app uploads again).
      await lockPhoto(scope, key)
      const { rows } = await scope.tx.execute(sql`SELECT 1 FROM admission_visits WHERE photo_key = ${key} LIMIT 1`)
      if (rows.length) continue
      await files.delete(key)
      orphans.push(key)
    }
    if (orphans.length) {
      await scope.tx.insert(auditLog).values({
        id: uuidv7(),
        schoolId,
        actorType: 'system',
        actorId: null,
        action: 'admission_visit.orphan_photos_deleted',
        entityType: 'school',
        entityId: schoolId,
        before: null,
        after: { by: 'retention', count: orphans.length, days: ORPHAN_PHOTO_DAYS },
      })
    }
    return orphans.length
  })
}
