// Keyset page cursors over (occurred_at, id), newest first: the school's audit log (routes/audit.ts) and the
// platform audit (routes/platform.ts). The time is Postgres's exact text (microseconds), so a page resumes exactly.
import { AppError } from '../lib/errors'
import { isUuid } from '../lib/uuid'

export function encodeCursor(time: string, id: string): string {
  return Buffer.from(JSON.stringify([time, id])).toString('base64url')
}

export function decodeCursor(cursor: string): { time: string; id: string } {
  try {
    const [time, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown[]
    if (
      typeof time === 'string' &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(time) &&
      typeof id === 'string' &&
      isUuid(id) &&
      // A real instant: round-trips through Date (so 2026-13-45T... is a 400 here, not a database error).
      new Date(Date.parse(time)).toISOString().slice(0, 19) === time.slice(0, 19)
    ) {
      return { time, id }
    }
  } catch {
    // falls through
  }
  throw new AppError('bad_request', 'That page cursor is not valid.')
}
