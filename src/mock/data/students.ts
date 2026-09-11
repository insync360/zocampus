import type {
  AttendanceRecord,
  AttendanceStatus,
  FeeAccount,
  FeeInstalment,
  Gender,
  Guardian,
  Language,
  LineItem,
  Payment,
  PaymentMode,
  Student,
  StudentLeaveRequest,
} from '../types'
import { feeStructures, pastHolidays, routes, sections, TODAY_ISO } from './school'
import { addDays, createRng, round100, schoolDaysBack, sum } from './util'

// ── Names from across India ──────────────────────────────────────────────────
interface NameGroup {
  weight: number
  boys: string[]
  girls: string[]
  surnames: string[]
  fathers: string[]
  mothers: string[]
  lang: Language[]
  femaleSurname?: Record<string, string>
}

const GROUPS: NameGroup[] = [
  { weight: 22, lang: ['kn', 'kn', 'en'],
    boys: ['Karthik', 'Pranav', 'Varun', 'Omkar', 'Shreyas', 'Nikhil', 'Chirag', 'Tejas', 'Rakshit', 'Sumanth'],
    girls: ['Meghana', 'Sahana', 'Keerthi', 'Bhavya', 'Pallavi', 'Spoorthi', 'Chaitra', 'Deeksha', 'Namratha', 'Prarthana'],
    surnames: ['Gowda', 'Hegde', 'Shetty', 'Kamath', 'Bhat', 'Pai', 'Kulkarni', 'Rao', 'Acharya', 'Shenoy'],
    fathers: ['Manjunath', 'Prakash', 'Girish', 'Mahesh', 'Ravindra', 'Srinivas'], mothers: ['Shobha', 'Vidya', 'Rekha', 'Latha', 'Sunitha', 'Veena'] },
  { weight: 18, lang: ['hi', 'hi', 'en'],
    boys: ['Aarav', 'Vihaan', 'Aditya', 'Kabir', 'Rohan', 'Yash', 'Harsh', 'Aryan', 'Dhruv', 'Shaurya', 'Ishaan', 'Ayush'],
    girls: ['Saanvi', 'Aadhya', 'Riya', 'Aditi', 'Shreya', 'Anjali', 'Nandini', 'Myra', 'Kiara', 'Khushi', 'Prisha', 'Avni'],
    surnames: ['Verma', 'Gupta', 'Agarwal', 'Mishra', 'Tiwari', 'Pandey', 'Srivastava', 'Chauhan', 'Yadav', 'Kapoor', 'Malhotra', 'Saxena'],
    fathers: ['Rajesh', 'Sanjay', 'Amit', 'Vikas', 'Anil', 'Deepak'], mothers: ['Neha', 'Pooja', 'Ritu', 'Seema', 'Shalini', 'Monika'] },
  { weight: 10, lang: ['en'],
    boys: ['Surya', 'Arun', 'Vignesh', 'Hari', 'Karthikeyan', 'Pradeep', 'Ashwin'],
    girls: ['Harini', 'Keerthana', 'Nithya', 'Janani', 'Swetha', 'Aishwarya', 'Divya'],
    surnames: ['Iyer', 'Krishnan', 'Subramanian', 'Raman', 'Venkatesh', 'Srinivasan', 'Natarajan'],
    fathers: ['Senthil', 'Murali', 'Ganesh', 'Balaji', 'Ramesh'], mothers: ['Revathi', 'Uma', 'Gayathri', 'Meena', 'Kalpana'] },
  { weight: 8, lang: ['en'],
    boys: ['Adarsh', 'Abhinav', 'Alan', 'Gautham', 'Vishnu', 'Sreehari'],
    girls: ['Gauri', 'Nandana', 'Anagha', 'Devika', 'Aparna', 'Sreya'],
    surnames: ['Nair', 'Menon', 'Pillai', 'Kurup', 'Varghese', 'Panicker'],
    fathers: ['Anil', 'Rajeev', 'Biju', 'Sajan', 'Pradeep'], mothers: ['Sindhu', 'Deepa', 'Bindu', 'Asha', 'Resmi'] },
  { weight: 9, lang: ['en'],
    boys: ['Sai', 'Charan', 'Naveen', 'Teja', 'Rithvik', 'Harsha'],
    girls: ['Sravya', 'Harika', 'Sindhu', 'Lasya', 'Tejaswini', 'Hasini'],
    surnames: ['Reddy', 'Naidu', 'Chowdary', 'Varma', 'Rao'],
    fathers: ['Srinivas', 'Venkat', 'Ramana', 'Kishore'], mothers: ['Padma', 'Swathi', 'Radha', 'Sailaja'] },
  { weight: 6, lang: ['en'],
    boys: ['Arnav', 'Rishi', 'Sayan', 'Ayan', 'Aritra'],
    girls: ['Ishita', 'Trisha', 'Ankita', 'Debolina', 'Srija'],
    surnames: ['Banerjee', 'Chatterjee', 'Mukherjee', 'Das', 'Bose', 'Ghosh', 'Sen'],
    fathers: ['Subhash', 'Partha', 'Arijit', 'Soumen'], mothers: ['Moumita', 'Sharmila', 'Rupa', 'Tanushree'] },
  { weight: 8, lang: ['en', 'hi'],
    boys: ['Vivaan', 'Parth', 'Aniket', 'Tanmay', 'Neel', 'Siddharth'],
    girls: ['Tanvi', 'Vaishnavi', 'Isha', 'Mrunal', 'Dhruvi', 'Sakshi'],
    surnames: ['Patel', 'Shah', 'Desai', 'Mehta', 'Joshi', 'Patil', 'Deshpande', 'Jadhav'],
    fathers: ['Hitesh', 'Nilesh', 'Sachin', 'Ketan', 'Mahesh'], mothers: ['Hetal', 'Swati', 'Rupal', 'Madhuri'] },
  { weight: 9, lang: ['en', 'hi'],
    boys: ['Ayaan', 'Zaid', 'Farhan', 'Arham', 'Rehan', 'Aariz'],
    girls: ['Fatima', 'Ayesha', 'Zoya', 'Sara', 'Aliya', 'Inaaya'],
    surnames: ['Khan', 'Qureshi', 'Siddiqui', 'Shaikh', 'Ansari', 'Hussain', 'Pasha'],
    fathers: ['Imran', 'Salim', 'Javed', 'Nadeem', 'Irfan'], mothers: ['Shabana', 'Nazia', 'Farzana', 'Rukhsar'] },
  { weight: 5, lang: ['en'],
    boys: ['Joel', 'Aaron', 'Ryan', 'Ethan', 'Shawn'],
    girls: ['Maria', 'Sharon', 'Teresa', 'Angela', 'Joanna'],
    surnames: ["D'Souza", 'Fernandes', 'Pereira', 'Thomas', 'George', 'Mathew'],
    fathers: ['Anthony', 'Francis', 'Wilson', 'Clement'], mothers: ['Jessy', 'Sheela', 'Nancy', 'Flavia'] },
  { weight: 3, lang: ['hi', 'en'], femaleSurname: { Singh: 'Kaur' },
    boys: ['Jaskaran', 'Gurnoor', 'Harjot', 'Manveer'],
    girls: ['Simran', 'Jasleen', 'Harnoor', 'Navneet'],
    surnames: ['Singh', 'Gill', 'Sandhu', 'Sidhu'],
    fathers: ['Gurpreet', 'Harjinder', 'Kuldeep'], mothers: ['Harleen', 'Manpreet', 'Rajvinder'] },
  { weight: 2, lang: ['en'],
    boys: ['Subham', 'Soumya', 'Ashutosh'], girls: ['Sasmita', 'Lipsa', 'Swagatika'],
    surnames: ['Mohanty', 'Patnaik', 'Nayak'], fathers: ['Prasanta', 'Bijay'], mothers: ['Sarita', 'Mamata'] },
  { weight: 1, lang: ['en'],
    boys: ['Pranjal', 'Anurag', 'Dhritiman'], girls: ['Nilakshi', 'Bhaswati', 'Jahnavi'],
    surnames: ['Bora', 'Barua', 'Gogoi', 'Saikia'], fathers: ['Dilip', 'Hemanta'], mothers: ['Juri', 'Mitali'] },
]

const NORTH = GROUPS[1]
const HOUSES = ['Ganga', 'Yamuna', 'Kaveri', 'Godavari']
const SECTION_META: Record<string, { short: string; dobFrom: string; joinYear: number }> = {
  'sec-10a': { short: '10a', dobFrom: '2010-06-01', joinYear: 2017 },
  'sec-9b': { short: '9b', dobFrom: '2011-06-01', joinYear: 2018 },
  'sec-8a': { short: '8a', dobFrom: '2012-06-01', joinYear: 2019 },
  'sec-6b': { short: '6b', dobFrom: '2014-06-01', joinYear: 2021 },
}

const rng = createRng(1250)
const totalWeight = GROUPS.reduce((s, g) => s + g.weight, 0)
function pickGroup(): NameGroup {
  let r = rng.next() * totalWeight
  for (const g of GROUPS) if ((r -= g.weight) < 0) return g
  return GROUPS[0]
}

// ── Guardians and families ───────────────────────────────────────────────────
export const guardians: Guardian[] = [
  { id: 'gdn-suresh', name: 'Suresh Sharma', relation: 'father', phone: '+91 98450 22187', email: 'suresh.sharma@example.com', language: 'en', hasWhatsApp: true },
  { id: 'gdn-kavita', name: 'Kavita Sharma', relation: 'mother', phone: '+91 98450 22188', email: 'kavita.sharma@example.com', language: 'hi', hasWhatsApp: true },
]

function phone() {
  const digits = rng.pick(['98', '97', '99', '94', '90', '88', '80', '70']) + String(rng.int(10_000_000, 99_999_999))
  return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`
}

function addGuardian(first: string, surname: string, relation: Guardian['relation'], group: NameGroup): string {
  const id = `gdn-${guardians.length + 1}`
  const email = rng.chance(0.6) ? `${first}.${surname}`.toLowerCase().replace(/[^a-z.]/g, '') + '@example.com' : undefined
  guardians.push({ id, name: `${first} ${surname}`, relation, phone: phone(), email, language: rng.pick(group.lang), hasWhatsApp: rng.chance(0.92) })
  return id
}

interface Family {
  group: NameGroup
  surname: string
  guardianIds: string[]
  route?: { routeId: string; stopName: string }
  childIds: string[]
}

function newFamily(): Family {
  const group = pickGroup()
  const surname = rng.pick(group.surnames)
  const motherSurname = group.femaleSurname?.[surname] ?? surname
  const single = rng.chance(0.08)
  const guardianIds = single
    ? [rng.chance(0.6) ? addGuardian(rng.pick(group.mothers), motherSurname, 'mother', group) : addGuardian(rng.pick(group.fathers), surname, 'father', group)]
    : [addGuardian(rng.pick(group.fathers), surname, 'father', group), addGuardian(rng.pick(group.mothers), motherSurname, 'mother', group)]
  // Families ride Routes 1–4. Routes 5 and 6 started in September, so the picks (and every rider) stay as they were.
  const route = rng.chance(0.45) ? rng.pick(routes.slice(0, 4)) : undefined
  return { group, surname, guardianIds, childIds: [], route: route && { routeId: route.id, stopName: rng.pick(route.stops).name } }
}

const sharma: Family = { group: NORTH, surname: 'Sharma', guardianIds: ['gdn-suresh', 'gdn-kavita'], childIds: [], route: { routeId: 'rt-3', stopName: 'Jayanagar' } }

/** Fixed seats: the Sharma children, plus three more sibling pairs. Key = "sectionId:roll". */
const FIXED: Record<string, { family: Family; id?: string; firstName?: string; gender?: Gender; house?: string; admissionNo?: string }> = {
  'sec-10a:12': { family: sharma, id: 'stu-rahul', firstName: 'Rahul', gender: 'M', house: 'Kaveri', admissionNo: 'APS-2017-0412' },
  'sec-6b:7': { family: sharma, id: 'stu-ananya', firstName: 'Ananya', gender: 'F', house: 'Kaveri', admissionNo: 'APS-2021-0873' },
}
for (const [older, younger] of [['sec-9b:3', 'sec-6b:15'], ['sec-10a:25', 'sec-8a:9'], ['sec-8a:30', 'sec-6b:22']]) {
  const family = newFamily()
  FIXED[older] = { family }
  FIXED[younger] = { family }
}

/** Younger siblings get a ₹3,000 sibling discount; three students hold a merit scholarship. */
const MERIT = new Set(['stu-10a-07', 'stu-9b-10', 'stu-8a-21'])

// ── Attendance: 60 school days of history ending yesterday, plus today's morning register ──
export const HISTORY_DAYS = schoolDaysBack(addDays(TODAY_ISO, -1), 60, pastHolidays)
const STREAK_DAYS = new Set(HISTORY_DAYS.slice(-3))
/**
 * Absent the last 3 school days in a row (drives the principal's alert). They are also the sample sections' chronic
 * absentees: each misses every nth school day on top of their usual absences, so all three end up below 75% and the
 * whole-school "18 students below 75%" alert has real names behind it (3 of the 18 are in the sample sections).
 */
export const ABSENT_STREAK_IDS = ['stu-10a-05', 'stu-10a-18', 'stu-10a-33']
const CHRONIC_EVERY: Record<string, number> = { 'stu-10a-05': 4, 'stu-10a-18': 5, 'stu-10a-33': 5 }
const RAHUL_DAYS: Record<string, AttendanceStatus> = {
  '2026-07-14': 'absent', '2026-08-12': 'absent', '2026-08-27': 'absent', '2026-08-04': 'halfday', '2026-07-08': 'late', '2026-09-02': 'late',
}

function statusFor(studentId: string, date: string, rate: number): AttendanceStatus {
  if (studentId === 'stu-rahul') return RAHUL_DAYS[date] ?? 'present'
  if (ABSENT_STREAK_IDS.includes(studentId) && STREAK_DAYS.has(date)) return 'absent'
  // Draw first so the chronic days don't shift the random stream (every other student's history stays as it was).
  const r = rng.next()
  const every = CHRONIC_EVERY[studentId]
  if (every && HISTORY_DAYS.indexOf(date) % every === 1) return 'absent'
  if (r < rate) return 'absent'
  if (r < rate + 0.004) return 'leave'
  if (r < rate + 0.02) return 'late'
  if (r < rate + 0.025) return 'halfday'
  return 'present'
}

/** When each class teacher marked today's morning register. */
const MARKED_AT: Record<string, string> = { 'sec-10a': '08:55', 'sec-9b': '08:50', 'sec-8a': '09:02', 'sec-6b': '09:10' }
/** Rahul is present today; Ananya is absent (shows the parent's absent flow). */
const TODAY_FIXED: Record<string, AttendanceStatus> = { 'stu-rahul': 'present', 'stu-ananya': 'absent', 'stu-10a-22': 'leave' }
// Separate random stream so adding today's register doesn't reshuffle the rest of the roster.
const todayRng = createRng(910)

function todayStatusFor(studentId: string): AttendanceStatus {
  if (TODAY_FIXED[studentId]) return TODAY_FIXED[studentId]
  if (ABSENT_STREAK_IDS.includes(studentId)) return 'absent'
  const r = todayRng.next()
  return r < 0.045 ? 'absent' : r < 0.065 ? 'late' : 'present'
}

export function attendancePctOf(records: { status: AttendanceStatus }[]): number {
  const counted = records.filter((r) => r.status !== 'holiday')
  if (!counted.length) return 0
  const score = counted.reduce((s, r) => s + (r.status === 'present' || r.status === 'late' ? 1 : r.status === 'halfday' ? 0.5 : 0), 0)
  return Math.round((score / counted.length) * 100)
}

// ── Fees ──────────────────────────────────────────────────────────────────────
const MODES: PaymentMode[] = ['upi', 'upi', 'upi', 'upi', 'netbanking', 'netbanking', 'card', 'cash', 'cash', 'cheque']
const pendingPayments: { payment: Payment; instalment: FeeInstalment }[] = []

function feeAccountFor(student: Student, className: string, isYoungerSibling: boolean): FeeAccount {
  const structure = feeStructures.find((f) => f.className === className)!
  const heads = structure.heads.filter((h) => h.name !== 'Transport' || student.routeId)
  const concessions: LineItem[] = []
  if (isYoungerSibling) concessions.push({ name: 'Sibling discount', amount: 3_000 })
  if (MERIT.has(student.id)) concessions.push({ name: 'Merit scholarship', amount: 5_000 })
  const annualFee = sum(heads) - sum(concessions)
  const part = round100(annualFee / 3)

  const isSharma = student.id === 'stu-rahul' || student.id === 'stu-ananya'
  const r = rng.next()
  const behaviour = isSharma ? 'normal' : r < 0.25 ? 'full' : r < 0.33 ? 'overdue' : 'normal'

  const instalments: FeeInstalment[] = structure.instalments.map((inst, i) => {
    const amount = i < 2 ? part : annualFee - part * 2
    const paid = i === 0 || (i === 1 && behaviour !== 'overdue') || (i === 2 && behaviour === 'full')
    if (!paid) return { name: inst.name, dueDate: inst.dueDate, amount, status: inst.dueDate < TODAY_ISO ? 'overdue' : 'due' }

    let paidOn = i === 0 ? `2026-06-0${rng.int(1, 9)}` : i === 1 ? `2026-07-0${rng.int(1, 9)}` : rng.chance(0.15) ? TODAY_ISO : addDays('2026-08-20', rng.int(0, 20))
    let mode = rng.pick(MODES)
    if (student.id === 'stu-rahul') [paidOn, mode] = i === 0 ? ['2026-06-10', 'upi'] : ['2026-07-10', 'netbanking']

    const done: FeeInstalment = { name: inst.name, dueDate: inst.dueDate, amount, status: 'paid', paidOn }
    pendingPayments.push({
      instalment: done,
      payment: { id: '', studentId: student.id, date: paidOn, amount, mode, receiptNo: '', head: inst.name, status: 'success' },
    })
    return done
  })

  const paid = sum(instalments.filter((i) => i.status === 'paid'))
  return { studentId: student.id, heads, annualFee, paid, due: annualFee - paid, concessions, instalments }
}

// ── Build ────────────────────────────────────────────────────────────────────
export const students: Student[] = []
export const attendanceRecords: AttendanceRecord[] = []
export const feeAccounts: FeeAccount[] = []

let admissionSeq = 1000
for (const section of sections) {
  const meta = SECTION_META[section.id]
  const usedFirstNames = new Set<string>()
  for (let roll = 1; roll <= 40; roll++) {
    const fixed = FIXED[`${section.id}:${roll}`]
    const family = fixed?.family ?? newFamily()
    const gender: Gender = fixed?.gender ?? (rng.chance(0.5) ? 'M' : 'F')
    let firstName = fixed?.firstName ?? ''
    for (let tries = 0; !firstName || (usedFirstNames.has(firstName) && tries < 6); tries++) {
      firstName = rng.pick(gender === 'M' ? family.group.boys : family.group.girls)
    }
    usedFirstNames.add(firstName)
    const lastName = gender === 'F' ? (family.group.femaleSurname?.[family.surname] ?? family.surname) : family.surname
    const id = fixed?.id ?? `stu-${meta.short}-${String(roll).padStart(2, '0')}`
    const joinYear = meta.joinYear + (rng.chance(0.2) ? rng.int(1, 4) : 0)
    admissionSeq += rng.int(1, 9)

    const rate = Math.min(0.18, Math.max(0.005, 0.055 + rng.normal() * 0.03))
    const records: AttendanceRecord[] = HISTORY_DAYS.map((date) => ({ id: `att-${id}-${date}`, studentId: id, date, status: statusFor(id, date, rate) }))
    records.push({ id: `att-${id}-${TODAY_ISO}`, studentId: id, date: TODAY_ISO, status: todayStatusFor(id), markedAt: MARKED_AT[section.id] })
    attendanceRecords.push(...records)

    const student: Student = {
      id,
      admissionNo: fixed?.admissionNo ?? `APS-${joinYear}-${admissionSeq}`,
      firstName,
      lastName,
      sectionId: section.id,
      rollNo: roll,
      dob: addDays(meta.dobFrom, rng.int(0, 364)),
      gender,
      house: fixed?.house ?? rng.pick(HOUSES),
      guardianIds: family.guardianIds,
      siblingIds: [],
      routeId: family.route?.routeId,
      stopName: family.route?.stopName,
      apaarId: String(rng.int(100_000, 999_999)) + String(rng.int(100_000, 999_999)),
      attendancePct: attendancePctOf(records),
      feeStatus: 'due',
    }
    const isYoungerSibling = family.childIds.length > 0
    family.childIds.forEach((sibId) => {
      student.siblingIds.push(sibId)
      students.find((s) => s.id === sibId)!.siblingIds.push(id)
    })
    family.childIds.push(id)

    const account = feeAccountFor(student, section.className, isYoungerSibling)
    student.feeStatus = account.instalments.some((i) => i.status === 'overdue') ? 'overdue' : account.due === 0 ? 'paid' : 'due'
    feeAccounts.push(account)
    students.push(student)
  }
}

// 14 students are still waiting for an APAAR ID (UDISE+ and the CBSE registration list flag them). They're every 11th
// student from the 7th, which never lands on the Sharma children; set after generation so nothing else shifts.
students.forEach((s, i) => {
  if (i % 11 === 6) s.apaarId = ''
})

/** Period registers Priya already submitted today (P2 9-B, P3 8-A). Her later periods are still to mark. */
const PERIOD_REGISTERS = [
  { sectionId: 'sec-9b', period: 2, markedAt: '09:20' },
  { sectionId: 'sec-8a', period: 3, markedAt: '10:05' },
]
for (const reg of PERIOD_REGISTERS) {
  for (const s of students.filter((x) => x.sectionId === reg.sectionId)) {
    const morning = attendanceRecords.find((r) => r.studentId === s.id && r.date === TODAY_ISO && !r.period)
    const status: AttendanceStatus = morning?.status === 'absent' || morning?.status === 'leave' ? morning.status : 'present'
    attendanceRecords.push({ id: `att-${s.id}-${TODAY_ISO}-p${reg.period}`, studentId: s.id, date: TODAY_ISO, status, period: reg.period, markedAt: reg.markedAt })
  }
}

/** Parents' leave requests for their children. Rahul's 27 Aug absence was an approved family function. */
export const studentLeaveRequests: StudentLeaveRequest[] = [
  { id: 'slv-1', studentId: 'stu-rahul', from: '2026-08-27', to: '2026-08-27', reason: 'Family function', note: "Cousin's wedding in Mysuru", status: 'approved', appliedOn: '2026-08-24', appliedBy: 'gdn-kavita' },
  // 10-A roll 22 is on approved leave today and tomorrow (starts as "LV" when Priya marks attendance).
  {
    id: 'slv-2', studentId: 'stu-10a-22', from: TODAY_ISO, to: '2026-09-11', reason: 'Family function', note: 'Family wedding in Hubballi', status: 'approved', appliedOn: '2026-09-07',
    appliedBy: students.find((s) => s.id === 'stu-10a-22')?.guardianIds[0] ?? '',
  },
  // Kavita explained Rahul's 12 Aug absence late. It waits for Priya on Students → Requests; approving it turns the day blue on the parent's calendar.
  { id: 'slv-3', studentId: 'stu-rahul', from: '2026-08-12', to: '2026-08-12', reason: 'Sick', note: 'Fever; the doctor advised a day of rest', status: 'pending', appliedOn: '2026-09-09', appliedBy: 'gdn-kavita' },
]

/** Every successful payment, oldest first, with sequential receipt numbers. */
export const payments: Payment[] = pendingPayments
  .sort((a, b) => a.payment.date.localeCompare(b.payment.date) || a.payment.studentId.localeCompare(b.payment.studentId))
  .map(({ payment, instalment }, i) => {
    const receiptNo = `AY26-${String(i + 1).padStart(4, '0')}`
    instalment.receiptNo = receiptNo
    return { ...payment, id: `pay-${i + 1}`, receiptNo }
  })
