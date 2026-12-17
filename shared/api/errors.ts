// The API's typed failures, shared by the web client and the native app (no DOM, no Node: pure TypeScript).

/** The server's error codes (server/src/lib/errors.ts), plus the client's own for failures with no response. */
export type ApiErrorCode =
  | 'bad_request'
  // Online payment (Prompt 19): an earlier payment for the account is still being confirmed.
  | 'payment_pending'
  | 'validation_failed'
  | 'school_required'
  | 'invalid_credentials'
  | 'invalid_code'
  | 'totp_required'
  | 'csrf_failed'
  | 'school_unavailable'
  | 'school_not_found'
  | 'totp_setup_required'
  | 'account_locked'
  | 'idempotency_key_required'
  | 'idempotency_key_invalid'
  | 'unauthorized'
  | 'forbidden'
  // A support view (Prompt 33): it never writes, reads only its allowlist, and ends when revoked or out of time.
  | 'support_read_only'
  | 'support_not_allowed'
  | 'support_ended'
  | 'not_found'
  | 'method_not_allowed'
  | 'conflict'
  | 'idempotency_in_progress'
  | 'idempotency_already_processed'
  | 'transition_not_allowed'
  | 'transition_blocked'
  | 'module_unavailable'
  | 'subdomain_taken'
  | 'timetable_clash'
  | 'messaging_closed'
  | 'slot_taken'
  | 'already_booked'
  | 'already_invited'
  | 'counter_closed'
  | 'channel_not_configured'
  | 'paper_locked'
  | 'marks_changed'
  | 'marks_invalid'
  | 'school_suspended'
  // Prompt 34: the year being looked at is archived (read-only); the rollover's own refusals; a student's status
  // can't move that way.
  | 'year_archived'
  | 'rollover_blocked'
  | 'plan_changed'
  | 'transition_refused'
  | 'payload_too_large'
  | 'unsupported_media_type'
  | 'idempotency_key_reused'
  // WhatsApp refused a known parent's sign-in code and no SMS can carry it.
  | 'code_undeliverable'
  | 'rate_limited'
  // Native app sessions: a refresh token that was already used (the session is revoked), one that is unknown or
  // expired, a role that belongs on the office web console, and a build too old for the server.
  | 'refresh_reused'
  | 'refresh_invalid'
  | 'desk_role_only'
  | 'app_update_required'
  // Admissions (native app Phase 4, ADMISSIONS_ERRORS in shared/admissions-field.ts).
  | 'duplicate_lead'
  | 'admitted_locked'
  | 'not_assignable'
  | 'not_app_user'
  | 'field_access_removed'
  | 'consent_required'
  | 'bad_fix'
  | 'lead_phone_mismatch'
  // Hostel layout (HOSTEL_LAYOUT_ERRORS in shared/hostel.ts).
  | 'bed_occupied'
  | 'room_number_taken'
  // Hostel allotments (ALLOT_ERRORS in shared/hostel.ts).
  | 'bed_taken'
  | 'already_boarder'
  | 'gender_mismatch'
  | 'gender_unknown'
  | 'bed_not_usable'
  | 'student_not_enrolled'
  // The hostel fee (HOSTEL_CHARGE_ERRORS in shared/hostel.ts).
  | 'reason_required'
  // The night roll call (ROLLCALL_ERRORS in shared/hostel-rollcall.ts).
  | 'rollcall_closed'
  | 'rollcall_corrected'
  | 'rollcall_not_open'
  | 'note_required'
  | 'internal_error'
  | 'service_unavailable'
  | 'network_error'
  | 'aborted'
  | 'timeout'
  | 'http_error'

export class ApiError extends Error {
  override name = 'ApiError'
  readonly code: ApiErrorCode
  /** HTTP status, or 0 when no response arrived (offline, DNS, CORS). */
  readonly status: number
  readonly details: unknown
  readonly requestId: string | null
  /** The Idempotency-Key the failed write was sent with: pass it back to retry the same write. */
  readonly idempotencyKey: string | null
  /** From Retry-After on 429 and 409 responses. */
  readonly retryAfterSeconds: number | null

  constructor(init: {
    code: ApiErrorCode
    status: number
    message: string
    details?: unknown
    requestId?: string | null
    retryAfterSeconds?: number | null
    idempotencyKey?: string | null
  }) {
    super(init.message)
    this.code = init.code
    this.status = init.status
    this.details = init.details
    this.requestId = init.requestId ?? null
    this.idempotencyKey = init.idempotencyKey ?? null
    this.retryAfterSeconds = init.retryAfterSeconds ?? null
  }
}

/**
 * A write worth sending again with the same Idempotency-Key: no answer arrived (offline, a timeout), the server
 * failed, or it is still working on the first send. Any other answer is final: a new attempt needs a new key.
 */
export function isRetryableWrite(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false
  return error.status === 0 || error.status >= 500 || error.code === 'idempotency_in_progress'
}
