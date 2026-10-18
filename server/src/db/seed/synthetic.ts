// Small synthetic schools: "Test School B" for leak tests against the demo school, and the pairs of schools the
// integration tests load. Deterministic: the same options always give the same school.
import type { SeedData } from './data'

export interface SyntheticOptions {
  key: string
  name: string
  /** Defaults to the key. */
  subdomain?: string
  /** Students, split across two sections; each gets two guardians. */
  students: number
  lifecycleState?: SeedData['school']['lifecycleState']
}

const FIRST = ['Asha', 'Bharat', 'Chitra', 'Dev', 'Esha', 'Farhan', 'Gita', 'Hari', 'Isha', 'Jai']
const LAST = ['Kumar', 'Lal', 'Mehra', 'Nair', 'Oberoi', 'Prasad', 'Qadri', 'Rao']

export function syntheticSchool({
  key,
  name,
  subdomain = key,
  students,
  lifecycleState = 'setup',
}: SyntheticOptions): SeedData {
  // A per-school phone prefix keeps numbers distinct between schools, like real families.
  const prefix = 70_000 + (Array.from(key).reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 9_000, 7) + 1_000)
  const phone = (n: number) => `+91 ${prefix} ${String(10_000 + n).slice(-5)}`
  const sections = [
    { key: 'sec-1a', className: '1', sectionName: 'A', room: 'Room 1', classTeacherKey: 'stf-t1' },
    { key: 'sec-2a', className: '2', sectionName: 'A', room: 'Room 2', classTeacherKey: 'stf-t2' },
  ]
  const studentRows = Array.from({ length: students }, (_, i) => {
    const section = sections[i % 2]!
    return {
      key: `stu-${i + 1}`,
      admissionNo: `${key.toUpperCase()}-${String(i + 1).padStart(4, '0')}`,
      firstName: FIRST[i % FIRST.length]!,
      lastName: LAST[i % LAST.length]!,
      sectionKey: section.key,
      rollNo: Math.floor(i / 2) + 1,
      dob: `2019-0${(i % 9) + 1}-1${i % 9}`,
      gender: i % 2 ? ('F' as const) : ('M' as const),
      house: 'Blue',
      apaarId: String(100_000_000_000 + prefix * 1_000 + i),
    }
  })
  const guardians = studentRows.flatMap((s, i) => [
    {
      key: `gdn-${i + 1}-f`,
      name: `Father ${s.lastName}`,
      relation: 'father' as const,
      phone: phone(i * 2),
      language: 'en',
      hasWhatsApp: true,
    },
    {
      key: `gdn-${i + 1}-m`,
      name: `Mother ${s.lastName}`,
      relation: 'mother' as const,
      phone: phone(i * 2 + 1),
      language: 'hi',
      hasWhatsApp: false,
    },
  ])
  const staff = [
    {
      key: 'stf-head',
      employeeId: 'P-001',
      name: `${name} Principal`,
      type: 'teaching' as const,
      designation: 'Principal',
    },
    {
      key: 'stf-t1',
      employeeId: 'T-001',
      name: 'Teacher One',
      type: 'teaching' as const,
      designation: 'Teacher',
      reportingToKey: 'stf-head',
    },
    {
      key: 'stf-t2',
      employeeId: 'T-002',
      name: 'Teacher Two',
      type: 'teaching' as const,
      designation: 'Teacher',
      reportingToKey: 'stf-head',
    },
    {
      key: 'stf-office',
      employeeId: 'N-001',
      name: 'Office Admin',
      type: 'non-teaching' as const,
      designation: 'Office administrator',
      reportingToKey: 'stf-head',
    },
  ].map((s, i) => ({
    ...s,
    department: s.type === 'teaching' ? 'Academics' : 'Administration',
    joiningDate: '2024-06-01',
    basicPay: 30_000 + i * 1_000,
    phone: phone(9_000 + i),
    email: `${s.key}@${subdomain}.example.com`,
    employmentType: 'Permanent' as const,
    status: 'Active' as const,
  }))

  return {
    school: { key, name, subdomain, lifecycleState, board: 'CBSE', city: 'Mysuru', state: 'Karnataka' },
    // Prompt 35: synthetic guardians have agreed to the optional uses (a test that needs otherwise records a refusal).
    privacy: { consent: { mode: 'granted', unanswered: [] } },
    academicYears: [{ label: '2026-27', startsOn: '2026-04-01', endsOn: '2027-03-31', current: true }],
    bellSchedule: [
      { period: 1, startTime: '09:00', endTime: '09:45' },
      { period: 2, startTime: '09:45', endTime: '10:30' },
    ],
    subjects: [
      { key: 'sub-mat', name: 'Mathematics', code: 'MAT' },
      { key: 'sub-eng', name: 'English', code: 'ENG' },
    ],
    sections,
    staff,
    staffDocuments: staff.map((s) => ({
      key: `${s.key}-pan`,
      staffKey: s.key,
      name: 'PAN card',
      fileName: `${s.key}-pan.pdf`,
      uploadedOn: '2024-06-01',
      masked: 'XXXXX1234X',
    })),
    students: studentRows,
    guardians,
    studentGuardians: studentRows.flatMap((s, i) => [
      { studentKey: s.key, guardianKey: `gdn-${i + 1}-f` },
      { studentKey: s.key, guardianKey: `gdn-${i + 1}-m` },
    ]),
    // The student file (Prompt 9): one note, a health record and a birth certificate each.
    studentNotes: studentRows.map((s) => ({
      key: `note-${s.key}`,
      studentKey: s.key,
      date: '2026-07-01',
      kind: 'remark' as const,
      category: 'Academic' as const,
      text: 'Settled in well this term.',
      by: 'Teacher One',
    })),
    studentHealth: studentRows.map((s, i) => ({
      studentKey: s.key,
      bloodGroup: 'O+',
      allergies: 'None',
      measurements: [{ term: 'Term 1', heightCm: 120, weightKg: 22 }],
      emergencyContact: { name: `Uncle ${s.lastName}`, relation: 'Uncle', phone: phone(5_000 + i) },
    })),
    studentDocuments: studentRows.map((s) => ({
      key: `doc-${s.key}-birth`,
      studentKey: s.key,
      name: 'Birth certificate',
      fileName: `${s.key}-birth-certificate.pdf`,
      uploadedOn: '2026-06-01',
    })),
  }
}
