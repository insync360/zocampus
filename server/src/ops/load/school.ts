// One synthetic school at launch size, as seed data the app's own loader takes (src/db/seed/load.ts): the load test's
// schools go in through the same path, isolation and constraints as the demo school. Deterministic: the same number
// always gives the same school.
//
// Launch size (docs/PRD.md: 10 schools, about 1,250 students and 75 teachers each, 300 registers and 3,000 people
// online across them at the morning peak). Each synthetic school has:
//   30 sections (classes 1 to 10, sections A to C) of 40 students = 1,200 students, two guardians each
//   60 teachers (30 of them class teachers) + principal, office admin, accountant, 2 office staff = 65 staff
//   a 6-period, 6-day timetable with no teacher in two rooms at once
//   the last SCHOOL_DAYS of morning registers for every section (about 6% not present), so reads have history
//   a fee structure per class with three instalments and the first instalment paid by 3 in 5 (optional)
// Ten of them give 300 morning registers and 12,000 students.
import type { SeedData } from '../../db/seed/data'
import { SYNTHETIC_EMAIL_DOMAIN, SYNTHETIC_NAME_PREFIX } from './guards'

export const CLASSES = 10
export const SECTIONS_PER_CLASS = 3
export const STUDENTS_PER_SECTION = 40
export const TEACHERS = 60
export const PERIODS = 6
export const HISTORY_SCHOOL_DAYS = 20
const SECTION_NAMES = ['A', 'B', 'C'] as const
const SUBJECTS = [
  { key: 'sub-eng', name: 'English', code: 'ENG' },
  { key: 'sub-mat', name: 'Mathematics', code: 'MAT' },
  { key: 'sub-sci', name: 'Science', code: 'SCI' },
  { key: 'sub-soc', name: 'Social Science', code: 'SOC' },
  { key: 'sub-hin', name: 'Hindi', code: 'HIN' },
  { key: 'sub-kan', name: 'Kannada', code: 'KAN' },
] as const

const FIRST = ['Asha', 'Bharat', 'Chitra', 'Dev', 'Esha', 'Farhan', 'Gita', 'Hari', 'Isha', 'Jai', 'Kiran', 'Lata']
const LAST = ['Kumar', 'Lal', 'Mehra', 'Nair', 'Oberoi', 'Prasad', 'Qadri', 'Rao', 'Shetty', 'Thomas', 'Verma']

export interface LoadSchoolOptions {
  /** 1 to 20: the school's number (loadtest-01 ...). */
  number: number
  /** The run's "today" in IST (YYYY-MM-DD): history ends the day before, and the year contains it. */
  today: string
  /** Fee structures, accounts and first-instalment payments. Off where the school must be deletable afterwards. */
  withFees: boolean
  /** Tests only: a smaller school of the same shape. */
  size?: { classes: number; studentsPerSection: number; historyDays: number }
}

export interface LoadPerson {
  staffKey?: string
  guardianKey?: string
  name: string
  email?: string
  phone: string
  role: 'teacher' | 'principal' | 'admin' | 'accountant' | 'parent'
  /** Teachers: the section they are class teacher of (the first 30). Parents: their child's section. */
  sectionKey?: string
  /** Parents: their child. */
  studentKey?: string
}

export interface LoadSchool {
  data: SeedData
  /** Who signs in during the test: every teacher, the principal, the admin, the accountant, and `parents` parents. */
  people: LoadPerson[]
}

const pad = (n: number, width: number) => String(n).padStart(width, '0')
export const schoolKeyOf = (number: number) => `loadtest-${pad(number, 2)}`
export const sectionKeyOf = (classNo: number, section: string) => `sec-${classNo}${section.toLowerCase()}`

/** +91 1SS NNNNNNN: never a real Indian mobile (those start 6 to 9), so nothing could ever be delivered to it. */
function phone(schoolNumber: number, n: number): string {
  return `+911${pad(schoolNumber, 2)}${pad(n, 7)}`
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** The last `count` days before `today` that are not Sundays, oldest first. */
export function schoolDaysBefore(today: string, count: number): string[] {
  const days: string[] = []
  for (let back = 1; days.length < count; back++) {
    const day = addDays(today, -back)
    if (new Date(`${day}T00:00:00Z`).getUTCDay() !== 0) days.push(day)
  }
  return days.reverse()
}

/** The April-to-March academic year containing `today`. */
export function academicYearOf(today: string): { label: string; startsOn: string; endsOn: string } {
  const year = Number(today.slice(0, 4))
  const start = today.slice(5, 7) >= '04' ? year : year - 1
  return { label: `${start}-${pad((start + 1) % 100, 2)}`, startsOn: `${start}-04-01`, endsOn: `${start + 1}-03-31` }
}

/** A small deterministic generator (mulberry32), so "about 6% absent" is the same every run. */
function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function loadTestSchool({ number, today, withFees, size }: LoadSchoolOptions): LoadSchool {
  const classes = size?.classes ?? CLASSES
  const perSection = size?.studentsPerSection ?? STUDENTS_PER_SECTION
  const historyDays = size?.historyDays ?? HISTORY_SCHOOL_DAYS
  const key = schoolKeyOf(number)
  const year = academicYearOf(today)
  const email = (local: string) => `${local}.${key}@${SYNTHETIC_EMAIL_DOMAIN}`
  const teacherKey = (i: number) => `stf-t${pad(i + 1, 2)}`

  const sections = Array.from({ length: classes }, (_, c) =>
    SECTION_NAMES.slice(0, SECTIONS_PER_CLASS).map((name, s) => ({
      key: sectionKeyOf(c + 1, name),
      className: String(c + 1),
      sectionName: name,
      room: `Room ${c * SECTIONS_PER_CLASS + s + 1}`,
      // Teacher n is the class teacher of section n: 30 class teachers, 30 subject teachers.
      classTeacherKey: teacherKey(c * SECTIONS_PER_CLASS + s),
    })),
  ).flat()

  const staffBase = [
    {
      key: 'stf-head',
      employeeId: 'P-001',
      name: 'Load Principal',
      type: 'teaching' as const,
      designation: 'Principal',
    },
    ...Array.from({ length: TEACHERS }, (_, i) => ({
      key: teacherKey(i),
      employeeId: `T-${pad(i + 1, 3)}`,
      name: `${FIRST[i % FIRST.length]!} ${LAST[(i * 7) % LAST.length]!}`,
      type: 'teaching' as const,
      designation: 'Teacher',
    })),
    {
      key: 'stf-admin',
      employeeId: 'N-001',
      name: 'Load Admin',
      type: 'non-teaching' as const,
      designation: 'Office administrator',
    },
    {
      key: 'stf-accounts',
      employeeId: 'N-002',
      name: 'Load Accountant',
      type: 'non-teaching' as const,
      designation: 'Accountant',
    },
    {
      key: 'stf-office1',
      employeeId: 'N-003',
      name: 'Load Office One',
      type: 'non-teaching' as const,
      designation: 'Front office',
    },
    {
      key: 'stf-office2',
      employeeId: 'N-004',
      name: 'Load Office Two',
      type: 'non-teaching' as const,
      designation: 'Front office',
    },
  ]
  const staff = staffBase.map((s, i) => ({
    ...s,
    department: s.type === 'teaching' ? 'Academics' : 'Administration',
    joiningDate: '2024-06-01',
    basicPay: 30_000 + (i % 10) * 1_000,
    phone: phone(number, 9_000_000 + i),
    email: email(s.key),
    employmentType: 'Permanent' as const,
    status: 'Active' as const,
    ...(s.key === 'stf-head' ? {} : { reportingToKey: 'stf-head' }),
  }))

  const students = sections.flatMap((section, sIndex) =>
    Array.from({ length: perSection }, (_, r) => {
      const n = sIndex * perSection + r
      return {
        key: `stu-${pad(n + 1, 4)}`,
        admissionNo: `LT${pad(number, 2)}-${pad(n + 1, 4)}`,
        firstName: FIRST[n % FIRST.length]!,
        lastName: LAST[(n * 5) % LAST.length]!,
        sectionKey: section.key,
        rollNo: r + 1,
        dob: `${2021 - Number(section.className)}-0${(n % 9) + 1}-1${n % 9}`,
        gender: n % 2 ? ('F' as const) : ('M' as const),
        house: ['Blue', 'Green', 'Red', 'Yellow'][n % 4]!,
      }
    }),
  )
  const guardians = students.flatMap((s, n) => [
    {
      key: `gdn-${pad(n + 1, 4)}-f`,
      name: `Father ${s.lastName}`,
      relation: 'father' as const,
      phone: phone(number, n * 2),
      language: 'en',
      hasWhatsApp: true,
    },
    {
      key: `gdn-${pad(n + 1, 4)}-m`,
      name: `Mother ${s.lastName}`,
      relation: 'mother' as const,
      phone: phone(number, n * 2 + 1),
      language: n % 3 ? 'kn' : 'hi',
      hasWhatsApp: false,
    },
  ])

  // Period p of section s is taken by teacher (s + 7(p-1)) mod 60: for one period that maps the 30 sections to 30
  // different teachers, so nobody is in two rooms. Period 1 is the class teacher's. One subject per period.
  const takes = (sIndex: number, period: number) => teacherKey((sIndex + 7 * (period - 1)) % TEACHERS)
  const timetableSlots = sections.flatMap((section, sIndex) =>
    [1, 2, 3, 4, 5, 6].flatMap((day) =>
      Array.from({ length: PERIODS }, (_, p) => ({
        sectionKey: section.key,
        day,
        period: p + 1,
        subjectKey: SUBJECTS[p]!.key,
        teacherKey: takes(sIndex, p + 1),
        room: section.room,
      })),
    ),
  )
  const subjectTeachers = sections.flatMap((section, sIndex) =>
    SUBJECTS.map((subject, p) => ({
      sectionKey: section.key,
      subjectKey: subject.key,
      teacherKey: takes(sIndex, p + 1),
    })),
  )

  const rand = random(number * 7919)
  const bySection = new Map<string, string[]>()
  for (const s of students) bySection.set(s.sectionKey, [...(bySection.get(s.sectionKey) ?? []), s.key])
  const attendanceRegisters = schoolDaysBefore(today, historyDays)
    // Only days inside the academic year (a run in early April has a short history).
    .filter((day) => day >= year.startsOn)
    .flatMap((date) =>
      sections.map((section, sIndex) => {
        const marks: Record<string, 'absent' | 'late' | 'halfday' | 'leave'> = {}
        for (const studentKey of bySection.get(section.key) ?? []) {
          const roll = rand()
          if (roll < 0.04) marks[studentKey] = 'absent'
          else if (roll < 0.05) marks[studentKey] = 'late'
          else if (roll < 0.06) marks[studentKey] = 'leave'
        }
        return {
          sectionKey: section.key,
          date,
          markedAt: `08:${pad(40 + (sIndex % 20), 2)}`,
          markedByKey: section.classTeacherKey,
          marks,
        }
      }),
    )

  const startYear = Number(year.label.slice(0, 4))
  const fees: SeedData['fees'] = withFees
    ? {
        accountsRaisedOn: year.startsOn,
        structures: Array.from({ length: classes }, (_, c) => ({
          year: year.label,
          className: String(c + 1),
          heads: [
            { name: 'Tuition', category: 'tuition' as const, amount: 30_000 + c * 2_000, frequency: 'annual' as const },
            { name: 'Activities', category: 'other' as const, amount: 3_000, frequency: 'annual' as const },
          ],
          instalments: [
            { name: 'Term 1', dueDate: `${startYear}-04-15` },
            { name: 'Term 2', dueDate: `${startYear}-09-15` },
            { name: 'Term 3', dueDate: `${startYear + 1}-01-15` },
          ],
        })),
        routeFees: [],
        studentRoutes: [],
        oneTimeHeads: [],
        concessionRules: [],
        approvedConcessions: [],
        priorPayments: students
          .filter((_, n) => n % 5 < 3)
          .map((s) => ({
            key: `pay-${s.key}`,
            studentKey: s.key,
            date: `${startYear}-04-10`,
            amount: 11_000,
            mode: 'upi' as const,
            instalment: 'Term 1',
          })),
      }
    : undefined

  const data: SeedData = {
    school: {
      key,
      name: `${SYNTHETIC_NAME_PREFIX}School ${pad(number, 2)}`,
      subdomain: key,
      // Setup: people can sign in and work, and the school is never billed or counted as live.
      lifecycleState: 'setup',
      board: 'CBSE',
      city: 'Mysuru',
      state: 'Karnataka',
    },
    academicYears: [{ ...year, current: true }],
    bellSchedule: Array.from({ length: PERIODS }, (_, p) => ({
      period: p + 1,
      startTime: `${pad(9 + p, 2)}:00`,
      endTime: `${pad(9 + p, 2)}:45`,
    })),
    subjects: [...SUBJECTS],
    sections,
    staff,
    staffDocuments: [],
    students,
    guardians,
    studentGuardians: students.flatMap((s, n) => [
      { studentKey: s.key, guardianKey: `gdn-${pad(n + 1, 4)}-f` },
      { studentKey: s.key, guardianKey: `gdn-${pad(n + 1, 4)}-m` },
    ]),
    attendanceRegisters,
    timetableSlots,
    subjectTeachers,
    ...(fees ? { fees } : {}),
  }

  const people: LoadPerson[] = [
    ...Array.from({ length: TEACHERS }, (_, i) => {
      const s = staff[i + 1]!
      return {
        staffKey: s.key,
        name: s.name,
        email: s.email,
        phone: s.phone,
        role: 'teacher' as const,
        ...(i < sections.length ? { sectionKey: sections[i]!.key } : {}),
      }
    }),
    ...(
      [
        ['stf-head', 'principal'],
        ['stf-admin', 'admin'],
        ['stf-accounts', 'accountant'],
      ] as const
    ).map(([staffKey, role]) => {
      const s = staff.find((x) => x.key === staffKey)!
      return { staffKey, name: s.name, email: s.email, phone: s.phone, role }
    }),
  ]
  return { data, people }
}

/**
 * `count` parents to sign in, spread evenly over the school's students (so every section has some): each is the
 * father of one student.
 */
export function loadParents(school: LoadSchool, count: number): LoadPerson[] {
  const { students, guardians } = school.data
  const step = Math.max(1, Math.floor(students.length / count))
  const parents: LoadPerson[] = []
  for (let n = 0; n < students.length && parents.length < count; n += step) {
    const student = students[n]!
    const father = guardians[n * 2]!
    parents.push({
      guardianKey: father.key,
      name: father.name,
      phone: father.phone,
      role: 'parent',
      sectionKey: student.sectionKey,
      studentKey: student.key,
    })
  }
  return parents
}
