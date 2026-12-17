// Privacy: consent, rights requests, exports, retention and offboarding (Prompt 35; PRD CMP-1..CMP-4). The contract
// between the app and the API, and the pure rules both use. The notice text is shared/privacy-notice.ts.
//
// WHAT THIS FILE DOES NOT DO: it takes no legal position. Where the prompt and the PRD give a rule (which uses need
// consent, that receipts and published results are never deleted) it is written here with its source. Where they are
// silent (how long a record must be kept, how fast a request must be answered) nothing is assumed: the default is to
// keep, the period is the school's to set, and the gap is listed in server/README.md "Privacy" for the lawyer.

// ── Consent ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The optional uses a parent is asked about (Prompt 35: "consents per purpose (photographs, messaging channels,
 * location)"). The paid messaging channels are SMS and WhatsApp; push and in-app notices are the app itself.
 */
export const CONSENT_PURPOSES = ['photographs', 'sms', 'whatsapp', 'location'] as const
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number]

/** About one child: asked per guardian per child. */
export const CHILD_PURPOSES = ['photographs', 'location'] as const satisfies readonly ConsentPurpose[]
/** About the guardian's own phone: asked once per guardian. */
export const GUARDIAN_PURPOSES = ['sms', 'whatsapp'] as const satisfies readonly ConsentPurpose[]

export function isChildPurpose(purpose: ConsentPurpose): boolean {
  return (CHILD_PURPOSES as readonly string[]).includes(purpose)
}

export const CONSENT_PURPOSE_LABEL: Record<ConsentPurpose, string> = {
  photographs: 'Photographs',
  sms: 'SMS messages',
  whatsapp: 'WhatsApp messages',
  location: 'Bus location',
}

/**
 * What a guardian said. `declined`: asked and said no, never having agreed. `withdrawn`: agreed earlier, then said no.
 * Both mean "no consent"; they are kept apart because the record must show what happened.
 */
export const CONSENT_DECISIONS = ['granted', 'declined', 'withdrawn'] as const
export type ConsentDecision = (typeof CONSENT_DECISIONS)[number]

/** How it was given: by the guardian in the app (signed in with a code sent to their phone), or on a paper form. */
export const CONSENT_METHODS = ['app', 'paper'] as const
export type ConsentMethod = (typeof CONSENT_METHODS)[number]

/**
 * Which purposes a school asks about: photographs always; a messaging channel only when the school has it; location
 * only when the school has the Operations module (transport), since nothing else uses location.
 */
export function applicablePurposes(school: {
  messagingChannels: readonly string[]
  operationsOn: boolean
}): ConsentPurpose[] {
  return CONSENT_PURPOSES.filter((p) => {
    if (p === 'sms' || p === 'whatsapp') return school.messagingChannels.includes(p)
    if (p === 'location') return school.operationsOn
    return true
  })
}

/**
 * Whether a student document is a photograph of the child. Documents are named by the office in free text, so this
 * goes by the name: any name with the word photo, photograph, picture, portrait or selfie in it ("Photo", "Passport
 * photo", "Student photograph 2026", "ID photo"). A photocopy or a "Photo ID proof" is not a photograph. The one place a photograph of a
 * student is stored on real data in v1. A photograph filed under another name ("Sports day") is not recognised: a
 * typed "this is a photograph" flag on the document is the follow-up (server/README.md, Privacy, known gaps).
 */
export function isPhotographDocument(docType: string): boolean {
  // "Photo ID proof" is an identity document, not a photograph of the child.
  // Nor is a photo copy / photostat of a certificate.
  if (/photo[\s-]*(id|identity)([^a-z]|$)|photo[\s-]*(copy|copies|stat)/i.test(docType)) return false
  return /(^|[^a-z])(photo(graph)?s?|pictures?|pics?|portraits?|selfies?)([^a-z]|$)/i.test(docType)
}

/** What the API says instead of the picture. */
export const PHOTOGRAPH_WITHHELD =
  'This photograph can’t be shown: a parent has not agreed to photographs of this student (Settings → Privacy).'

/** One guardian's latest word on one purpose (for one child, or for themselves). */
export interface ConsentState {
  decision: ConsentDecision | null
  decidedAt: string | null
  method: ConsentMethod | null
  noticeVersion: string | null
}

export const NO_CONSENT: ConsentState = { decision: null, decidedAt: null, method: null, noticeVersion: null }

/**
 * Whether a use that is about a CHILD may go ahead, from every linked guardian's latest decision: at least one
 * guardian has agreed and none has said no. One parent's refusal stops it. (Whether one parent's consent is enough
 * when the other is silent is a question for the lawyer; this is the cautious reading.)
 */
export function childConsentAllows(latestPerGuardian: readonly (ConsentDecision | null)[]): boolean {
  return (
    latestPerGuardian.some((d) => d === 'granted') &&
    !latestPerGuardian.some((d) => d === 'declined' || d === 'withdrawn')
  )
}

/**
 * Where a use about a child stands, and why, from each linked parent's latest answer (a parent is a person: their
 * guardian rows count once). The ONE rule: the server's checks, the office's "in effect" and the parent's own screens
 * all come from here, so they can't disagree. Names only, never a contact detail.
 */
export interface ChildConsentEffect {
  allowed: boolean
  agreedBy: string[]
  refusedBy: string[]
  notAnswered: string[]
}

export function childConsentEffect(
  parents: readonly { name: string; decision: ConsentDecision | null }[],
): ChildConsentEffect {
  return {
    allowed: childConsentAllows(parents.map((p) => p.decision)),
    agreedBy: parents.filter((p) => p.decision === 'granted').map((p) => p.name),
    refusedBy: parents.filter((p) => p.decision === 'declined' || p.decision === 'withdrawn').map((p) => p.name),
    notAnswered: parents.filter((p) => p.decision === null).map((p) => p.name),
  }
}

/** A parent's view of a child's use: the effect, with the other parents only (this parent's own answer is shown apart). */
export interface ChildConsentView {
  allowed: boolean
  othersAgreed: string[]
  othersRefused: string[]
  othersNotAnswered: string[]
}

/** The decision to record when a guardian answers: a "no" after a "yes" is a withdrawal. */
export function decisionFor(granted: boolean, previous: ConsentDecision | null): ConsentDecision {
  if (granted) return 'granted'
  return previous === 'granted' ? 'withdrawn' : 'declined'
}

/** Whether the guardian still has to be asked: no answer yet, or an answer given under an older notice. */
export function consentPending(state: ConsentState, currentVersion: string): boolean {
  return state.decision === null || state.noticeVersion !== currentVersion
}

/** GET /api/v1/privacy/me: the signed-in parent's notice, choices and the school's grievance contact. */
export interface MyPrivacy {
  notice: { version: string; status: 'draft' | 'approved' }
  /** The purposes this school asks about, in order. */
  purposes: ConsentPurpose[]
  /** The parent's own channels (sms, whatsapp). */
  mine: Partial<Record<ConsentPurpose, ConsentState>>
  children: {
    studentId: string
    name: string
    consents: Partial<Record<ConsentPurpose, ConsentState>>
    /** Whether each use is on for the child, counting every parent's answer, and what is missing. */
    effect: Partial<Record<ConsentPurpose, ChildConsentView>>
  }[]
  /** Something above has no answer under the current notice: the app asks before anything else. */
  pending: boolean
  officer: GrievanceOfficer | null
  /** The school's own target for answering a request, in days. Not a legal time limit. */
  responseTargetDays: number
}

/** PUT /api/v1/privacy/me/consents */
export interface ConsentAnswers {
  noticeVersion: string
  language: string
  answers: { purpose: ConsentPurpose; studentId?: string; granted: boolean }[]
}

/** The school's view of one student's consents (GET /api/v1/privacy/consents). */
export interface StudentConsentRow {
  studentId: string
  name: string
  admissionNo: string
  section: string | null
  guardians: {
    guardianId: string
    name: string
    relation: string
    /** Has signed in to the app at least once. */
    consents: Partial<Record<ConsentPurpose, ConsentState>>
  }[]
  /** Per child purpose: whether the use may go ahead (childConsentAllows). */
  allowed: Partial<Record<ConsentPurpose, boolean>>
}

export interface ConsentOverview {
  purposes: ConsentPurpose[]
  notice: { version: string; status: 'draft' | 'approved' }
  /** Students with at least one answer from a guardian, students with none, and guardians' withdrawals. */
  summary: { students: number; answered: number; waiting: number; withdrawn: number }
  rows: StudentConsentRow[]
  total: number
  page: number
  pageSize: number
}

/** POST /api/v1/privacy/consents/paper: the school records a signed paper form (the upload is required). */
export interface PaperConsentInput {
  guardianId: string
  /** The day the form was signed (IST), not after today. */
  signedOn: string
  answers: { purpose: ConsentPurpose; studentId?: string; granted: boolean }[]
  form: { uploadId: string; fileName: string; contentType: string; sizeBytes: number }
}

export const PAPER_FORM_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const
export const PAPER_FORM_MAX_BYTES = 10 * 1024 * 1024

// ── The grievance officer and the school's own settings ─────────────────────────────────────────────────────────────

export interface GrievanceOfficer {
  name: string
  email: string | null
  phone: string | null
}

/** GET / PUT /api/v1/privacy/settings */
export interface PrivacySettings {
  officer: GrievanceOfficer | null
  /** The school's target for answering a request. Shown to parents as a target, never as a legal deadline. */
  responseTargetDays: number
}

export const DEFAULT_RESPONSE_TARGET_DAYS = 30
export const RESPONSE_TARGET_RANGE = { min: 1, max: 90 } as const

// ── Rights requests ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What a guardian can ask for. Prompt 35 and CMP-2 name viewing and correcting data and a grievance contact; erasure is
 * built to the main session's brief (a reviewed, two-step action by the school). Nomination is not in the prompt or the
 * PRD and is not built.
 */
export const REQUEST_KINDS = ['access', 'correction', 'erasure', 'grievance'] as const
export type RequestKind = (typeof REQUEST_KINDS)[number]

export const REQUEST_KIND_LABEL: Record<RequestKind, string> = {
  access: 'See my data',
  correction: 'Correct my data',
  erasure: 'Delete my child’s data',
  grievance: 'Complaint',
}

export const REQUEST_STATUSES = ['open', 'in_progress', 'completed', 'rejected', 'withdrawn'] as const
export type RequestStatus = (typeof REQUEST_STATUSES)[number]

export const REQUEST_STATUS_LABEL: Record<RequestStatus, string> = {
  open: 'New',
  in_progress: 'In progress',
  completed: 'Completed',
  rejected: 'Declined',
  withdrawn: 'Withdrawn by the parent',
}

export function requestClosed(status: RequestStatus): boolean {
  return status === 'completed' || status === 'rejected' || status === 'withdrawn'
}

/** Status changes the school may make by hand (erasure completes only by running the erasure). */
export function requestMoveAllowed(kind: RequestKind, from: RequestStatus, to: RequestStatus): boolean {
  if (requestClosed(from) || from === to) return false
  if (to === 'withdrawn' || to === 'open') return false
  if (to === 'completed' && kind === 'erasure') return false
  return true
}

/** The day a request is due by the school's own target: the day it was raised plus the target (IST dates). */
export function requestDueOn(raisedOn: string, targetDays: number): string {
  const [y, m, d] = raisedOn.split('-').map(Number)
  const due = new Date(Date.UTC(y!, m! - 1, d! + targetDays))
  return due.toISOString().slice(0, 10)
}

export const REQUEST_TEXT_MAX = 2000

export interface ExportSummary {
  id: string
  status: ExportStatus
  requestedAt: string
  readyAt: string | null
  /** Files are removed after this (EXPORT_KEEP_DAYS). */
  expiresAt: string | null
  parts: { name: string; sizeBytes: number }[]
  /** Rows per file in the export, and how many documents. */
  contents: Record<string, number> | null
  problem: string | null
}

export interface PrivacyRequest {
  id: string
  /** DR-<n>, per school. */
  ref: string
  kind: RequestKind
  status: RequestStatus
  student: { id: string; name: string; admissionNo: string } | null
  guardian: { id: string; name: string } | null
  /** How it reached the school. */
  raisedVia: 'app' | 'school'
  raisedByName: string
  raisedAt: string
  dueOn: string
  overdue: boolean
  details: string | null
  response: string | null
  handledByName: string | null
  closedAt: string | null
  export: ExportSummary | null
  erasure: ErasureProgress | null
}

/** POST /api/v1/privacy/me/requests (a parent), and with guardianId POST /api/v1/privacy/requests (the school). */
export interface RaiseRequestInput {
  kind: RequestKind
  /** Needed for erasure; optional otherwise (the whole family). */
  studentId?: string
  details?: string
}

// ── Exports ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const EXPORT_SCOPES = ['family', 'student', 'school'] as const
export type ExportScope = (typeof EXPORT_SCOPES)[number]
export const EXPORT_STATUSES = ['queued', 'running', 'ready', 'failed', 'expired'] as const
export type ExportStatus = (typeof EXPORT_STATUSES)[number]

/** How long an export's files stay in the file store before the nightly job removes them. */
export const EXPORT_KEEP_DAYS = 7
/** A download link lasts this long (the file store's DOWNLOAD_LINK_SECONDS). */
export const EXPORT_LINK_MINUTES = 5

export interface SchoolExport extends ExportSummary {
  scope: ExportScope
  student: { id: string; name: string } | null
  requestedByName: string
}

// ── Erasure ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What stays when a student's data is erased, and why. These are the records the PRD makes permanent; ZoCampus has
 * no way to delete them at a real school (database triggers refuse), so erasure keeps them and says so. Whether the law
 * requires, allows or limits keeping each of them, and for how long, is for the school's lawyer: nothing here is a
 * legal retention period.
 */
export const ERASURE_KEPT = [
  {
    key: 'fees',
    label: 'Fee records',
    what: 'The fee account, charges, payments, receipts, concessions and refunds, with the payer’s name as written on each receipt, and any hostel stay a fee was charged for',
    why: 'Financial records are never edited or deleted in ZoCampus (PRD FEE-2, FEE-4).',
  },
  {
    key: 'results',
    label: 'Exam results',
    what: 'Marks on submitted papers, their moderation trail and published report cards',
    why: 'Published results are frozen (PRD ACA-3, ACA-4).',
  },
  {
    key: 'certificates',
    label: 'Certificates and the student’s history at the school',
    what: 'Transfer certificates issued, and the record of admission, section changes, withdrawal, promotion and leaving',
    why: 'A transfer certificate is an issued document from the school’s gapless series, and the student’s history is append-only (PRD CORE-5).',
  },
  {
    key: 'archived',
    label: 'Records of a closed school year',
    what: 'Attendance, report-card remarks and class records of a year the school has closed with its year rollover',
    why: 'A closed (archived) year is read-only (PRD CORE-6).',
  },
  {
    key: 'identity',
    label: 'Name and admission record',
    what: 'The student’s name, admission number, date of birth, gender and class history',
    why: 'The fee, exam, certificate and closed-year records above refer to them: without them those records could not be read.',
  },
  {
    key: 'audit',
    label: 'Audit log',
    what: 'The record of who changed what (names, phones and emails masked), attendance corrections already made, and the lists of who each circular went to: these keep the student’s record number',
    why: 'The audit log can’t be edited or deleted (PRD AUTH-8).',
  },
  {
    key: 'request',
    label: 'This request',
    what: 'The request, who reviewed and ran it, and the list of what was deleted and kept',
    why: 'So the school can show what it did.',
  },
] as const
export type ErasureKeptKey = (typeof ERASURE_KEPT)[number]['key']

export interface ErasurePlan {
  student: { id: string; name: string; admissionNo: string; status: string }
  /** Why it can't run now ([] when it can). */
  blockers: string[]
  /** What will be deleted: a plain name and the number of records (files included). */
  deletes: { key: string; label: string; count: number }[]
  /** What will stay, with the reason, and how many records. */
  kept: { key: ErasureKeptKey | 'guardian'; label: string; what: string; why: string; count: number }[]
  /** Guardians linked only to this student: deleted, or kept with the reason. */
  guardians: { id: string; name: string; action: 'delete' | 'anonymise' | 'keep'; why: string }[]
  /** GET …/erasure only: the person asking reviewed it, so may not run it (two people). */
  reviewedByYou?: boolean
}

export interface ErasureProgress {
  /** Set once the run has begun: from then it can't be withdrawn or rejected, only run to its end. */
  startedAt: string | null
  reviewedByName: string | null
  reviewedAt: string | null
  executedByName: string | null
  executedAt: string | null
  /** What was deleted and kept, as run (null until then). */
  outcome: ErasureOutcome | null
}

export interface ErasureOutcome {
  deleted: Record<string, number>
  files: number
  kept: { key: string; label: string; why: string; count: number }[]
  guardians: { action: 'delete' | 'anonymise' | 'keep'; why: string }[]
  /** The student's consent history at the time (purpose, decision, day, method), kept with the request. */
  consents: { purpose: string; decision: string; on: string; method: string }[]
}

// ── Retention ───────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The retention schedule's categories. `auto: true`: the school may set a period, and the nightly job deletes what is
 * older. Everything else is kept: either ZoCampus cannot delete it (the PRD makes it permanent) or neither the prompt
 * nor the PRD gives a period, and the default is to keep.
 */
export const RETENTION_CATEGORIES = [
  {
    key: 'former_students',
    label: 'Students who have left',
    where:
      'Health record, documents, office notes, attendance, leave requests, homework ticks, messages, queries, PTM bookings, last year’s imported marks, consents',
    auto: true,
    counts: 'after the student was withdrawn or graduated',
    basis:
      'No period is given in the product requirements. Kept until the school sets one. The same records an erasure request removes; fee and exam records stay.',
  },
  {
    key: 'notifications',
    label: 'In-app notifications',
    where: 'The bell list of each parent and staff member',
    auto: true,
    counts: 'after the notification was created',
    basis: 'No period is given in the product requirements. Kept until the school sets one.',
  },
  {
    key: 'import_files',
    label: 'Import spreadsheets',
    where: 'Uploaded spreadsheets and their staged rows (the imported records themselves are not touched)',
    auto: true,
    counts: 'after the import finished',
    basis: 'No period is given in the product requirements. Kept until the school sets one.',
  },
  {
    key: 'fees',
    label: 'Fees, receipts and refunds',
    where: 'Fee accounts, the ledger, payments, receipts, day closings, concessions, refunds, gateway records',
    auto: false,
    counts: '',
    basis:
      'Kept. Financial records are never edited or deleted in ZoCampus (PRD FEE-2, FEE-4). The legal period is for the school’s lawyer to confirm.',
  },
  {
    key: 'payroll',
    label: 'Payroll and payslips',
    where:
      'Payroll runs, payslips and their statutory record (PF, ESI, PT, TDS), salary structures, loans, leave ledger, claims, staff PAN, UAN and ESI numbers, the school’s TAN and registrations',
    auto: false,
    counts: '',
    basis:
      'Kept. A locked payroll run never changes (PRD HR-4). The legal period is for the school’s lawyer to confirm.',
  },
  {
    key: 'results',
    label: 'Exam results and report cards',
    where: 'Marks on submitted papers, the moderation trail, published report cards',
    auto: false,
    counts: '',
    basis: 'Kept. Published results are frozen (PRD ACA-4). The legal period is for the school’s lawyer to confirm.',
  },
  {
    key: 'audit',
    label: 'Audit log',
    where: 'Who changed what and when, with personal details masked',
    auto: false,
    counts: '',
    basis:
      'Kept. The audit log can’t be edited or deleted (PRD AUTH-8). The legal period is for the school’s lawyer to confirm.',
  },
  {
    key: 'current_records',
    label: 'Current students, guardians and staff',
    where: 'Student, guardian and staff records, attendance registers, timetable, homework, circulars',
    auto: false,
    counts: '',
    basis: 'Kept while the school uses ZoCampus. No period is given in the product requirements.',
  },
  {
    key: 'privacy_records',
    label: 'Consent records and privacy requests',
    where: 'Every consent answer, paper consent forms, requests and what was done about them',
    auto: false,
    counts: '',
    basis: 'Kept as the school’s record of consent. No period is given in the product requirements.',
  },
  {
    key: 'exports',
    label: 'Data exports',
    where: 'Zip files prepared for a parent or the school',
    auto: false,
    counts: '',
    basis: 'Removed 7 days after they are prepared (a fixed product rule, so copies don’t pile up).',
  },
] as const
export type RetentionCategory = (typeof RETENTION_CATEGORIES)[number]['key']
export const AUTO_RETENTION_CATEGORIES = RETENTION_CATEGORIES.filter((c) => c.auto).map((c) => c.key)
export type AutoRetentionCategory = 'former_students' | 'notifications' | 'import_files'

export function isAutoCategory(key: string): key is AutoRetentionCategory {
  return (AUTO_RETENTION_CATEGORIES as readonly string[]).includes(key)
}

/** A period the school may set: 1 month to 25 years. null: keep. */
export const RETENTION_MONTHS_RANGE = { min: 1, max: 300 } as const

export interface RetentionRule {
  category: RetentionCategory
  label: string
  where: string
  /** The school may set a period. */
  auto: boolean
  counts: string
  /** Months to keep; null: kept (no period set, or it can't be deleted). */
  months: number | null
  /** The product's note on why, and the school's own note when it set a period. */
  basis: string
  schoolNote: string | null
  updatedByName: string | null
  updatedAt: string | null
  /**
   * A period that erases students' records takes two people: true while it waits for a second leader. The nightly
   * job leaves the category alone until then.
   */
  awaitingSecond: boolean
  confirmedByName: string | null
  confirmedAt: string | null
}

/** The categories whose period needs a second leader before the job acts on it. */
export const RETENTION_TWO_PERSON: readonly string[] = ['former_students']

export interface RetentionRunResult {
  dryRun: boolean
  ranAt: string
  /** Per category with a period: what was (or would be) deleted. */
  categories: {
    category: AutoRetentionCategory
    months: number
    cutoff: string
    items: number
    records: number
    /** Dry run only: the period still waits for a second leader, so tonight's job would not act on it. */
    awaitingSecond?: boolean
    /** Items the run could not finish (they are tried again the next night). */
    failed?: number
  }[]
  /** Export files past their 7 days. */
  expiredExports: number
}

export interface RetentionSchedule {
  rules: RetentionRule[]
  lastRun: (RetentionRunResult & { by: 'job' }) | null
}

/** The day before which a category's records are due for deletion: today minus the period, in months (IST dates). */
export function retentionCutoff(today: string, months: number): string {
  const [y, m, d] = today.split('-').map(Number)
  const first = new Date(Date.UTC(y!, m! - 1 - months, 1))
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d!, last))).toISOString().slice(0, 10)
}

// ── Offboarding (the platform console) ──────────────────────────────────────────────────────────────────────────────

export const OFFBOARDING_STATUSES = [
  'started',
  'export_running',
  'export_ready',
  'scheduled',
  'deleting',
  'deleted',
] as const
export type OffboardingStatus = (typeof OFFBOARDING_STATUSES)[number]

/**
 * What the platform keeps after a school's data is deleted, and why. The certificate lists these with their counts.
 * The periods are not stated here: they are the platform's own legal questions (GST records) for the lawyer.
 */
export const OFFBOARDING_KEPT = [
  {
    table: 'schools',
    label: 'The school’s name, address, GSTIN and plan',
    why: 'Tax invoices refer to the school; its contacts, settings and test whitelist are cleared.',
  },
  {
    table: 'billing_invoices',
    label: 'Tax invoices, credit notes, payments and notices issued to the school',
    why: 'GST documents from a gapless series have no delete path by design (PRD BILL-3).',
  },
  {
    table: 'usage_daily',
    label: 'Daily usage counts (messages, storage, active users)',
    why: 'The basis of the invoices above; counts only, no person’s data.',
  },
  {
    table: 'platform_audit',
    label: 'The platform’s audit of its own actions on the school',
    why: 'The platform audit can’t be edited or deleted.',
  },
  {
    table: 'audit_log',
    label: 'The school’s audit log (who changed what, personal details masked)',
    why: 'The audit log can’t be edited or deleted (PRD AUTH-8). A period for it is an open question for the lawyer.',
  },
  {
    table: 'school_offboardings',
    label: 'This offboarding record and its certificate of deletion',
    why: 'The proof of what was exported and deleted, and when.',
  },
] as const

export interface OffboardingCounts {
  /** Rows per table that would be (or were) deleted. */
  tables: Record<string, number>
  rows: number
  files: number
  /** Sign-in accounts that belong to no other school. */
  accounts: number
  /** Rows per kept table. */
  kept: Record<string, number>
}

export interface DeletionCertificate {
  number: string
  school: { id: string; name: string; subdomain: string }
  offboardedOn: string | null
  exportReadyAt: string | null
  agreedDeleteOn: string
  deletedAt: string
  deletedBy: string
  counts: OffboardingCounts
  kept: { table: string; label: string; why: string; rows: number }[]
  /** Copies outside the live system, and when they go. */
  backups: string
  /** sha256 of the certificate's contents (everything above), so a copy can be checked against the record. */
  digest: string
}

export interface OffboardingView {
  school: { id: string; name: string; subdomain: string; state: string; isDemo: boolean; isTraining: boolean }
  /** Why the steps can't start ([] when they can): the school must be Offboarded and not the demo school. */
  blockers: string[]
  status: OffboardingStatus | null
  export: {
    status: 'none' | 'running' | 'ready' | 'failed'
    startedAt: string | null
    readyAt: string | null
    problem: string | null
    parts: { name: string; sizeBytes: number }[]
    contents: Record<string, number> | null
  }
  /** The date agreed with the school, and the note recording the agreement. */
  deleteOn: string | null
  agreedNote: string | null
  /** The last dry run: what would be deleted today. */
  dryRun: (OffboardingCounts & { at: string }) | null
  /** Deletion may run now: the export is ready, a date is agreed and has come. */
  canDelete: boolean
  whyNotDelete: string[]
  /**
   * The deletion itself, which runs after the request that started it has answered: running, stopped with a reason
   * (run it again: it carries on from what is left), or done (the certificate is there).
   */
  deletion: { status: 'none' | 'running' | 'failed' | 'done'; startedAt: string | null; problem: string | null }
  certificate: DeletionCertificate | null
  kept: readonly { table: string; label: string; why: string }[]
  today: string
}
