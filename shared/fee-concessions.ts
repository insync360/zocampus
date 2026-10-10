// Concessions, late fees and refunds (Prompt 18; PRD FEE-6, FEE-7): the contract between the app's Fees → Concessions
// tab, the receipt dialog's refunds and the API (server/src/routes/fees-concessions.ts). Amounts are integer paise.
// The money rules are shared/fee-adjustments.ts and shared/fee-ledger.ts.
//
//   GET  /v1/fees/concessions                            ApiConcessions: the rules, the requests (queue and decided)
//                                                        and the register of concessions on accounts this year
//   POST /v1/fees/concessions/requests                   ConcessionRequestBody → ApiConcessionRequest (201)
//   POST /v1/fees/concessions/requests/:id/decide        ConcessionDecisionBody → ApiConcessionRequest: approving
//                                                        takes the amount off the unpaid instalments, latest first
//   PUT  /v1/fees/concession-rules/:key/active           ConcessionRuleSwitchBody → ApiConcessionRule (a new version)
//   GET  /v1/fees/late-fee-rule                          ApiLateFeeRule | null
//   PUT  /v1/fees/late-fee-rule                          LateFeeRuleBody → ApiLateFeeRule (a new version)
//   POST /v1/fees/late-fees/run                          → ApiLateFeeRun: today's late fees for the school now (what
//                                                        the daily job does; running it again charges nothing)
//   GET  /v1/fees/refunds?status=                        ApiRefund[]
//   POST /v1/fees/refunds                                RefundBody → ApiRefund (201), waiting for approval
//   POST /v1/fees/refunds/:id/decide                     RefundDecisionBody → ApiRefund: approving writes the refund
//                                                        entry to the ledger
import type { PaymentMode } from './types/fees'
import type { LATE_FEE_KINDS, LATE_FEE_PERIODS } from './fee-adjustments'

export type ConcessionRuleKind = 'percent' | 'fixed' | 'discretionary'
export type ConcessionApprover = 'accountant' | 'principal' | 'admin'
export type DecisionStatus = 'pending' | 'approved' | 'rejected'

/** A student as the fee screens name them. */
export interface ApiFeeStudent {
  id: string
  name: string
  admissionNo: string
  /** "10-A" this year. */
  sectionLabel: string | null
  rollNo: number | null
}

/** A concession rule: its latest version this year (a change is a new version; accounts name the version they got). */
export interface ApiConcessionRule {
  /** Stable across versions: "sibling", "staff", "merit". */
  key: string
  versionId: string
  version: number
  name: string
  kind: ConcessionRuleKind
  /** percent: basis points (1,000 = 10%). */
  percentBp: number | null
  /** fixed: paise off the annual fee. */
  amountPaise: number | null
  capPaise: number | null
  appliesTo: 'tuition' | 'all'
  /** 'sibling': applied when accounts are generated, never requested. */
  automatic: 'sibling' | null
  eligibility: string
  /** Who should sign it off (shown; the API requires Finance approve). */
  approverRole: ConcessionApprover
  /** Paused rules can't be requested; pending requests can still be decided. */
  active: boolean
  /** Students with it on their account this year. */
  students: number
}

export interface ApiDecision {
  byName: string
  on: string
  /** When it was decided (ISO). */
  at: string
  note: string | null
}

export interface ApiConcessionRequest {
  id: string
  student: ApiFeeStudent
  ruleKey: string
  ruleName: string
  /** What was asked for. */
  amountPaise: number
  reason: string
  requestedByName: string
  requestedOn: string
  status: DecisionStatus
  decision:
    | (ApiDecision & { /** What came off the account (never more than was unpaid). */ appliedPaise: number | null })
    | null
}

/** A concession on an account this year (one row per student and rule). */
export interface ApiConcessionRegisterRow {
  /** `${accountId}:${ruleKey}` */
  id: string
  student: ApiFeeStudent
  ruleKey: string
  name: string
  amountPaise: number
  approvedByName: string
  approvedOn: string
}

export interface ApiConcessions {
  year: { id: string; label: string }
  rules: ApiConcessionRule[]
  /** Pending first (oldest first), then the decided ones, newest first. */
  requests: ApiConcessionRequest[]
  register: ApiConcessionRegisterRow[]
}

export interface ConcessionRequestBody {
  studentId: string
  ruleKey: string
  /** Discretionary rules only: the amount asked for. Percentage and fixed rules work it out from the account. */
  amountPaise?: number
  reason: string
}

export interface ConcessionDecisionBody {
  decision: 'approved' | 'rejected'
  note?: string
}

export interface ConcessionRuleSwitchBody {
  active: boolean
}

// ── Late fees ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ApiLateFeeRule {
  id: string
  version: number
  kind: (typeof LATE_FEE_KINDS)[number]
  amountPaise: number | null
  percentBp: number | null
  per: (typeof LATE_FEE_PERIODS)[number]
  graceDays: number
  capPaise: number | null
  active: boolean
  effectiveFrom: string
  createdByName: string
  createdAt: string
}

export interface LateFeeRuleBody {
  /** The version the change was made on (null: the school has none this year); another current version is a 409. */
  baseVersion: number | null
  kind: (typeof LATE_FEE_KINDS)[number]
  amountPaise?: number
  percentBp?: number
  per: (typeof LATE_FEE_PERIODS)[number]
  graceDays: number
  capPaise?: number
  active: boolean
}

export interface ApiLateFeeRun {
  /** The school's day (IST). */
  date: string
  /** Late-fee entries written now (0 on a second run the same day). */
  charged: number
  amountPaise: number
  /** Accounts that got one. */
  accounts: number
  /** Why nothing was charged, when the rule says so. */
  skipped: 'no_rule' | 'inactive' | null
  /** Accounts left alone because their ledger couldn't be read (they need looking at). */
  unreadable?: number
}

// ── Refunds ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** How money is handed back. */
export const REFUND_MODES = ['cash', 'upi', 'card', 'cheque', 'netbanking'] as const
export type RefundMode = (typeof REFUND_MODES)[number] & PaymentMode

export interface ApiRefund {
  id: string
  receiptId: string
  /** The original receipt the money came in on. */
  receiptNo: string
  student: ApiFeeStudent
  amountPaise: number
  mode: RefundMode
  reference: string | null
  reason: string
  requestedByName: string
  requestedOn: string
  status: DecisionStatus
  decision: ApiDecision | null
}

export interface RefundBody {
  receiptId: string
  amountPaise: number
  mode: RefundMode
  /** UPI id, cheque number, card reversal reference. */
  reference?: string
  reason: string
}

export interface RefundDecisionBody {
  decision: 'approved' | 'rejected'
  note?: string
}

export const CONCESSION_LIMITS = {
  reason: 500,
  /** A request or a refund must say why. */
  minReason: 5,
  note: 300,
  reference: 30,
  maxGraceDays: 365,
} as const
