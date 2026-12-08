// The words for a visit that can't be sent (the outbox reporter and the Admissions tab's stuck cards say the same).
import { ADMISSIONS_ERRORS } from '@shared/admissions-field'
import type { WaitingVisit } from '../../data/staff/admissions'
import { PHOTO_NOT_ON_PHONE, refusedReason, UPLOAD_REFUSED } from '../../data/staff/visitOutbox'

type N = (key: string, vars?: Record<string, string>) => string

/** Why a refused visit is stuck, by its reason code. */
export function refusedText(reason: string | null, n: N): string {
  if (reason === ADMISSIONS_ERRORS.fieldAccessRemoved) return n('admissions.stuckFieldAccess')
  if (reason === PHOTO_NOT_ON_PHONE) return n('admissions.stuckPhotoMissing')
  if (reason === UPLOAD_REFUSED) return n('admissions.stuckUploadRefused')
  // Permanent refusals from the server's own checks (lane A2): never retried by the outbox, said plainly.
  if (reason === ADMISSIONS_ERRORS.consentRequired) return n('admissions.stuckConsent')
  if (reason === ADMISSIONS_ERRORS.badFix) return n('admissions.stuckBadFix')
  if (reason === ADMISSIONS_ERRORS.leadPhoneMismatch) return n('admissions.stuckPhoneMismatch')
  return n('admissions.stuckRefused')
}

/** Why a refused send is stuck, from the error the API gave. */
export const visitRefusedText = (error: unknown, n: N) => refusedText(refusedReason(error), n)

/** A waiting visit's line: waiting, stuck after 3 days, or refused (with why). */
export function waitingText(v: Pick<WaitingVisit, 'state' | 'reason'>, n: N): string {
  if (v.state === 'refused') return refusedText(v.reason, n)
  if (v.state === 'stuck') return n('admissions.stuckOld')
  return n('admissions.waiting')
}
