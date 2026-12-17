// Typed API errors. Every error response has the shape { error: { code, message, details? } }: `code` is stable and
// for programs (the app's ApiError switches on it), `message` is for people. Clients never see stack traces or the
// text of unexpected errors; those are logged with the stack and sent to Sentry instead.
import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

export const ERROR_STATUS = {
  bad_request: 400,
  validation_failed: 400,
  // Marks entry (Prompt 25): rows the server refused (above max, not a mark, not in the class, a blank on submit);
  // details lists each row.
  marks_invalid: 400,
  school_required: 400,
  idempotency_key_required: 400,
  idempotency_key_invalid: 400,
  unauthorized: 401,
  // A support view (Prompt 33) whose access was revoked, ran out of time or was ended.
  support_ended: 401,
  // Sign-in (Prompt 5). Deliberately vague: none says whether a phone or account exists.
  invalid_credentials: 401,
  invalid_code: 401,
  totp_required: 401,
  // App sessions (native app, Phase 0; shared/app-auth.ts): a refresh token that is unknown or whose session ended,
  // and one presented a second time (its session is now revoked). Either way the app signs out.
  refresh_invalid: 401,
  refresh_reused: 401,
  forbidden: 403,
  // The person holds only desk roles (admin, accountant, front office, counsellor): no app session ("use a computer").
  desk_role_only: 403,
  // A support view never changes anything, and reads only the routes on its allowlist (src/support/readable.ts).
  support_read_only: 403,
  support_not_allowed: 403,
  // Admissions (Phase 4): the person's "Admissions visits" switch went off before this visit was captured.
  field_access_removed: 403,
  csrf_failed: 403,
  school_unavailable: 403,
  not_found: 404,
  school_not_found: 404,
  method_not_allowed: 405,
  conflict: 409,
  totp_setup_required: 409,
  idempotency_in_progress: 409,
  idempotency_already_processed: 409,
  // The school lifecycle and modules (Prompt 7).
  transition_not_allowed: 409,
  transition_blocked: 409,
  module_unavailable: 409,
  // Onboarding (Prompt 8): another school already has that address.
  subdomain_taken: 409,
  // The timetable (Prompt 12): a save would put a teacher in two classes at once.
  timetable_clash: 409,
  // Messages and PTM (Prompt 23): outside messaging hours; a PTM slot another family has; a child already booked.
  messaging_closed: 409,
  slot_taken: 409,
  already_booked: 409,
  already_invited: 409,
  // The fee counter (Prompt 17): today's counter is closed, so it takes no more collections today.
  counter_closed: 409,
  // Fee reminders: the channel asked for (WhatsApp) has no provider wired, or the school has it switched off.
  channel_not_configured: 409,
  // Online payment (Prompt 19): an earlier payment for this account is still being confirmed by the gateway.
  payment_pending: 409,
  // Marks entry (Prompt 25): the paper was submitted (or its exam doesn't take marks), so its marks can't change here.
  paper_locked: 409,
  // Moderation (Prompt 26): a mark changed since the sender saw it (details name each); nothing was written.
  marks_changed: 409,
  // The year rollover (Prompt 34): the academic year is archived (read-only), or a rollover's plan is no longer the
  // one that was reviewed; a student's status can't move that way (the lifecycle's state machine).
  year_archived: 409,
  rollover_blocked: 409,
  plan_changed: 409,
  transition_refused: 409,
  // Admissions field visits (Phase 4; shared/admissions-field.ts ADMISSIONS_ERRORS): the phone already has a lead this
  // admission year (details: leadId, ownerName); an Admitted lead's owner is fixed.
  duplicate_lead: 409,
  admitted_locked: 409,
  // Hostel layout (shared/hostel.ts HOSTEL_LAYOUT_ERRORS): a bed with a boarder can't be retired or put out of order
  // (details: studentName, bedLabel); a live room on the floor already has that number.
  bed_occupied: 409,
  room_number_taken: 409,
  // Hostel allotments (shared/hostel.ts ALLOT_ERRORS): the bed has a boarder, the student has a bed, the building is for
  // the other gender or the student's gender isn't recorded, the bed can't be slept in, the student has no class.
  bed_taken: 409,
  already_boarder: 409,
  gender_mismatch: 409,
  gender_unknown: 409,
  bed_not_usable: 409,
  student_not_enrolled: 409,
  // The night roll call (shared/hostel-rollcall.ts ROLLCALL_ERRORS): the warden's window is over, the admin corrected
  // the night (a late sync can't change it), or the night hasn't started.
  rollcall_closed: 409,
  rollcall_corrected: 409,
  rollcall_not_open: 409,
  payload_too_large: 413,
  unsupported_media_type: 415,
  idempotency_key_reused: 422,
  // Admissions (Phase 4): the person can't own leads (no field visits, no office Admissions).
  not_assignable: 422,
  // Admissions (Phase 4): the "Admissions visits" switch is for people who can use the app (not desk roles only).
  not_app_user: 422,
  // Admissions (Phase 4): a visit names a photo the parent did not agree to (consent.given false).
  consent_required: 422,
  bad_fix: 422,
  lead_phone_mismatch: 422,
  // WhatsApp sign-in codes: WhatsApp refused a known parent's code and no SMS can carry it (auth/parent.ts). Only for a
  // number that is a parent's; any other number keeps the usual 202.
  code_undeliverable: 422,
  // The hostel fee: a charge other than the one offered (the room's category, or a move's difference) needs a reason.
  reason_required: 422,
  // The night roll call: "Away with permission" needs a note.
  note_required: 422,
  // A suspended or offboarded school is read-only for its people (Prompt 7).
  school_suspended: 423,
  rate_limited: 429,
  account_locked: 429,
  internal_error: 500,
  service_unavailable: 503,
} as const satisfies Record<string, ContentfulStatusCode>

export type ErrorCode = keyof typeof ERROR_STATUS

export interface ErrorBody {
  error: { code: ErrorCode; message: string; details?: unknown }
}

export class AppError extends Error {
  override name = 'AppError'
  readonly code: ErrorCode
  readonly status: ContentfulStatusCode
  readonly details: unknown
  /** Extra response headers, e.g. Retry-After on a 429. */
  readonly headers: Record<string, string>

  constructor(code: ErrorCode, message: string, options: { details?: unknown; headers?: Record<string, string> } = {}) {
    super(message)
    this.code = code
    this.status = ERROR_STATUS[code]
    this.details = options.details
    this.headers = options.headers ?? {}
  }
}

const GENERIC_MESSAGE = 'Something went wrong. Please try again.'

function codeForStatus(status: number): ErrorCode {
  const match = (Object.entries(ERROR_STATUS) as [ErrorCode, number][]).find(([, s]) => s === status)
  if (match) return match[0]
  return status >= 500 ? 'internal_error' : 'bad_request'
}

export interface MappedError {
  status: ContentfulStatusCode
  body: ErrorBody
  headers?: Record<string, string>
  /** True for unexpected errors: log them with the stack and report them to Sentry. */
  internal: boolean
  /** True when the database could not be reached or had no free connection in time (503; logged as that). */
  unavailable?: true
}

/** What a client is told to wait before retrying when the database is unreachable or the pool is full. */
export const DB_RETRY_AFTER_SECONDS = 2

const UNAVAILABLE_MESSAGE = 'The service is busy right now. Please try again in a moment.'

// node-postgres' own messages (they carry no code): the pool had no free connection, or could not open one, within
// connectionTimeoutMillis (src/db/pool.ts: 2 s), and a connection that died under a query.
const PG_CLIENT_UNAVAILABLE = new Set([
  'timeout exceeded when trying to connect',
  'Connection terminated due to connection timeout',
  'Connection terminated unexpectedly',
])
// The socket never opened, or closed under us.
const NETWORK_UNAVAILABLE = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENOTFOUND', 'EPIPE'])
// Postgres saying it can't take us now: out_of_memory (also "out of shared memory": the lock table was full, seen
// during the Prompt 37 load test), too_many_connections, admin_shutdown, crash_shutdown, cannot_connect_now.
// (Not 57014: a statement that hit its timeout is a slow query to fix, and stays a 500.)
const SQLSTATE_UNAVAILABLE = new Set(['53200', '53300', '57P01', '57P02', '57P03'])

/**
 * True when `error`, or an error in its `cause` chain (drizzle wraps the driver's), says the database could not be
 * reached or had no connection to give: a stopped or restarting database, a failover, a network drop, a full pool on
 * a busy morning. These are worth retrying, so the API answers 503 with Retry-After instead of 500 (Prompt 37).
 *
 * Some of them (a connection reset or terminated, an administrator shutdown) can arrive after a COMMIT was sent, so
 * whether a write committed is unknown. The answer doesn't change that: a 500 left the same doubt, and the app resends
 * a write after any 5xx with the same Idempotency-Key (src/lib/api.ts). Routes that store their response inside the
 * write's transaction (completeIdempotentIn: attendance, fees, ...) answer such a resend from the stored response; the
 * routes that don't (the platform console's, sign-in) release the key on any error, so a write there whose commit
 * was lost in transit can run twice. A known gap, older than this mapping (Prompt 37 report, open questions).
 */
export function isDatabaseUnavailable(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth++) {
    const { code, message, cause } = current as { code?: unknown; message?: unknown; cause?: unknown }
    if (typeof code === 'string') {
      // 08xxx: Postgres' connection-exception class.
      if (NETWORK_UNAVAILABLE.has(code) || SQLSTATE_UNAVAILABLE.has(code) || /^08[0-9A-Z]{3}$/.test(code)) return true
    } else if (typeof message === 'string' && PG_CLIENT_UNAVAILABLE.has(message)) {
      return true
    }
    if (cause === current) return false
    current = cause
  }
  return false
}

export function toErrorResponse(error: unknown): MappedError {
  if (error instanceof AppError) {
    const body: ErrorBody = { error: { code: error.code, message: error.message } }
    if (error.details !== undefined) body.error.details = error.details
    return { status: error.status, body, headers: error.headers, internal: false }
  }
  if (error instanceof HTTPException && error.status < 500) {
    // Raised by Hono's own middleware: malformed JSON (400), body limit (413), ...
    const status = error.status as ContentfulStatusCode
    return { status, body: { error: { code: codeForStatus(status), message: error.message } }, internal: false }
  }
  // Payroll's database guards (migration 0029: PR001 the run's states, PR002 a locked run or a structure in a locked
  // month, PR003 a claim and its payroll). The routes check first and say exactly why; this is for whatever slips
  // past them (a race, a path nobody thought of): a refusal the person can act on, never a 500.
  const pg = pgCodeOf(error)
  if (pg === 'PR001' || pg === 'PR002' || pg === 'PR003') {
    return {
      // PR001 also guards the sums (a payslip that doesn't add up, a loan over-recovered): if one of those ever fires
      // it is a bug in the calculation, so it is logged and reported like any unexpected error, and still answers 409.
      internal: pg === 'PR001',
      status: 409,
      body: {
        error: {
          code: 'conflict',
          message: 'Payroll for that month is locked, or no longer as it was. Reload and try again.',
          details: { reason: 'payroll_guard' },
        },
      },
    }
  }
  // The year rollover's and the student lifecycle's database guards (migration 0033). The routes check first and say
  // exactly why; these are for whatever slips past them (a write racing the rollover's commit, a path nobody thought
  // of): a refusal the person can act on, never a 500.
  if (pg === 'YA001') {
    return {
      internal: false,
      status: 409,
      body: {
        error: {
          code: 'year_archived',
          message: 'That academic year is archived. Its records can be read, not changed.',
        },
      },
    }
  }
  if (pg === 'YA003') {
    return {
      internal: false,
      status: 409,
      body: {
        error: {
          code: 'conflict',
          message: 'This year still has students in class. Move to the next year with the year rollover.',
          details: { reason: 'use_rollover' },
        },
      },
    }
  }
  if (pg === 'YA002' || pg === 'SL003') {
    return {
      // Neither can be reached through the API as written: a bug if it fires, so it is logged and reported too.
      internal: true,
      status: 409,
      body: { error: { code: 'conflict', message: 'That can’t be done as things stand. Reload and try again.' } },
    }
  }
  // Two writers each waiting on the other (Postgres stopped one of them: nothing of it was written).
  if (pg === '40P01') {
    return {
      internal: false,
      status: 409,
      headers: { 'Retry-After': '1' },
      body: {
        error: { code: 'conflict', message: 'Someone else was changing the same records. Please try again.' },
      },
    }
  }
  if (pg === 'SL001') {
    return {
      internal: false,
      status: 409,
      body: {
        error: {
          code: 'transition_refused',
          message: 'A student who has left comes back through a reinstatement, and only an active student can leave.',
        },
      },
    }
  }
  if (isDatabaseUnavailable(error)) {
    return {
      status: 503,
      body: { error: { code: 'service_unavailable', message: UNAVAILABLE_MESSAGE } },
      headers: { 'retry-after': String(DB_RETRY_AFTER_SECONDS) },
      // Still logged and reported: an outage must be seen. handleError logs it under its own message.
      internal: true,
      unavailable: true,
    }
  }
  return { status: 500, body: { error: { code: 'internal_error', message: GENERIC_MESSAGE } }, internal: true }
}

/** Postgres's code on an error or its cause (drizzle wraps driver errors). */
export function pgCodeOf(error: unknown): string | undefined {
  let current: unknown = error
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth++) {
    const code = (current as { code?: unknown }).code
    if (typeof code === 'string') return code
    current = (current as { cause?: unknown }).cause
  }
  return undefined
}
