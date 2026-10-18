// Homework's attachments and the learning notifications' pushes (Prompt 24; COM-8).
//
// Attachments live in the private file store (Prompt 9's FileStore), like a circular's: the app gets a signed PUT link
// for schools/<school>/homework/<upload>/<name>, uploads the file, then names the upload when it posts; the API
// rebuilds the key from the school and the upload (never from the request) and checks the store holds exactly that
// file. Downloads are 5-minute signed links, for someone allowed to read the homework.
//
// Pushes: new homework's bell items (notice.homework, one per parent account of the class) and a nudge's
// (notice.syllabusNudge, to the teacher) are written in the write's transaction; their pushes go through Prompt 15's
// sender, so the one message gateway (channel push: the UAT whitelist, the school's channels, message_log) applies.
// The homework-push and syllabus-nudge-push jobs do it, or the request after its commit when the queue isn't running.
import { sql } from 'drizzle-orm'
import { nudgeLink, type HomeworkAttachmentInput, type HomeworkUploadTicket } from '@shared/learning'
import { pushLanguageOf } from '@shared/notifications'
import { staffAccounts } from '../auth/circular-accounts'
import type { Database } from '../db/pool'
import { withSchool, type SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { orderedUuidv7, uuidv7 } from '../lib/uuid'
import type { MessageGateway } from '../messaging'
import { pushNotifications, type PushOutcome } from '../notifications/push'
import { DOWNLOAD_LINK_SECONDS, safeFileName, UPLOAD_LINK_SECONDS, type FileStore } from '../storage/files'
import { unpushedHomeworkItems } from './homework'
import { assertUploadedType } from '../storage/sniff'

// ── Attachments ─────────────────────────────────────────────────────────────────────────────────────────────────────

export function homeworkAttachmentKey(schoolId: string, uploadId: string, fileName: string): string {
  return `schools/${schoolId}/homework/${uploadId.toLowerCase()}/${safeFileName(fileName)}`
}

export async function requestHomeworkUpload(
  schoolId: string,
  input: Omit<HomeworkAttachmentInput, 'uploadId'>,
  deps: { clock: Clock; files: FileStore },
): Promise<HomeworkUploadTicket> {
  const uploadId = orderedUuidv7(deps.clock.now().getTime())
  const upload = await deps.files.presignPut({
    key: homeworkAttachmentKey(schoolId, uploadId, input.fileName),
    contentType: input.contentType,
    sizeBytes: input.sizeBytes,
    expiresInSeconds: UPLOAD_LINK_SECONDS,
  })
  return {
    uploadId,
    method: 'PUT',
    url: upload.url,
    headers: upload.headers,
    expiresAt: upload.expiresAt.toISOString(),
  }
}

/** The stored file for the upload the homework names, checked against what it says it is. */
export async function verifiedHomeworkAttachment(
  schoolId: string,
  input: HomeworkAttachmentInput,
  files: FileStore,
): Promise<{ key: string; name: string; type: string; size: number }> {
  const key = homeworkAttachmentKey(schoolId, input.uploadId, input.fileName)
  const stored = await files.head(key)
  if (!stored) throw new AppError('conflict', 'The attachment has not arrived yet. Upload it, then try again.')
  if (stored.sizeBytes !== input.sizeBytes || (stored.contentType && stored.contentType !== input.contentType)) {
    throw new AppError('bad_request', 'The uploaded attachment does not match what was described.')
  }
  await assertUploadedType(files, key, input.contentType)
  return { key, name: input.fileName, type: input.contentType, size: input.sizeBytes }
}

export async function homeworkAttachmentLink(
  files: FileStore,
  row: { attachment_key: string | null; attachment_name: string | null; attachment_type: string | null },
): Promise<{ url: string; expiresAt: string }> {
  if (!row.attachment_key || !row.attachment_name) throw new AppError('not_found', 'This homework has no file.')
  const link = await files.presignGet({
    key: row.attachment_key,
    fileName: row.attachment_name,
    contentType: row.attachment_type,
    expiresInSeconds: DOWNLOAD_LINK_SECONDS,
  })
  return { url: link.url, expiresAt: link.expiresAt.toISOString() }
}

// ── Nudge ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface NudgeWritten {
  notified: boolean
  reason?: 'no_account' | 'already_today'
}

/**
 * "Nudge teacher": a bell item for the plan's teacher (notice.syllabusNudge), at most one per plan per school day
 * (dedupe nudge:<plan>:<day>), so a second click the same day nudges nobody again. A teacher with no account (never
 * signed in) has no bell to put it in.
 */
export async function writeNudge(
  scope: SchoolScope,
  plan: { id: string; section_id: string; subject_id: string; teacher_id: string },
  label: string,
  links: { sectionId: string; subjectId: string },
  today: string,
  now: Date,
): Promise<NudgeWritten> {
  const accounts = await staffAccounts(scope, [plan.teacher_id])
  if (!accounts.length) return { notified: false, reason: 'no_account' }
  const at = now.toISOString()
  const values = accounts.map(
    (a) => sql`(${uuidv7(now.getTime())}::uuid, ${scope.schoolId}::uuid, ${a.userId}::uuid, 'notice.syllabusNudge',
                ${JSON.stringify({ class: label })}::jsonb, ${JSON.stringify({ planId: plan.id })}::jsonb,
                ${nudgeLink(links.sectionId, links.subjectId)}, 'aca', ${pushLanguageOf(null)},
                ${`nudge:${plan.id}:${today}`}, ${at}::timestamptz)`,
  )
  const inserted = await scope.tx.execute(sql`
    INSERT INTO notifications (id, school_id, user_id, title_key, title_vars, params, link, module, language, dedupe_key,
                               created_at)
    VALUES ${sql.join(values, sql`, `)}
    ON CONFLICT (school_id, user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`)
  return (inserted.rowCount ?? 0) > 0 ? { notified: true } : { notified: false, reason: 'already_today' }
}

// ── Pushes ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface LearningPushDeps {
  db: Database
  clock: Clock
  gateway: MessageGateway
}

/** The homework-push job: the homework's bell items not pushed yet. */
export async function pushHomework(deps: LearningPushDeps, schoolId: string, homeworkId: string): Promise<PushOutcome> {
  const ids = await withSchool(deps.db, schoolId, (scope) => unpushedHomeworkItems(scope, homeworkId))
  return pushNotifications(deps, schoolId, ids)
}

/** The syllabus-nudge-push job: the plan's nudges not pushed yet. */
export async function pushNudges(deps: LearningPushDeps, schoolId: string, planId: string): Promise<PushOutcome> {
  const ids = await withSchool(deps.db, schoolId, async ({ tx }) => {
    const { rows } = await tx.execute<{ id: string }>(sql`
      SELECT id FROM notifications
       WHERE title_key = 'notice.syllabusNudge' AND params ->> 'planId' = ${planId} AND pushed_at IS NULL`)
    return rows.map((r) => r.id)
  })
  return pushNotifications(deps, schoolId, ids)
}
