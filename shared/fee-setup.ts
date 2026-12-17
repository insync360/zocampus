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
import type { DueKind, FeeFrequency, FeeHeadCategory, LedgerEntryType } from './fee-ledger'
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
  /** Hostel (Task 7): boarders among these accounts charged their hostel fee now. */
  hostelCharged: number
  /**
   * Boarders among these accounts whose hostel fee could not be charged (Hostel off, or the room's category has no
   * namesake this year): charge them from the allotment (POST /v1/hostel/allotments/:id/charge).
   */
  hostelUncharged: number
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
  /** Payments: the receipt they were taken on; refunds: the receipt the money was handed back from (Prompt 18). */
  receiptNo: string | null
  /** Payments: the guardian who paid, when named (Prompt 18). */
  payerName: string | null
  createdAt: string
  createdByName: string
}

export interface ApiFeeAccountInstalment {
  /**
   * An instalment, a balance brought forward (seq 0), an instalment's late fees (Prompt 18: "Term 3 late fee", a
   * due of its own after the instalment), or an extra charge ("Hostel fee", with its own due date; Dec 2026).
   */
  kind: DueKind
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
  /**
   * Who paid towards it at the counter, as the payments were taken (Prompt 18: two guardians may each pay part of one
   * instalment); a payment that named no guardian is "Not named". Payments made before ZoCampus aren't listed.
   */
  paidBy: { name: string; amountPaise: number }[]
}

/**
 * A payment on the account (Prompt 17): a ZoCampus receipt (counter), or a payment made before ZoCampus (imported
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
  /** What it paid: "Term 3", "Term 1 · paid before ZoCampus". */
  head: string
  status: 'issued' | 'cancelled'
  collectedByName: string | null
  reference: string | null
  remarks: string | null
  /** The guardian who paid, when the counter named one (Prompt 18). */
  payerName: string | null
  /** Handed back from it through approved refunds (Prompt 18). */
  refundedPaise: number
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
  /** Credit held for the family: paid beyond every due, used up by the next charge (Prompt 18). */
  advancePaise: number
  /** Late fees charged this year, net of any waived (Prompt 18). */
  lateFeePaise: number
  /** Money handed back through approved refunds (Prompt 18). */
  refundedPaise: number
  /** The sum of the ledger (negative: credit held). */
  balancePaise: number
  instalments: ApiFeeAccountInstalment[]
  /** Oldest first. */
  ledger: ApiLedgerEntry[]
  /** Newest first (Prompt 17). */
  payments: ApiAccountPayment[]
  /** The student's guardians, for "Paid by" at the counter (Prompt 18). */
  guardians: { id: string; name: string; relation: string | null }[]
  /** What each payer has paid this year through receipts that stand (Prompt 18), largest first. */
  payers: { guardianId: string | null; name: string; paidPaise: number }[]
  /**
   * The office's notes on the account, oldest first (Hostel: "Moved to a cheaper room: consider a concession"). Only
   * when there are any, and never to the family.
   */
  notes?: ApiFeeAccountNote[]
}

export interface ApiFeeAccountNote {
  body: string
  createdAt: string
  createdByName: string
}

/** Limits the API checks (and the app's inline edits respect). */
export const FEE_SETUP_LIMITS = {
  maxHeads: 20,
  maxInstalments: 12,
  headName: 40,
  instalmentName: 40,
} as const
