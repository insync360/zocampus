// Fee setup and accounts (Prompt 16; PRD FEE-1): the contract between the app's Fees → Structure tab and the API
// (server/src/routes/fees.ts). Amounts are integer paise. The money rules are shared/fee-ledger.ts.
//
//   GET  /v1/fees/setup?year=2026-27              ApiFeeSetup: every class's current structure, last year's heads,
//                                                 route fees, one-time heads, the sibling rule, accounts generated
//   PUT  /v1/fees/structures/:classId             FeeStructureBody → a new version of the class's structure (applies
//                                                 to accounts generated from now on; existing accounts never change)
//   PUT  /v1/fees/route-fees/:id                  RouteFeeBody → the route's annual fee (new accounts only)
//   POST /v1/fees/accounts/generate               GenerateAccountsBody → an account for every enrolled student who
//                                                 has none this year
//   GET  /v1/fees/accounts/:studentId?year=       ApiFeeAccount: the student's account, read from the ledger (since
//                                                 Prompt 17 a parent may read their own children's, and it lists the
//                                                 payments with their receipts)
import type { FeeFrequency, FeeHeadCategory, LedgerEntryType } from './fee-ledger'
import type { FeeStatus, PaymentMode } from './types/fees'

export interface ApiFeeHead {
  name: string
  category: FeeHeadCategory
  /** Annual amount. */
  amountPaise: number
  frequency: FeeFrequency
}

export interface ApiInstalmentPlan {
  seq: number
  name: string
  dueDate: string
}

export interface ApiFeeStructure {
  id: string
  version: number
  /** How this version came about: loaded with the demo, edited, or copied from the year before. */
  source: 'seed' | 'edit' | 'copy_previous_year'
  heads: ApiFeeHead[]
  instalments: ApiInstalmentPlan[]
  createdAt: string
  createdByName: string
}

export interface ApiClassFees {
  classId: string
  /** "10" */
  className: string
  sortOrder: number
  /** The latest version; null when the class has none yet. */
  structure: ApiFeeStructure | null
}

export interface ApiRouteFee {
  id: string
  /** The route's key ("rt-3"): the demo's mock ids; a real school's own codes. */
  key: string
  name: string
  area: string | null
  amountPaise: number
  /** Students on the route this year. */
  students: number
}

export interface ApiOneTimeHead {
  id: string
  name: string
  amountPaise: number
  refundable: boolean
  note: string
}

export interface ApiSiblingRule {
  id: string
  version: number
  name: string
  /** Basis points: 1,000 = 10%. */
  percentBp: number
  capPaise: number | null
  appliesTo: 'tuition' | 'all'
  active: boolean
}

export interface ApiFeeYear {
  id: string
  /** "2026-27" */
  label: string
}

export interface ApiFeeSetup {
  year: ApiFeeYear
  /** The year before, when the school has it (for "Copy from previous year"). */
  previousYear: ApiFeeYear | null
  /** Every class that has a section this year, in class order. */
  classes: ApiClassFees[]
  /** Last year's heads per class (its latest structure), for "Copy from previous year". */
  previous: { classId: string; className: string; heads: ApiFeeHead[] }[]
  routeFees: ApiRouteFee[]
  oneTimeHeads: ApiOneTimeHead[]
  siblingRule: ApiSiblingRule | null
  /** Fee accounts this year, and students enrolled. */
  accounts: { generated: number; enrolled: number }
}

/** PUT /v1/fees/structures/:classId (for the current year). */
export interface FeeStructureBody {
  /** The version the edit was made on (null: the class has none yet). A different current version is a 409. */
  baseVersion: number | null
  heads: ApiFeeHead[]
  /** The instalment plan; left out, the current version's plan is kept. Required for a class's first structure. */
  instalments?: ApiInstalmentPlan[]
  /** Set when the heads were copied from an earlier year's structure (recorded and audited). */
  copiedFrom?: string
}

/** PUT /v1/fees/route-fees/:id. */
export interface RouteFeeBody {
  amountPaise: number
}

/** POST /v1/fees/accounts/generate: one class, or the whole school. */
export interface GenerateAccountsBody {
  classId?: string
}

export interface GenerateAccountsResult {
  /** Accounts created now. */
  created: number
  /** Students who already had an account this year (left as they are). */
  existing: number
  /** Accounts created with the sibling rule. */
  siblingDiscounts: number
  /** Classes whose students got no account: the class has no fee structure this year. */
  missingStructure: string[]
}

export interface ApiLedgerEntry {
  id: string
  type: LedgerEntryType
  amountPaise: number
  instalmentSeq: number | null
  effectiveOn: string
  description: string
  note: string | null
  reason: string | null
  reversesEntryId: string | null
  createdAt: string
  createdByName: string
}

export interface ApiFeeAccountInstalment {
  /** 0 for an opening balance brought forward. */
  seq: number
  name: string
  dueDate: string
  amountPaise: number
  paidPaise: number
  remainingPaise: number
  status: FeeStatus
  paidOn: string | null
  /** The latest receipt that paid towards it (Prompt 17), if any. */
  receiptNo: string | null
}

/**
 * A payment on the account (Prompt 17): a School OS receipt (counter), or a payment made before School OS (imported
 * with the school's records: no receipt number, never a receipt).
 */
export interface ApiAccountPayment {
  /** The receipt's id; for an imported payment, its ledger entry's id. */
  id: string
  kind: 'receipt' | 'imported'
  receiptNo: string | null
  date: string
  /** "11:05" (IST) for receipts. */
  time: string | null
  amountPaise: number
  mode: PaymentMode | null
  /** What it paid: "Term 3", "Term 1 · paid before School OS". */
  head: string
  status: 'issued' | 'cancelled'
  collectedByName: string | null
  reference: string | null
  remarks: string | null
}

export interface ApiFeeAccount {
  id: string
  studentId: string
  year: ApiFeeYear
  className: string
  structureVersion: number
  /** The heads this student pays (transport only for bus users, at their route's fee). */
  heads: ApiFeeHead[]
  concessions: { name: string; amountPaise: number }[]
  /** Charges less concessions this year. */
  annualFeePaise: number
  openingBalancePaise: number
  paidPaise: number
  advancePaise: number
  /** The sum of the ledger. */
  balancePaise: number
  instalments: ApiFeeAccountInstalment[]
  /** Oldest first. */
  ledger: ApiLedgerEntry[]
  /** Newest first (Prompt 17). */
  payments: ApiAccountPayment[]
}

/** Limits the API checks (and the app's inline edits respect). */
export const FEE_SETUP_LIMITS = {
  maxHeads: 20,
  maxInstalments: 12,
  headName: 40,
  instalmentName: 40,
} as const
