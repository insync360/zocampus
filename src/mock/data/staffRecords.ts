// Staff console fixtures: HR profile details, documents, appraisal observations and salary templates.
// Salary, leave, attendance and payslips stay in the shared staff fixture and selectors (one source).
import type { NewStaffInput, SalaryTemplate, Staff, StaffDocumentFile, StaffObservation, StaffProfile } from '../types'
import { staff } from './staff'
import { sections } from './school'
import { subjects } from './school'
import { createRng } from './util'

const rng = createRng(2121)
const pad = (n: number, w = 2) => String(n).padStart(w, '0')

/** Periods a week the school expects from a full-time teacher. */
export const PERIOD_NORM = 28

// ── Profiles ──────────────────────────────────────────────────────────────────
const QUALIFICATION: Record<string, string> = {
  Leadership: 'M.Sc. Physics, M.Ed.',
  Mathematics: 'M.Sc. Mathematics, B.Ed.',
  Science: 'M.Sc., B.Ed.',
  English: 'M.A. English, B.Ed.',
  'Social Science': 'M.A. History, B.Ed.',
  Languages: 'M.A., B.Ed.',
  'Computer Science': 'MCA, B.Ed.',
  'Physical Education': 'B.P.Ed.',
  Arts: 'B.F.A.',
  Library: 'M.Lib.I.Sc.',
  Administration: 'B.Com.',
  Accounts: 'M.Com.',
  'Front office': 'BBA',
  Health: 'B.Sc. Nursing',
  IT: 'B.Tech. (IT)',
  Transport: 'SSLC',
  Facilities: 'SSLC',
}

/** Non-teaching staff report to the office administrator, except where noted. */
const REPORTS_TO: Record<string, string | undefined> = {
  'stf-meera': undefined,
  'stf-ramesh': 'stf-meera',
  'stf-kiran': 'stf-shalini',
  'stf-nagaraj': 'stf-imran',
  'stf-mahesh': 'stf-ravi',
}

/** A few people whose employment isn't plain permanent and active. */
const SPECIAL: Record<string, Partial<StaffProfile>> = {
  'stf-prakash': { employmentType: 'Probation', status: 'On probation' },
  'stf-rohit': { employmentType: 'Contract' },
  'stf-abdul': { status: 'Notice period', lastDay: '2026-09-30' },
}

const emailOf = (name: string) => `${name.toLowerCase().replace(/[^a-z ]/g, '').trim().split(/\s+/).join('.')}@aarambh.edu.in`
const phone = () => {
  const d = rng.pick(['98', '97', '99', '94', '90', '88', '80', '70']) + String(rng.int(10_000_000, 99_999_999))
  return `+91 ${d.slice(0, 5)} ${d.slice(5)}`
}

export const staffProfiles: StaffProfile[] = staff.map((s) => ({
  staffId: s.id,
  employmentType: 'Permanent',
  status: 'Active',
  reportingTo: s.id in REPORTS_TO ? REPORTS_TO[s.id] : s.type === 'teaching' ? 'stf-meera' : 'stf-ramesh',
  phone: s.id === 'stf-priya' ? '+91 98451 30742' : phone(),
  email: emailOf(s.name),
  qualification: QUALIFICATION[s.department] ?? 'Graduate',
  lastAppraisal: s.id === 'stf-priya' ? '2026-03-24' : s.type === 'teaching' ? `2026-03-${pad(rng.int(16, 28))}` : `2026-04-${pad(rng.int(2, 10))}`,
  attendanceSource: s.type === 'teaching' ? 'Biometric device 2' : 'Biometric device 1',
  ...SPECIAL[s.id],
}))

/** A profile for someone added in the console. */
export function profileForNewStaff(id: string, input: NewStaffInput): StaffProfile {
  return {
    staffId: id,
    employmentType: input.employmentType,
    status: input.employmentType === 'Probation' ? 'On probation' : 'Active',
    reportingTo: input.reportingTo,
    phone: input.phone,
    email: input.email ?? emailOf(input.name),
    qualification: input.qualification?.trim() || 'Not recorded',
    attendanceSource: input.type === 'teaching' ? 'Biometric device 2' : 'Biometric device 1',
  }
}

// ── Documents ─────────────────────────────────────────────────────────────────
export const STAFF_DOCUMENT_TYPES = ['PAN card', 'Aadhaar', 'Degree certificate', 'B.Ed. certificate', 'Police verification', 'Bank details']
const BANKS = [
  ['HDFC Bank', 'HDFC0001234'],
  ['State Bank of India', 'SBIN0040512'],
  ['Canara Bank', 'CNRB0000417'],
  ['ICICI Bank', 'ICIC0000628'],
]

/** Priya's police verification is due for renewal and not uploaded yet, so the dropzone has a job. */
export const staffDocumentFiles: StaffDocumentFile[] = staff.flatMap((s) => {
  const slug = s.name.replace(/[^A-Za-z ]/g, '').trim().split(/\s+/).join('-')
  const joined = s.joiningDate
  const [bank, ifsc] = rng.pick(BANKS)
  const docs: Omit<StaffDocumentFile, 'id' | 'staffId'>[] = [
    { name: 'PAN card', fileName: `${slug}-pan.pdf`, uploadedOn: joined, masked: `XXXXX${rng.int(1000, 9999)}X` },
    { name: 'Aadhaar', fileName: `${slug}-aadhaar.pdf`, uploadedOn: joined, masked: `XXXX XXXX ${rng.int(1000, 9999)}` },
    { name: 'Degree certificate', fileName: `${slug}-degree.pdf`, uploadedOn: joined },
    ...(QUALIFICATION[s.department]?.includes('B.Ed') ? [{ name: 'B.Ed. certificate', fileName: `${slug}-bed.pdf`, uploadedOn: rng.chance(0.9) ? joined : undefined }] : []),
    ...(s.type === 'teaching'
      ? [{ name: 'Police verification', fileName: `${slug}-police-verification.pdf`, uploadedOn: s.id !== 'stf-priya' && rng.chance(0.6) ? `2026-0${rng.int(4, 8)}-${pad(rng.int(2, 27))}` : undefined }]
      : []),
    { name: 'Bank details', fileName: `${slug}-cancelled-cheque.pdf`, uploadedOn: joined, masked: `A/c XXXXXX${rng.int(1000, 9999)} · ${ifsc} · ${bank}` },
  ]
  return docs.map((d, i) => ({ ...d, id: `sdoc-${s.id}-${i + 1}`, staffId: s.id }))
})

// ── Appraisal observations ────────────────────────────────────────────────────
const NOTES: Record<StaffObservation['rating'], string[]> = {
  Excellent: [
    'Every student attempted the board problems; strong use of real-life examples.',
    'Well-paced lesson with quick checks for understanding after each step.',
    'Excellent classroom routines; the class settled within a minute.',
  ],
  Good: [
    'Clear explanation. The back benches were less involved; try group work.',
    'Good recap at the start. Homework review took too long.',
    'Lesson plan followed well; add a short exit ticket.',
  ],
  'Needs support': ['Several students were off task. Plan a seating change and shorter activities.', 'Pace was too fast for the class. Revisit the previous chapter first.'],
}

const PRIYA_OBSERVATIONS: Omit<StaffObservation, 'id' | 'staffId'>[] = [
  { date: '2026-08-26', by: 'Meera Nair', context: '10-A Maths', rating: 'Excellent', notes: 'Quadratic equations with real-life examples; every student attempted the board problems.' },
  { date: '2026-07-15', by: 'Meera Nair', context: '9-B Maths', rating: 'Good', notes: 'Clear explanation of polynomials. The back benches were less involved; try group work.' },
  { date: '2026-03-24', by: 'Meera Nair', context: 'Annual appraisal 2025-26', rating: 'Excellent', notes: 'Strong class 10 board results. Mentor the two new Maths teachers this year.' },
]

export const staffObservations: StaffObservation[] = staff
  .filter((s) => s.type === 'teaching' && s.id !== 'stf-meera')
  .flatMap((s) => {
    if (s.id === 'stf-priya') return PRIYA_OBSERVATIONS.map((o, i) => ({ ...o, id: `obs-${s.id}-${i + 1}`, staffId: s.id }))
    const contexts = s.sectionIds.length
      ? s.sectionIds.map((sec) => `${sections.find((x) => x.id === sec)?.className}-${sections.find((x) => x.id === sec)?.sectionName} ${subjects.find((x) => x.id === s.subjectIds[0])?.shortName ?? subjects.find((x) => x.id === s.subjectIds[0])?.name ?? ''}`.trim())
      : ['Classroom visit']
    const count = rng.int(0, 2)
    return Array.from({ length: count }, (_, i) => {
      const r = rng.next()
      const rating: StaffObservation['rating'] = r < 0.25 ? 'Excellent' : r < 0.88 ? 'Good' : 'Needs support'
      return { id: `obs-${s.id}-${i + 1}`, staffId: s.id, date: `2026-0${rng.int(7, 8)}-${pad(rng.int(3, 28))}`, by: 'Meera Nair', context: rng.pick(contexts), rating, notes: rng.pick(NOTES[rating]) }
    })
  })

// ── Salary templates (Add staff) ──────────────────────────────────────────────
/** "Junior teacher" is the blueprint's structure: ₹35,000 gross, ₹1,500 PF and PT, ₹33,500 net. */
export const SALARY_TEMPLATES: SalaryTemplate[] = [
  {
    id: 'junior-teacher',
    label: 'Junior teacher',
    basic: 30_000,
    allowances: [
      { name: 'Travel', amount: 3_000 },
      { name: 'Other', amount: 2_000 },
    ],
    deductions: [
      { name: 'Provident fund', amount: 1_300 },
      { name: 'Professional tax', amount: 200 },
    ],
  },
  {
    id: 'senior-teacher',
    label: 'Senior teacher',
    basic: 45_000,
    allowances: [
      { name: 'HRA', amount: 18_000 },
      { name: 'DA', amount: 4_500 },
      { name: 'Transport allowance', amount: 1_600 },
    ],
    deductions: [
      { name: 'Provident fund', amount: 1_800 },
      { name: 'Professional tax', amount: 200 },
    ],
  },
  {
    id: 'office-staff',
    label: 'Office staff',
    basic: 22_000,
    allowances: [
      { name: 'Travel', amount: 2_000 },
      { name: 'Other', amount: 1_000 },
    ],
    deductions: [
      { name: 'Provident fund', amount: 1_800 },
      { name: 'Professional tax', amount: 200 },
    ],
  },
  {
    id: 'support-staff',
    label: 'Support staff',
    basic: 16_000,
    allowances: [{ name: 'Travel', amount: 1_500 }],
    deductions: [{ name: 'Provident fund', amount: 1_800 }],
  },
]

/** Departments for Add staff, in the order the school lists them. */
export const DEPARTMENTS = [...new Set(staff.map((s: Staff) => s.department))]
