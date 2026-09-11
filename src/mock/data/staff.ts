import type { LeaveRequest, LineItem, Payslip, Staff, StaffAttendance } from '../types'
import { pastHolidays, TODAY_ISO } from './school'
import { addDays, createRng, schoolDaysBack, sum } from './util'

/** Who teaches which subject in each sample section. Timetable and staff.sectionIds derive from this. */
export const TEACHING: Record<string, Record<string, string>> = {
  'sec-10a': {
    'sub-mat': 'stf-priya', 'sub-sci': 'stf-ravi', 'sub-eng': 'stf-anitha', 'sub-sst': 'stf-rajesh', 'sub-hin': 'stf-sunita',
    'sub-kan': 'stf-manjunath', 'sub-cs': 'stf-arjun', 'sub-pe': 'stf-harpreet', 'sub-lib': 'stf-lakshmi',
  },
  'sec-9b': {
    'sub-mat': 'stf-priya', 'sub-sci': 'stf-farah', 'sub-eng': 'stf-anitha', 'sub-sst': 'stf-rajesh', 'sub-hin': 'stf-sunita',
    'sub-kan': 'stf-manjunath', 'sub-cs': 'stf-arjun', 'sub-pe': 'stf-harpreet', 'sub-lib': 'stf-lakshmi',
  },
  'sec-8a': {
    'sub-mat': 'stf-priya', 'sub-sci': 'stf-ravi', 'sub-eng': 'stf-rebecca', 'sub-sst': 'stf-kavitha', 'sub-hin': 'stf-sunita',
    'sub-kan': 'stf-shwetha', 'sub-cs': 'stf-arjun', 'sub-pe': 'stf-harpreet', 'sub-art': 'stf-nandini', 'sub-lib': 'stf-lakshmi',
  },
  'sec-6b': {
    'sub-mat': 'stf-venkatesh', 'sub-sci': 'stf-farah', 'sub-eng': 'stf-rebecca', 'sub-sst': 'stf-kavitha', 'sub-hin': 'stf-pooja',
    'sub-kan': 'stf-shwetha', 'sub-cs': 'stf-arjun', 'sub-pe': 'stf-harpreet', 'sub-art': 'stf-nandini', 'sub-lib': 'stf-lakshmi',
  },
}

type Seed = [id: string, name: string, department: string, designation: string, basic: number, joiningDate: string, subjectIds?: string[]]

const PRINCIPAL: Seed = ['stf-meera', 'Meera Nair', 'Leadership', 'Principal', 95_000, '2010-06-01']

const TEACHERS: Seed[] = [
  ['stf-priya', 'Priya Sharma', 'Mathematics', 'Mathematics teacher', 52_000, '2014-06-02', ['sub-mat']],
  ['stf-venkatesh', 'Venkatesh Iyer', 'Mathematics', 'Mathematics teacher', 46_000, '2016-06-01', ['sub-mat']],
  ['stf-deepa', 'Deepa Kulkarni', 'Mathematics', 'Mathematics teacher', 44_000, '2018-06-04', ['sub-mat']],
  ['stf-mohan', 'Mohan Das', 'Mathematics', 'Mathematics teacher', 41_000, '2020-06-01', ['sub-mat']],
  ['stf-ravi', 'Ravi Kumar', 'Science', 'Science teacher', 50_000, '2013-06-03', ['sub-sci']],
  ['stf-farah', 'Farah Siddiqui', 'Science', 'Science teacher', 45_000, '2017-06-05', ['sub-sci']],
  ['stf-joseph', 'Joseph Mathew', 'Science', 'Physics teacher', 47_000, '2015-06-01', ['sub-sci']],
  ['stf-meenakshi', 'Meenakshi Sundaram', 'Science', 'Biology teacher', 43_000, '2019-06-03', ['sub-sci']],
  ['stf-anitha', 'Anitha Rao', 'English', 'English teacher', 49_000, '2012-06-04', ['sub-eng']],
  ['stf-rebecca', "Rebecca D'Souza", 'English', 'English teacher', 44_000, '2018-06-04', ['sub-eng']],
  ['stf-sanjay', 'Sanjay Gupta', 'English', 'English teacher', 42_000, '2019-06-03', ['sub-eng']],
  ['stf-neha', 'Neha Joshi', 'English', 'English teacher', 38_000, '2022-06-01', ['sub-eng']],
  ['stf-rajesh', 'Rajesh Hegde', 'Social Science', 'Social Science teacher', 48_000, '2014-06-02', ['sub-sst']],
  ['stf-kavitha', 'Kavitha Menon', 'Social Science', 'Social Science teacher', 43_000, '2018-06-04', ['sub-sst']],
  ['stf-abdul', 'Abdul Rahman', 'Social Science', 'Social Science teacher', 40_000, '2021-06-01', ['sub-sst']],
  ['stf-sunita', 'Sunita Verma', 'Languages', 'Hindi teacher', 45_000, '2015-06-01', ['sub-hin']],
  ['stf-pooja', 'Pooja Tiwari', 'Languages', 'Hindi teacher', 37_000, '2022-06-01', ['sub-hin']],
  ['stf-manjunath', 'Manjunath Gowda', 'Languages', 'Kannada teacher', 46_000, '2014-06-02', ['sub-kan']],
  ['stf-shwetha', 'Shwetha Bhat', 'Languages', 'Kannada teacher', 39_000, '2020-06-01', ['sub-kan']],
  ['stf-geetha', 'Geetha Krishnan', 'Languages', 'Kannada teacher', 41_000, '2017-06-05', ['sub-kan']],
  ['stf-arjun', 'Arjun Reddy', 'Computer Science', 'Computer Science teacher', 47_000, '2016-06-01', ['sub-cs']],
  ['stf-harpreet', 'Harpreet Singh', 'Physical Education', 'PE teacher', 40_000, '2016-06-01', ['sub-pe']],
  ['stf-nandini', 'Nandini Ghosh', 'Arts', 'Art teacher', 36_000, '2021-06-01', ['sub-art']],
  ['stf-prakash', 'Prakash Naik', 'Arts', 'Music teacher', 35_000, '2023-06-01', ['sub-art']],
  ['stf-lakshmi', 'Lakshmi Narayan', 'Library', 'Librarian', 34_000, '2019-06-03', ['sub-lib']],
]

const NON_TEACHING: Seed[] = [
  ['stf-ramesh', 'Ramesh Pai', 'Administration', 'Office administrator', 38_000, '2011-04-01'],
  ['stf-shalini', 'Shalini Kamath', 'Accounts', 'Accountant', 36_000, '2015-04-01'],
  ['stf-kiran', 'Kiran Kumar', 'Accounts', 'Accounts assistant', 24_000, '2021-04-01'],
  ['stf-divya', 'Divya Shetty', 'Front office', 'Admissions counsellor', 28_000, '2019-04-01'],
  ['stf-mahesh', 'Mahesh Patil', 'Science', 'Lab assistant', 22_000, '2018-06-01'],
  ['stf-imran', 'Syed Imran', 'Transport', 'Transport coordinator', 26_000, '2017-04-01'],
  ['stf-mary', 'Mary Thomas', 'Health', 'School nurse', 27_000, '2016-06-01'],
  ['stf-rohit', 'Rohit Jain', 'IT', 'IT support', 30_000, '2022-04-01'],
  ['stf-nagaraj', 'Nagaraj K', 'Transport', 'Driver', 19_000, '2014-04-01'],
  ['stf-basavaraj', 'Basavaraj M', 'Facilities', 'Security supervisor', 18_000, '2013-04-01'],
]

function salaryFor(basic: number) {
  const allowances: LineItem[] = [
    { name: 'HRA', amount: Math.round(basic * 0.4) },
    { name: 'DA', amount: Math.round(basic * 0.1) },
    { name: 'Transport allowance', amount: 1_600 },
  ]
  const gross = basic + sum(allowances)
  const deductions: LineItem[] = [
    { name: 'Provident fund', amount: Math.min(Math.round(basic * 0.12), 1_800) },
    { name: 'Professional tax', amount: gross >= 25_000 ? 200 : 0 },
  ]
  if (gross > 60_000) deductions.push({ name: 'TDS', amount: Math.round(((gross - 60_000) * 0.1) / 100) * 100 })
  return { basic, allowances, deductions: deductions.filter((d) => d.amount > 0) }
}

// ── Attendance (60 school days ending yesterday, plus today) ──
const HISTORY_DAYS = schoolDaysBack(addDays(TODAY_ISO, -1), 60, pastHolidays)
const LEAVE_DAYS: Record<string, string[]> = {
  'stf-priya': ['2026-08-21'],
  'stf-rebecca': ['2026-08-03', '2026-08-04'],
}
const TODAY_STATUS: Record<string, StaffAttendance['status']> = { 'stf-sanjay': 'leave', 'stf-mary': 'absent', 'stf-joseph': 'late' }

const rng = createRng(3131)
const hhmm = (h: number, m: number) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`

function dayRecord(staffId: string, date: string, forcedLeave: boolean, isToday: boolean): StaffAttendance {
  let status: StaffAttendance['status'] = 'present'
  if (forcedLeave) status = 'leave'
  else if (isToday) status = TODAY_STATUS[staffId] ?? 'present'
  else {
    const r = rng.next()
    status = r < 0.01 ? 'absent' : r < 0.03 ? 'leave' : r < 0.05 ? 'late' : 'present'
  }
  if (status === 'present') return { staffId, date, status, checkIn: hhmm(7, rng.int(45, 59)), checkOut: isToday ? undefined : hhmm(15, rng.int(45, 59)) }
  if (status === 'late') return { staffId, date, status, checkIn: hhmm(8, rng.int(35, 55)), checkOut: isToday ? undefined : hhmm(16, rng.int(0, 20)) }
  return { staffId, date, status }
}

function build() {
  const all: [Seed, Staff['type']][] = [[PRINCIPAL, 'teaching'], ...TEACHERS.map((s) => [s, 'teaching'] as [Seed, Staff['type']]), ...NON_TEACHING.map((s) => [s, 'non-teaching'] as [Seed, Staff['type']])]
  const attendance: StaffAttendance[] = []
  let t = 0
  let n = 0
  const staff = all.map(([[id, name, department, designation, basic, joiningDate, subjectIds = []], type]) => {
    const records = HISTORY_DAYS.map((d) => dayRecord(id, d, LEAVE_DAYS[id]?.includes(d) ?? false, false))
    const today = dayRecord(id, TODAY_ISO, false, true)
    // Priya checked in at 8:21 AM (shown on her Today page).
    attendance.push(...records, id === 'stf-priya' ? { ...today, status: 'present', checkIn: '08:21' } : today)
    const present = records.filter((r) => r.status === 'present' || r.status === 'late').length
    const employeeId = id === PRINCIPAL[0] ? 'APS-P-001' : type === 'teaching' ? `APS-T-${String(++t).padStart(3, '0')}` : `APS-N-${String(++n).padStart(3, '0')}`
    const sectionIds = Object.keys(TEACHING).filter((sec) => Object.values(TEACHING[sec]).includes(id))
    const member: Staff = {
      id,
      employeeId,
      name,
      type,
      department,
      designation,
      subjectIds,
      sectionIds,
      joiningDate,
      attendancePct: Math.round((present / records.length) * 100),
      leaveBalance: { CL: 12 - rng.int(1, 4), SL: 10 - rng.int(0, 3), EL: 15 - rng.int(0, 5) },
      salary: salaryFor(basic),
    }
    return member
  })
  return { staff, attendance }
}

const built = build()

/** Principal + 25 teachers + 10 non-teaching staff. */
export const staff: Staff[] = built.staff
export const staffAttendance: StaffAttendance[] = built.attendance

export const leaveRequests: LeaveRequest[] = [
  { id: 'lv-1', staffId: 'stf-ravi', type: 'SL', from: '2026-09-11', to: '2026-09-11', reason: 'Medical appointment', status: 'pending', appliedOn: '2026-09-09' },
  { id: 'lv-2', staffId: 'stf-anitha', type: 'CL', from: '2026-09-16', to: '2026-09-17', reason: 'Family function in Mysuru', status: 'pending', appliedOn: '2026-09-10' },
  { id: 'lv-3', staffId: 'stf-sanjay', type: 'CL', from: '2026-09-10', to: '2026-09-10', reason: 'Personal work', status: 'approved', appliedOn: '2026-09-07' },
  { id: 'lv-4', staffId: 'stf-priya', type: 'CL', from: '2026-08-21', to: '2026-08-21', reason: 'Family function', status: 'approved', appliedOn: '2026-08-17' },
  { id: 'lv-5', staffId: 'stf-rebecca', type: 'SL', from: '2026-08-03', to: '2026-08-04', reason: 'Fever', status: 'approved', appliedOn: '2026-08-03' },
  { id: 'lv-6', staffId: 'stf-deepa', type: 'CL', from: '2026-09-15', to: '2026-09-15', reason: 'Personal work', status: 'rejected', appliedOn: '2026-09-05' },
  { id: 'lv-7', staffId: 'stf-priya', type: 'CL', from: '2026-09-18', to: '2026-09-18', reason: "Sister's engagement", status: 'approved', appliedOn: '2026-09-07' },
]

/** Months with processed payroll: their payslips are below (Me → Payslips, and HR's processed payroll months). */
export const PAYSLIP_MONTHS = ['2026-07', '2026-08']

/** July and August 2026 payslips for every staff member, from each staff record's salary. Priya's net is ₹75,600. */
export const payslips: Payslip[] = PAYSLIP_MONTHS.flatMap((month) =>
  staff.map((s) => {
    const earnings = [{ name: 'Basic', amount: s.salary.basic }, ...s.salary.allowances]
    const deductions = s.salary.deductions
    return { staffId: s.id, month, earnings, deductions, net: sum(earnings) - sum(deductions) }
  }),
)
