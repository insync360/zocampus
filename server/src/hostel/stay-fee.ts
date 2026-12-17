// A stay's hostel fee as the fee account stands this year (Task 9 fix): what the website shows on a boarder and whether
// it offers "Charge hostel fee". Pure: the facts come from the allotment read (allotments-read.ts).
import type { AllotmentSource, ApiStayFee } from '@shared/hostel'

export interface StayFeeFacts {
  /** hostel_allotments.charged */
  charged: boolean
  source: AllotmentSource
  /**
   * The terms kept on the allotment (charges.ts keepTerms, carryTerms): null when none were kept, 0 when the office
   * waived a positive offer (or a moved day-one boarder's, DAY_ONE_WAIVER_REASON).
   */
  pendingPaise: number | null
  pendingDueOn: string | null
  pendingReason: string | null
  /** The student has a fee account in the request's year. */
  hasAccount: boolean
  /** That account has a live hostel fee (this stay's or another's: one per student per year). */
  liveHostelFee: boolean
  /** A hostel fee was ever charged on a ledger for this stay, and whether it still stands (not reversed). */
  chargedOnce: boolean
  liveOwn: boolean
}

/**
 * The rules, in order (they follow chargeStay, which refuses 'charged' and 'waiting'; 'none' and 'waived' may be charged):
 * 1. its own charge stands, or it was charged on another year's account → charged;
 * 2. the account has a live hostel fee for the year (another stay's, say before a move) → charged;
 * 3. its own charge was reversed → none (reversed);
 * 4. the day-one upload → upload; 5. 0 kept → waived;
 * 6. no account this year → waiting (with the terms kept, if any);
 * 7. otherwise → none.
 */
export function stayFeeOf(f: StayFeeFacts): ApiStayFee {
  if (f.liveOwn || (f.charged && !f.chargedOnce)) return { state: 'charged' }
  if (f.liveHostelFee) return { state: 'charged' }
  if (f.chargedOnce) return { state: 'none', reversed: true }
  if (f.source === 'upload') return { state: 'upload' }
  if (f.pendingPaise === 0) return { state: 'waived', reason: f.pendingReason }
  if (!f.hasAccount) return { state: 'waiting', amountPaise: f.pendingPaise, dueOn: f.pendingDueOn }
  return { state: 'none', reversed: false }
}
