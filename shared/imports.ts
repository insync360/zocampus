// Data imports (Prompt 10; PRD CORE-4): the contract between the app's Import dialogs and the API, and the definition
// of each import kind (its fields, the header names we recognise, its template). The rules that check a row live in
// shared/import-rules.ts, so the dry run and the commit run exactly the same checks.
//
// The flow, for any kind: download the template → upload a CSV or XLSX (a signed link to the file store) → inspect
// (read the header row and propose a column for each field) → dry run (validate every row, match records already on
// file, find duplicates in the file and against the school's records) → validation report (per-row problems with the
// row number and the file's own column name, downloadable) → commit (one transaction, one import_batches row) → undo
// (only while nothing depends on what the batch created).
//
// Kinds built: students (with their guardians, one sheet), staff, opening fee balances (Prompt 16: one ledger entry of
// type opening_balance per student) and last year's marks (Prompt 25: one past_marks row per student, exam and
// subject). Each kind adds a definition and a commit function, not a schema change: a batch's per-kind options live in
// `params`, and what a commit creates is recorded per table in import_records.
export const IMPORT_KINDS = ['students', 'staff', 'opening_balances', 'marks', 'boarders'] as const
export type ImportKind = (typeof IMPORT_KINDS)[number]

export function isImportKind(value: string): value is ImportKind {
  return (IMPORT_KINDS as readonly string[]).includes(value)
}

/** What a file may be, and how big. Checked when the upload is requested, again when it completes, and while parsing. */
export const IMPORT_LIMITS = {
  /** The uploaded file. */
  maxBytes: 5 * 1024 * 1024,
  /** Data rows (the header row not counted): a whole school fits. */
  maxRows: 5_000,
  maxColumns: 60,
  /** One cell's text. */
  maxCellChars: 500,
} as const

export const IMPORT_CONTENT_TYPES = {
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const
export type ImportContentType = (typeof IMPORT_CONTENT_TYPES)[keyof typeof IMPORT_CONTENT_TYPES]

/** The content type for a file name, or null when we can't read that kind of file. */
export function importContentTypeOf(fileName: string): ImportContentType | null {
  const extension = fileName.split('.').pop()?.toLowerCase()
  return extension === 'csv' ? IMPORT_CONTENT_TYPES.csv : extension === 'xlsx' ? IMPORT_CONTENT_TYPES.xlsx : null
}

// ── Fields ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ImportFieldDef {
  key: string
  /** The ZoCampus field, as the Match columns step shows it. */
  label: string
  /** The template's column header. */
  header: string
  /** Header names we recognise (compared after normalizeHeader; the header itself is always one). */
  aliases: readonly string[]
  /** The template's example value. */
  example: string
}

/** A field (or a choice of field sets) the mapping must cover. */
export interface ImportRequirement {
  label: string
  /** Satisfied when every field of any one alternative is matched to a column. */
  anyOf: readonly (readonly string[])[]
}

export interface ImportKindDef {
  kind: ImportKind
  /** "students", "staff members" */
  noun: { one: string; many: string }
  fields: readonly ImportFieldDef[]
  requirements: readonly ImportRequirement[]
}

const f = (key: string, label: string, header: string, aliases: string[], example: string): ImportFieldDef => ({
  key,
  label,
  header,
  aliases: [header, ...aliases],
  example,
})

const ADMISSION_NO_ALIASES = [
  'Admission number',
  'Adm no',
  'Admn no',
  'Admission',
  'SR no',
  'Scholar no',
  'Enrolment no',
  'Enrollment no',
  'Registration no',
  'Reg no',
  'GR no',
]

const STUDENT_FIELDS: readonly ImportFieldDef[] = [
  f(
    'admissionNo',
    'Admission no',
    'Admission no',
    [
      'Admission number',
      'Adm no',
      'Admn no',
      'Admission',
      'SR no',
      'Scholar no',
      'Enrolment no',
      'Enrollment no',
      'Registration no',
      'Reg no',
      'GR no',
    ],
    'APS-2019-1004',
  ),
  f('firstName', 'First name', 'First name', ['Student first name', 'Given name', 'Firstname'], 'Ananya'),
  f(
    'lastName',
    'Last name',
    'Last name',
    ['Surname', 'Family name', 'Student last name', 'Lastname', 'Student surname'],
    'Sharma',
  ),
  f(
    'fullName',
    'Student name (whole)',
    'Student name',
    ['Name', 'Full name', 'Name of student', 'Student full name', 'Student'],
    'Ananya Sharma',
  ),
  f(
    'dob',
    'Date of birth',
    'Date of birth (DD/MM/YYYY)',
    ['Date of birth', 'DOB', 'Birth date', 'Birthdate', 'Birthday'],
    '14/03/2015',
  ),
  f('gender', 'Gender', 'Gender (M/F/O)', ['Gender', 'Sex'], 'F'),
  f('className', 'Class', 'Class', ['Std', 'Standard', 'Grade', 'Class name'], '6'),
  f('sectionName', 'Section', 'Section', ['Div', 'Division', 'Sec', 'Section name'], 'B'),
  f(
    'classSection',
    'Class and section (one column)',
    'Class-section',
    ['Class section', 'Class and section', 'Class & section', 'Class/section', 'Class div', 'Std div'],
    '',
  ),
  f('rollNo', 'Roll no', 'Roll no', ['Roll number', 'Roll'], '7'),
  f('house', 'House', 'House', [], 'Blue'),
  f('apaarId', 'APAAR ID', 'APAAR ID', ['APAAR', 'APAAR no', 'APAAR number'], ''),
  f(
    'guardianName',
    'Parent / guardian name',
    'Parent name',
    ['Guardian name', 'Parent', 'Guardian', 'Parent guardian name'],
    'Kavita Sharma',
  ),
  f(
    'guardianPhone',
    'Parent / guardian mobile',
    'Parent mobile',
    [
      'Parent phone',
      'Guardian mobile',
      'Guardian phone',
      'Mobile',
      'Mobile no',
      'Mobile number',
      'Phone',
      'Phone no',
      'Contact',
      'Contact no',
      'Contact number',
      'WhatsApp no',
    ],
    '98450 22188',
  ),
  f(
    'guardianRelation',
    'Parent / guardian relation',
    'Parent relation',
    ['Relation', 'Relationship', 'Guardian relation'],
    'Mother',
  ),
  f('guardianEmail', 'Parent / guardian email', 'Parent email', ['Guardian email', 'Email', 'Email id'], ''),
  f('fatherName', 'Father’s name', 'Father name', ["Father's name", 'Fathers name', 'Father'], 'Suresh Sharma'),
  f(
    'fatherPhone',
    'Father’s mobile',
    'Father mobile',
    ["Father's mobile", 'Fathers mobile', 'Father phone', 'Father contact', 'Father mobile no'],
    '98450 22187',
  ),
  f('fatherEmail', 'Father’s email', 'Father email', ["Father's email", 'Fathers email'], ''),
  f('motherName', 'Mother’s name', 'Mother name', ["Mother's name", 'Mothers name', 'Mother'], ''),
  f(
    'motherPhone',
    'Mother’s mobile',
    'Mother mobile',
    ["Mother's mobile", 'Mothers mobile', 'Mother phone', 'Mother contact', 'Mother mobile no'],
    '',
  ),
  f('motherEmail', 'Mother’s email', 'Mother email', ["Mother's email", 'Mothers email'], ''),
  f(
    'language',
    'Parents’ language',
    'Language (English/Hindi/Kannada/Telugu)',
    ['Language', 'Preferred language', 'Parent language'],
    'English',
  ),
]

const STAFF_FIELDS: readonly ImportFieldDef[] = [
  f(
    'employeeId',
    'Employee id',
    'Employee id',
    ['Emp id', 'Employee no', 'Emp no', 'Employee code', 'Emp code', 'Staff id', 'Staff no', 'Staff code'],
    'APS-T-027',
  ),
  f('name', 'Name', 'Name', ['Staff name', 'Employee name', 'Full name', 'Teacher name'], 'Kavya Iyer'),
  f(
    'staffType',
    'Teaching or non-teaching',
    'Staff type (Teaching/Non-teaching)',
    ['Staff type', 'Type', 'Category', 'Teaching / non-teaching', 'Teaching non teaching'],
    'Teaching',
  ),
  f('department', 'Department', 'Department', ['Dept'], 'Science'),
  f('designation', 'Designation', 'Designation', ['Role', 'Post', 'Position', 'Title'], 'TGT'),
  f(
    'phone',
    'Mobile',
    'Mobile',
    ['Phone', 'Mobile no', 'Phone no', 'Contact', 'Contact no', 'Mobile number'],
    '98451 33445',
  ),
  f('email', 'Email', 'Email', ['Email id', 'E-mail', 'Mail'], 'kavya.iyer@example.com'),
  f('qualification', 'Qualification', 'Qualification', ['Qualifications', 'Education'], 'M.Sc, B.Ed'),
  f(
    'joiningDate',
    'Joining date',
    'Joining date (DD/MM/YYYY)',
    ['Joining date', 'Date of joining', 'DOJ', 'Joined on', 'Join date', 'Date joined'],
    '01/06/2024',
  ),
  f(
    'employmentType',
    'Employment type',
    'Employment type (Permanent/Probation/Contract)',
    ['Employment type', 'Employment', 'Appointment type', 'Contract type'],
    'Permanent',
  ),
  f(
    'basicPay',
    'Monthly basic pay (₹)',
    'Basic pay (₹ a month)',
    ['Basic pay', 'Basic', 'Basic salary', 'Monthly basic'],
    '45000',
  ),
]

/**
 * Opening fee balances (Prompt 16; PRD CORE-4): what each student owed (or had paid in advance) before ZoCampus, as
 * one ledger entry per student. A negative amount, or one marked "Cr", is an advance held for the family.
 */
const OPENING_BALANCE_FIELDS: readonly ImportFieldDef[] = [
  f('admissionNo', 'Admission no', 'Admission no', ADMISSION_NO_ALIASES, 'APS-2019-1004'),
  f(
    'studentName',
    'Student name (checked)',
    'Student name',
    ['Name', 'Full name', 'Name of student', 'Student full name', 'Student'],
    'Ananya Sharma',
  ),
  f(
    'amount',
    'Opening balance (₹)',
    'Opening balance (₹)',
    [
      'Opening balance',
      'Balance',
      'Amount',
      'Arrears',
      'Dues',
      'Outstanding',
      'Balance due',
      'Amount due',
      'Previous dues',
      'Pending fees',
    ],
    '4500',
  ),
  f('asOf', 'As of', 'As of (DD/MM/YYYY)', ['As of', 'As on', 'As on date', 'Balance date', 'Date'], '31/03/2026'),
  f('note', 'Note', 'Note', ['Remarks', 'Remark', 'Comment', 'Details', 'Particulars'], 'Term 3 of 2025-26 unpaid'),
]

/**
 * Last year's marks (Prompt 25; PRD CORE-4): one row per student, exam and subject of an earlier year, so a school's
 * history comes with it. "AB" in Marks is a student who was absent. The rules are shared/past-marks-rules.ts.
 */
const PAST_MARKS_FIELDS: readonly ImportFieldDef[] = [
  f('admissionNo', 'Admission no', 'Admission no', ADMISSION_NO_ALIASES, 'APS-2019-1004'),
  f(
    'studentName',
    'Student name (checked)',
    'Student name',
    ['Name', 'Full name', 'Name of student', 'Student full name', 'Student'],
    'Ananya Sharma',
  ),
  f('academicYear', 'Academic year', 'Academic year (2025-26)', ['Academic year', 'Year', 'Session', 'AY'], '2025-26'),
  f('className', 'Class last year', 'Class', ['Class last year', 'Std', 'Standard', 'Grade', 'Class-section'], '5-B'),
  f('exam', 'Exam', 'Exam', ['Exam name', 'Examination', 'Test', 'Assessment', 'Term'], 'Annual examination'),
  f('subject', 'Subject', 'Subject', ['Subject name', 'Subject code', 'Paper'], 'Mathematics'),
  f('marks', 'Marks (AB for absent)', 'Marks', ['Marks obtained', 'Score', 'Obtained', 'Mark'], '68'),
  f('maxMarks', 'Max marks', 'Max marks', ['Maximum marks', 'Out of', 'Max', 'Total marks', 'Full marks'], '80'),
]

/**
 * Day-one boarders (Hostel, Task 8): the students already living in the hostel (and already paid for it) when the
 * school starts on ZoCampus, one row per student and bed. Loaded without a hostel fee. The rules are
 * shared/boarders-import-rules.ts.
 */
const BOARDER_FIELDS: readonly ImportFieldDef[] = [
  f('admissionNo', 'Admission no', 'Admission no', ADMISSION_NO_ALIASES, 'APS-2019-1004'),
  f('building', 'Building', 'Building', ['Hostel', 'Hostel building', 'Block', 'Hostel name'], 'Boys Hostel'),
  f('floor', 'Floor', 'Floor', ['Floor name', 'Level', 'Storey'], 'Ground'),
  f('room', 'Room', 'Room', ['Room no', 'Room number', 'Room name'], '101'),
  f('bed', 'Bed', 'Bed', ['Bed no', 'Bed number', 'Bed label', 'Cot'], 'A'),
]

export const IMPORT_KIND_DEFS: Record<ImportKind, ImportKindDef> = {
  boarders: {
    kind: 'boarders',
    noun: { one: 'boarder', many: 'boarders' },
    fields: BOARDER_FIELDS,
    requirements: [
      { label: 'Admission no', anyOf: [['admissionNo']] },
      { label: 'Building', anyOf: [['building']] },
      { label: 'Floor', anyOf: [['floor']] },
      { label: 'Room', anyOf: [['room']] },
      { label: 'Bed', anyOf: [['bed']] },
    ],
  },
  students: {
    kind: 'students',
    noun: { one: 'student', many: 'students' },
    fields: STUDENT_FIELDS,
    requirements: [
      { label: 'Student name', anyOf: [['firstName'], ['fullName']] },
      { label: 'Class and section', anyOf: [['className', 'sectionName'], ['classSection']] },
      { label: 'Date of birth', anyOf: [['dob']] },
      { label: 'Gender', anyOf: [['gender']] },
      {
        label: 'A parent or guardian (name and mobile)',
        anyOf: [
          ['guardianName', 'guardianPhone'],
          ['fatherName', 'fatherPhone'],
          ['motherName', 'motherPhone'],
        ],
      },
    ],
  },
  staff: {
    kind: 'staff',
    noun: { one: 'staff member', many: 'staff members' },
    fields: STAFF_FIELDS,
    requirements: [
      { label: 'Name', anyOf: [['name']] },
      { label: 'Teaching or non-teaching', anyOf: [['staffType']] },
      { label: 'Joining date', anyOf: [['joiningDate']] },
    ],
  },
  opening_balances: {
    kind: 'opening_balances',
    noun: { one: 'opening balance', many: 'opening balances' },
    fields: OPENING_BALANCE_FIELDS,
    requirements: [
      { label: 'Admission no', anyOf: [['admissionNo']] },
      { label: 'Opening balance', anyOf: [['amount']] },
    ],
  },
  marks: {
    kind: 'marks',
    noun: { one: 'mark', many: 'last year’s marks' },
    fields: PAST_MARKS_FIELDS,
    requirements: [
      { label: 'Admission no', anyOf: [['admissionNo']] },
      { label: 'Exam', anyOf: [['exam']] },
      { label: 'Subject', anyOf: [['subject']] },
      { label: 'Marks', anyOf: [['marks']] },
      { label: 'Max marks', anyOf: [['maxMarks']] },
    ],
  },
}

/** The template a school fills in: every field's header and one example row (CSV, which Excel opens). */
export function importTemplateCsv(kind: ImportKind): string {
  const fields = IMPORT_KIND_DEFS[kind].fields.filter(
    (field) => field.key !== 'classSection' && field.key !== 'fullName',
  )
  const quote = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value)
  return `${fields.map((field) => quote(field.header)).join(',')}\r\n${fields.map((field) => quote(field.example)).join(',')}\r\n`
}

const TEMPLATE_NAMES: Record<ImportKind, string> = {
  students: 'student-import-template.csv',
  staff: 'staff-import-template.csv',
  opening_balances: 'opening-balances-import-template.csv',
  marks: 'last-years-marks-import-template.csv',
  boarders: 'hostel-boarders-import-template.csv',
}

export function importTemplateName(kind: ImportKind): string {
  return TEMPLATE_NAMES[kind]
}

// ── The API's contract ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A batch's life:
 *   uploading → inspecting → mapped → validating → validated → committing → committed → undone
 * failed: the file couldn't be read (start a new import). A dry run can be run again from mapped, validated or undone
 * (an undone batch can be checked and committed again); a failed commit goes back to validated with `problem` set.
 */
export const IMPORT_STATUSES = [
  'uploading',
  'inspecting',
  'mapped',
  'validating',
  'validated',
  'committing',
  'committed',
  'undone',
  'failed',
] as const
export type ImportStatus = (typeof IMPORT_STATUSES)[number]

/** Statuses whose work is still running (the dialog polls). */
export const IMPORT_BUSY_STATUSES: readonly ImportStatus[] = ['inspecting', 'validating', 'committing']

/** Field key → the file's column index, or null for "don't import". */
export type ImportMapping = Record<string, number | null>

export interface ImportColumn {
  index: number
  header: string
  /** The first data row's value in this column. */
  sample: string
}

export interface ImportCounts {
  /** Data rows read from the file (blank rows not counted). */
  total: number
  /** Rows the commit will add. */
  new: number
  /** Rows already on file (same record): left as they are. */
  existing: number
  /** Rows with problems: skipped by the commit. */
  errors: number
}

export interface ImportProgress {
  phase: 'inspect' | 'validate' | 'commit'
  done: number
  total: number
}

export interface ApiImportBatch {
  id: string
  kind: ImportKind
  status: ImportStatus
  fileName: string
  sizeBytes: number
  /** After inspecting: the file's columns, in order. */
  columns: ImportColumn[] | null
  /** The mapping the last dry run used (or the proposed one, before a dry run). */
  mapping: ImportMapping | null
  counts: ImportCounts | null
  progress: ImportProgress | null
  /** Why the file couldn't be read, or why the last step failed (the batch keeps its last good status). */
  problem: string | null
  /** What the commit created, per table ("students": 1200, "guardians": 2310 ...). */
  created: Record<string, number> | null
  createdAt: string
  validatedAt: string | null
  committedAt: string | null
  undoneAt: string | null
  /** For a committed batch: whether it can still be undone, and if not, why not. */
  undo: { allowed: boolean; reasons: string[] } | null
}

export interface ImportRowProblem {
  /** The field (ImportFieldDef.key); the report names the file's own column for it. */
  field: string
  message: string
  /** What the cell held (empty when it is hidden from the caller, such as pay). */
  value: string
  /** A machine-readable reason, for the kinds that give one (the day-one boarders: bed_taken, gender_mismatch …). */
  code?: string
}

export type ImportRowStatus = 'new' | 'existing' | 'error'

export interface ApiImportRow {
  /** The row number in the file (the header is row 1 in a typical sheet). */
  rowNo: number
  status: ImportRowStatus
  /** What the row's cells held, by field. */
  cells: Record<string, string>
  errors: ImportRowProblem[]
  /** Things worth knowing that don't stop the row (a guardian already on file is linked). */
  notes: string[]
}

export interface ImportRowsQuery {
  filter?: 'all' | 'errors'
  page?: number
  limit?: number
}

/** POST /v1/imports/:kind: describes the file; the answer has a signed link to PUT it to. */
export interface NewImportBody {
  fileName: string
  contentType: ImportContentType
  sizeBytes: number
}

export interface ImportUploadTicket {
  batch: ApiImportBatch
  upload: { method: 'PUT'; url: string; headers: Record<string, string>; expiresAt: string }
}

/** POST /v1/imports/:kind/:id/validate. */
export interface ImportValidateBody {
  mapping: ImportMapping
}

/** GET /v1/imports/:kind/:id/report: the validation report as a CSV file. */
export interface ImportReport {
  fileName: string
  csv: string
}
