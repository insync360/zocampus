// Student records for the admin console: remarks and incidents, health, documents, guardians' app installs,
// certificate serials and the sample Excel import. Also the builder the store uses to admit a new student.
import type {
  CertificateType,
  FeeAccount,
  FeeInstalment,
  Guardian,
  ImportRow,
  LineItem,
  NewStudentInput,
  NoteCategory,
  Student,
  StudentDocument,
  StudentHealth,
  StudentNote,
} from '../types'
import { feeStructures, sections, TODAY_ISO } from './school'
import { staff, TEACHING } from './staff'
import { guardians, students } from './students'
import { schoolSections } from './console'
import { addDays, createRng, round100, sum, weekdayOf } from './util'

const rng = createRng(1818)
const staffName = (id?: string) => staff.find((s) => s.id === id)?.name ?? 'Class teacher'
const round1 = (n: number) => Math.round(n * 10) / 10
const pad = (n: number, w = 2) => String(n).padStart(w, '0')

function phone(r = rng) {
  const digits = r.pick(['98', '97', '99', '94', '90', '88', '80', '70']) + String(r.int(10_000_000, 99_999_999))
  return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`
}

// ── Office notes and incidents ────────────────────────────────────────────────
// Teachers' own remarks live in the staff track's studentRemarks; these are the school file's notes and incidents.
export const NOTE_CATEGORIES: NoteCategory[] = ['Academic', 'Behaviour', 'Sports', 'Health', 'Achievement', 'Discipline', 'Safety']
/** Categories recorded as incidents (the rest are remarks). */
export const INCIDENT_CATEGORIES: NoteCategory[] = ['Discipline', 'Health', 'Safety']
export const incidentCategory = (c: NoteCategory) => INCIDENT_CATEGORIES.includes(c)

const REMARK_TEXT: Record<NoteCategory, string[]> = {
  Academic: [
    'Completes homework on time and neatly.',
    'Needs more practice with word problems.',
    'Asked thoughtful questions during the revision class.',
    'Handwriting has improved this term.',
    'Full marks in the class test.',
  ],
  Behaviour: [
    'Helped a new classmate settle in.',
    'Talks during lessons. Spoke to the student about it.',
    'Polite and helpful in the library.',
    'Looked after the class plants all month.',
  ],
  Sports: ['Selected for the inter-house relay team.', 'Good sportsmanship at the house trials.', 'Practising regularly for the sports day long jump.'],
  Health: [
    'Felt unwell in period 3; rested in the sick room and went home at noon.',
    'Squints at the board. Parents advised an eye check-up.',
    'Minor knee scrape during PE. First aid given.',
  ],
  Achievement: ['Second place in the inter-school spell bee.', 'Poem published in the school magazine.', 'Won the class science quiz.'],
  Discipline: [
    'Came without the ID card three times this week.',
    'Used a mobile phone during lunch. Phone returned to the parent.',
    'Argument with a classmate during PE. Both students counselled.',
    'Late to the morning assembly twice this week.',
  ],
  Safety: ['Climbed the compound wall near the gate. Counselled, and parents informed.', 'Brought a compass with a loose point to PE. Taken away and returned to the parent.'],
}

/** Rahul's teacher remarks come from the staff fixture; these are the office's entries on his file. */
const RAHUL_NOTES: Omit<StudentNote, 'id' | 'studentId'>[] = [
  { date: '2026-08-21', kind: 'incident', category: 'Discipline', text: 'Left the lab without returning the burette. Returned it the next day after a reminder.', by: 'Ravi Kumar' },
  { date: '2026-08-05', kind: 'remark', category: 'Achievement', text: 'Second place in the inter-house quiz for Kaveri house.', by: 'Anitha Rao' },
  { date: '2026-07-18', kind: 'remark', category: 'Sports', text: "Selected for the school's under-16 football team.", by: 'Harpreet Singh' },
]

function notesFor(s: Student): StudentNote[] {
  if (s.id === 'stu-rahul') return RAHUL_NOTES.map((r, i) => ({ ...r, id: `note-${s.id}-${i + 1}`, studentId: s.id }))
  const r = rng.next()
  const count = r < 0.3 ? 0 : r < 0.6 ? 1 : r < 0.85 ? 2 : 3
  const classTeacher = sections.find((x) => x.id === s.sectionId)?.classTeacherId
  return Array.from({ length: count }, (_, i) => {
    const category = rng.pick(NOTE_CATEGORIES)
    let date = addDays('2026-06-15', rng.int(0, 86))
    if (weekdayOf(date) === 0) date = addDays(date, -1)
    const by =
      category === 'Sports' ? 'Harpreet Singh' : category === 'Health' ? 'Mary Thomas' : category === 'Academic' ? staffName(rng.pick(Object.values(TEACHING[s.sectionId] ?? {}))) : staffName(classTeacher)
    return { id: `note-${s.id}-${i + 1}`, studentId: s.id, date, kind: incidentCategory(category) ? 'incident' : 'remark', category, text: rng.pick(REMARK_TEXT[category]), by }
  })
}

export const studentNotes: StudentNote[] = students.flatMap(notesFor)

// ── Health ────────────────────────────────────────────────────────────────────
const BLOOD = ['O+', 'O+', 'O+', 'B+', 'B+', 'B+', 'A+', 'A+', 'AB+', 'O-', 'B-', 'A-']
const ALLERGIES = ['None', 'None', 'None', 'None', 'None', 'None', 'None', 'Dust', 'Peanuts', 'Pollen', 'Lactose intolerance', 'Penicillin']
const CONTACTS = ['Ravi', 'Sunil', 'Meena', 'Lata', 'Vijay', 'Geeta', 'Arun', 'Usha']
const CONTACT_RELATIONS = ['Uncle', 'Aunt', 'Grandfather', 'Grandmother', 'Family friend']
export const HEALTH_TERMS = ['Term 1', 'Term 2', 'Term 3']

export function blankHealth(studentId: string): StudentHealth {
  return {
    studentId,
    bloodGroup: 'Not recorded',
    allergies: 'Not recorded',
    measurements: HEALTH_TERMS.map((term) => ({ term, heightCm: null, weightKg: null })),
    emergencyContact: { name: '', relation: '', phone: '' },
  }
}

/** Term 1 measured in June, Term 2 in the first week of September, Term 3 not yet. */
export const studentHealth: StudentHealth[] = students.map((s) => {
  // Rough growth-chart averages: about 5.4 cm a year from 108 cm at age 5; BMI rising from 15 to about 20 by 16.
  const age = 2026 - Number(s.dob.slice(0, 4))
  const h = Math.min(185, 108 + (age - 5) * 5.4 + rng.normal() * 4 + (s.gender === 'M' && age > 12 ? 3 : 0))
  const w = (15 + Math.max(0, age - 5) * 0.45 + rng.normal() * 1.2) * (h / 100) ** 2
  const base: StudentHealth = {
    studentId: s.id,
    bloodGroup: rng.pick(BLOOD),
    allergies: rng.pick(ALLERGIES),
    measurements: [
      { term: 'Term 1', heightCm: round1(h), weightKg: round1(w) },
      { term: 'Term 2', heightCm: round1(h + 1 + rng.next() * 1.5), weightKg: round1(w + 0.4 + rng.next()) },
      { term: 'Term 3', heightCm: null, weightKg: null },
    ],
    emergencyContact: { name: `${rng.pick(CONTACTS)} ${s.lastName}`, relation: rng.pick(CONTACT_RELATIONS), phone: phone() },
  }
  if (s.id === 'stu-rahul') {
    return {
      ...base,
      bloodGroup: 'B+',
      allergies: 'Dust (mild)',
      measurements: [
        { term: 'Term 1', heightCm: 168.4, weightKg: 57.6 },
        { term: 'Term 2', heightCm: 169.3, weightKg: 58.4 },
        { term: 'Term 3', heightCm: null, weightKg: null },
      ],
      emergencyContact: { name: 'Mahesh Sharma', relation: 'Uncle', phone: '+91 98441 55210' },
    }
  }
  return base
})

// ── Documents ─────────────────────────────────────────────────────────────────
export const DOCUMENT_TYPES = ['Birth certificate', 'TC from previous school', 'Aadhaar', 'Photo']
const DOC_SLUGS = ['birth-certificate', 'transfer-certificate', 'aadhaar', 'photo']

/** Rahul's TC is still missing, so the dropzone has something to do. */
export const studentDocuments: StudentDocument[] = students.flatMap((s) => {
  const joinYear = Number(s.admissionNo.split('-')[1]) || 2020
  const slug = `${s.firstName}-${s.lastName}`.replace(/[^A-Za-z-]/g, '')
  const admitted = `${joinYear}-05-${pad(rng.int(10, 28))}`
  return DOCUMENT_TYPES.map((name, i) => {
    const present = s.id === 'stu-rahul' ? i !== 1 : i === 0 || (i === 1 ? rng.chance(0.75) : i === 2 ? rng.chance(0.9) : rng.chance(0.95))
    return {
      id: `doc-${s.id}-${i + 1}`,
      studentId: s.id,
      name,
      fileName: `${slug}-${DOC_SLUGS[i]}.${i === 3 ? 'jpg' : 'pdf'}`,
      uploadedOn: present ? (i === 3 ? `2026-06-0${rng.int(2, 9)}` : admitted) : undefined,
      masked: i === 2 ? `XXXX XXXX ${rng.int(1000, 9999)}` : undefined,
    }
  })
})

// ── Guardians' app installs ───────────────────────────────────────────────────
const NO_APP = new Set(guardians.filter((g) => g.id !== 'gdn-suresh' && g.id !== 'gdn-kavita' && rng.chance(0.18)).map((g) => g.id))
const FIXTURE_GUARDIANS = new Set(guardians.map((g) => g.id))
/** Guardians created this session (Add student, import, admissions) haven't installed the app yet. */
export const guardianHasApp = (id: string) => FIXTURE_GUARDIANS.has(id) && !NO_APP.has(id)

// ── Certificates ──────────────────────────────────────────────────────────────
export const CERTIFICATE_TYPES: Record<CertificateType, { label: string; short: string; code: string; issuedBefore: number }> = {
  bonafide: { label: 'Bonafide certificate', short: 'Bonafide', code: 'BON', issuedBefore: 42 },
  study: { label: 'Study certificate', short: 'Study', code: 'STU', issuedBefore: 18 },
  conduct: { label: 'Conduct certificate', short: 'Conduct', code: 'CON', issuedBefore: 11 },
  transfer: { label: 'Transfer certificate', short: 'Transfer certificate', code: 'TC', issuedBefore: 6 },
}
export const certificateSerial = (type: CertificateType, n: number) => `APS/${CERTIFICATE_TYPES[type].code}/2026-27/${pad(n, 4)}`

// ── Sample Excel import: four sections not yet on School OS ───────────────────
const IMPORT_SECTION_IDS = ['sec-10b', 'sec-10c', 'sec-9a', 'sec-9c']
const BOYS = ['Aarav', 'Karthik', 'Rohan', 'Nikhil', 'Vivaan', 'Sai', 'Arjun', 'Ishaan', 'Farhan', 'Joel', 'Pranav', 'Tejas', 'Harsh', 'Vignesh', 'Adarsh', 'Yash']
const GIRLS = ['Saanvi', 'Meghana', 'Riya', 'Harini', 'Zoya', 'Tanvi', 'Aditi', 'Keerthi', 'Ishita', 'Maria', 'Nandana', 'Sravya', 'Avni', 'Deeksha', 'Simran', 'Pallavi']
const SURNAMES = ['Gowda', 'Verma', 'Iyer', 'Nair', 'Reddy', 'Patel', 'Khan', 'Shetty', 'Joshi', 'Das', 'Kulkarni', 'Mehta', 'Rao', 'Fernandes', 'Singh', 'Hegde']
const FATHERS = ['Manjunath', 'Rajesh', 'Senthil', 'Anil', 'Srinivas', 'Hitesh', 'Imran', 'Girish', 'Deepak', 'Subhash', 'Prakash', 'Francis']

export const IMPORT_FILE = { name: 'Aarambh-students-10B-10C-9A-9C.xlsx', sheet: 'Students' }
/** The spreadsheet's own column headers ("your columns"). */
export const IMPORT_COLUMNS = ['Student First Name', 'Surname', 'Std', 'Div', 'DOB', 'Sex', 'Parent Name', 'Parent Mobile', 'Adm No']
/** Our fields, the column each maps to by default, and whether it's required. */
export const IMPORT_FIELDS: { key: keyof Omit<ImportRow, 'rowNo' | 'error'>; label: string; defaultColumn: string; required: boolean }[] = [
  { key: 'firstName', label: 'First name', defaultColumn: 'Student First Name', required: true },
  { key: 'lastName', label: 'Last name', defaultColumn: 'Surname', required: true },
  { key: 'className', label: 'Class', defaultColumn: 'Std', required: true },
  { key: 'sectionName', label: 'Section', defaultColumn: 'Div', required: true },
  { key: 'dob', label: 'Date of birth', defaultColumn: 'DOB', required: true },
  { key: 'gender', label: 'Gender', defaultColumn: 'Sex', required: true },
  { key: 'guardianName', label: 'Guardian name', defaultColumn: 'Parent Name', required: true },
  { key: 'guardianPhone', label: 'Guardian phone', defaultColumn: 'Parent Mobile', required: true },
  { key: 'admissionNo', label: 'Admission no', defaultColumn: 'Adm No', required: false },
]

/** "31/02/2011" → "2011-02-31" is rejected; returns the ISO date when the day exists. */
export function parseImportDate(dmy: string): string | undefined {
  const m = dmy.match(/^(\d{2})\/(\d{2})\/(\d{4})$/)
  if (!m) return undefined
  const [, d, mo, y] = m.map(Number)
  const date = new Date(y, mo - 1, d)
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d ? `${y}-${pad(mo)}-${pad(d)}` : undefined
}

/** Row-level checks for the import preview. */
export function validateImportRow(r: Omit<ImportRow, 'error' | 'rowNo'>): string | undefined {
  if (!r.firstName.trim() || !r.lastName.trim()) return 'Name is missing.'
  if (!schoolSections.some((s) => s.className === r.className && s.sectionName === r.sectionName)) return `Class ${r.className}-${r.sectionName} doesn't exist.`
  if (!parseImportDate(r.dob)) return `Date of birth ${r.dob} is not a real date.`
  const digits = r.guardianPhone.replace(/\D/g, '')
  if (digits.length !== 10) return `Parent mobile has ${digits.length} digits. It needs 10.`
  return undefined
}

function buildImport(): ImportRow[] {
  const r = createRng(1919)
  const rows: Omit<ImportRow, 'rowNo' | 'error'>[] = []
  let adm = 3000
  for (const id of IMPORT_SECTION_IDS) {
    const sec = schoolSections.find((s) => s.id === id)!
    const birthYear = sec.className === '10' ? 2010 : 2011
    for (let i = 0; i < sec.strength; i++) {
      const boy = r.chance(0.5)
      const lastName = r.pick(SURNAMES)
      const dob = new Date(birthYear, 5 + r.int(0, 11), r.int(1, 28))
      rows.push({
        firstName: r.pick(boy ? BOYS : GIRLS),
        lastName,
        className: sec.className,
        sectionName: sec.sectionName,
        dob: `${pad(dob.getDate())}/${pad(dob.getMonth() + 1)}/${dob.getFullYear()}`,
        gender: boy ? 'M' : 'F',
        guardianName: `${r.pick(FATHERS)} ${lastName}`,
        guardianPhone: phone(r).slice(4),
        admissionNo: `APS-${2017 + r.int(0, 3)}-${(adm += r.int(1, 7))}`,
      })
    }
  }
  // Two rows that fail validation.
  rows.splice(36, 0, { firstName: 'Aditya', lastName: 'Menon', className: '10', sectionName: 'C', dob: '31/02/2011', gender: 'M', guardianName: 'Rajeev Menon', guardianPhone: '98451 22340', admissionNo: 'APS-2019-3950' })
  rows.splice(111, 0, { firstName: 'Fatima', lastName: 'Shaikh', className: '9', sectionName: 'A', dob: '14/03/2012', gender: 'F', guardianName: 'Salim Shaikh', guardianPhone: '98450 1234', admissionNo: 'APS-2020-3955' })
  return rows.map((row, i) => ({ ...row, rowNo: i + 2, error: validateImportRow(row) }))
}

export const importSample: ImportRow[] = buildImport()

const HOUSES = ['Ganga', 'Yamuna', 'Kaveri', 'Godavari']

/** An import row as Add-student input. Undefined if the row doesn't validate. */
export function importRowToInput(row: ImportRow): NewStudentInput | undefined {
  const section = schoolSections.find((s) => s.className === row.className && s.sectionName === row.sectionName)
  const dob = parseImportDate(row.dob)
  if (!section || !dob || validateImportRow(row)) return undefined
  const digits = row.guardianPhone.replace(/\D/g, '')
  return {
    firstName: row.firstName,
    lastName: row.lastName,
    dob,
    gender: row.gender === 'F' ? 'F' : 'M',
    house: HOUSES[row.rowNo % 4],
    sectionId: section.id,
    guardians: [{ name: row.guardianName, relation: 'father', phone: `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`, language: 'en', hasWhatsApp: true }],
    concessions: [],
    admissionNo: row.admissionNo || undefined,
    paidBeforeSchoolOS: true,
  }
}

// ── Admission ─────────────────────────────────────────────────────────────────
/** Classes a new student can join: those with a fee structure. */
export const ADMISSION_CLASSES = feeStructures.map((f) => f.className)

/**
 * A new student's fee account from the class fee structure (Transport only with a route). Terms already past
 * their due date fall due on the admission date. Imported records count Terms 1 and 2 as paid before School OS.
 */
export function feeAccountForAdmission(student: Student, className: string, concessions: LineItem[], paidBefore = false): FeeAccount | undefined {
  const structure = feeStructures.find((f) => f.className === className)
  if (!structure) return undefined
  const heads = structure.heads.filter((h) => h.name !== 'Transport' || student.routeId)
  const annualFee = sum(heads) - sum(concessions)
  const part = round100(annualFee / 3)
  const instalments: FeeInstalment[] = structure.instalments.map((inst, i) => {
    const amount = i < 2 ? part : annualFee - part * 2
    if (paidBefore && i < 2) return { name: inst.name, dueDate: inst.dueDate, amount, status: 'paid', paidOn: inst.dueDate }
    return { name: inst.name, dueDate: inst.dueDate < TODAY_ISO ? TODAY_ISO : inst.dueDate, amount, status: 'due' }
  })
  const paid = sum(instalments.filter((i) => i.status === 'paid'))
  return { studentId: student.id, heads, annualFee, paid, due: annualFee - paid, concessions, instalments }
}

/** Builds the student, guardians and fee account for an admission. `seq` makes the ids unique. */
export function buildAdmission(input: NewStudentInput, ctx: { students: Student[]; seq: number }) {
  const section = schoolSections.find((s) => s.id === input.sectionId)
  const id = `stu-adm-${ctx.seq}`
  const newGuardians: Guardian[] = input.guardians.map((g, i) => ({ ...g, id: `gdn-adm-${ctx.seq}-${i + 1}` }))
  const rollNo = 1 + ctx.students.filter((s) => s.sectionId === input.sectionId).reduce((m, s) => Math.max(m, s.rollNo), 0)
  const student: Student = {
    id,
    admissionNo: input.admissionNo ?? `APS-2026-${4000 + ctx.seq}`,
    firstName: input.firstName.trim(),
    lastName: input.lastName.trim(),
    sectionId: input.sectionId,
    rollNo,
    dob: input.dob,
    gender: input.gender,
    house: input.house,
    guardianIds: newGuardians.map((g) => g.id),
    siblingIds: [],
    routeId: input.routeId,
    stopName: input.stopName,
    apaarId: input.apaarId ?? '',
    attendancePct: 0,
    feeStatus: 'due',
  }
  const account = section ? feeAccountForAdmission(student, section.className, input.concessions, input.paidBeforeSchoolOS) : undefined
  if (account) student.feeStatus = account.due <= 0 ? 'paid' : 'due'
  return { student, guardians: newGuardians, account }
}
