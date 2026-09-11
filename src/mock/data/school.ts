import type { BellPeriod, BusRoute, CalendarEvent, FeeStructure, School, SchoolStats, Section, Subject } from '../types'

export const school: School = {
  name: 'Aarambh Public School',
  board: 'CBSE',
  academicYear: '2026-27',
  logoUrl: '/logo.svg',
  address: '14th Cross, Jayanagar 4th Block, Bengaluru 560011',
}

/** Offered in the top bar's year select. Demo data exists for the current year only. */
export const academicYears = ['2026-27', '2025-26', '2024-25']

/** The app's fixed "now": Thursday 10 September 2026. Never use new Date() for "today" in screens. */
export const TODAY = new Date(2026, 8, 10)
export const TODAY_ISO = '2026-09-10'
/** The app's fixed clock time: period 6 is in progress (Priya is teaching 10-A Maths). Use for "Now" markers. */
export const NOW_TIME = '13:10'

/**
 * School-wide dashboard constants.
 * NOTE: lists show sample sections (10-A, 9-B, 8-A, 6-B · 160 students); aggregates show the whole school (1,250 students).
 */
export const schoolStats: SchoolStats = {
  students: 1250,
  teachers: 75,
  studentAttendance: 0.945,
  staffAttendance: { present: 72, total: 75, rate: 0.96 },
  fees: {
    collectedToday: 2_45_000,
    collectedThisMonth: 18_40_000,
    outstanding: 6_20_000,
    outstandingStudents: 127,
    collectionRate: 0.89,
  },
  academicProgress: { actual: 0.72, expected: 0.76 },
}

export const sections: Section[] = [
  { id: 'sec-10a', className: '10', sectionName: 'A', classTeacherId: 'stf-priya', room: 'Room 204' },
  { id: 'sec-9b', className: '9', sectionName: 'B', classTeacherId: 'stf-rajesh', room: 'Room 112' },
  { id: 'sec-8a', className: '8', sectionName: 'A', classTeacherId: 'stf-rebecca', room: 'Room 108' },
  { id: 'sec-6b', className: '6', sectionName: 'B', classTeacherId: 'stf-farah', room: 'Room 015' },
]

export const subjects: Subject[] = [
  { id: 'sub-mat', name: 'Mathematics', code: 'MAT', shortName: 'Maths' },
  { id: 'sub-sci', name: 'Science', code: 'SCI' },
  { id: 'sub-eng', name: 'English', code: 'ENG' },
  { id: 'sub-sst', name: 'Social Science', code: 'SST' },
  { id: 'sub-hin', name: 'Hindi', code: 'HIN' },
  { id: 'sub-kan', name: 'Kannada', code: 'KAN' },
  { id: 'sub-cs', name: 'Computer Science', code: 'CS', shortName: 'Computers' },
  { id: 'sub-pe', name: 'Physical Education', code: 'PE', shortName: 'PE' },
  { id: 'sub-art', name: 'Art & Craft', code: 'ART' },
  { id: 'sub-lib', name: 'Library', code: 'LIB' },
]

/** Bell schedule: 8 periods, 8:30 AM to 3:30 PM, lunch after period 4. */
export const bellSchedule: BellPeriod[] = [
  { period: 1, startTime: '08:30', endTime: '09:15' },
  { period: 2, startTime: '09:15', endTime: '10:00' },
  { period: 3, startTime: '10:00', endTime: '10:45' },
  { period: 4, startTime: '10:45', endTime: '11:30' },
  { period: 5, startTime: '12:10', endTime: '13:00' },
  { period: 6, startTime: '13:00', endTime: '13:50' },
  { period: 7, startTime: '13:50', endTime: '14:40' },
  { period: 8, startTime: '14:40', endTime: '15:30' },
]
export const lunchBreak = { afterPeriod: 4, startTime: '11:30', endTime: '12:10' }

export const routes: BusRoute[] = [
  {
    id: 'rt-1', name: 'Route 1', area: 'Koramangala', vehicleNo: 'KA-01-AF-4412',
    stops: [{ name: 'Koramangala 5th Block', time: '07:35' }, { name: 'Forum Mall', time: '07:45' }, { name: 'Adugodi', time: '07:55' }],
  },
  {
    id: 'rt-2', name: 'Route 2', area: 'BTM Layout', vehicleNo: 'KA-01-AF-4418',
    stops: [{ name: 'BTM 2nd Stage', time: '07:38' }, { name: 'Silk Board', time: '07:48' }, { name: 'Madiwala', time: '07:58' }],
  },
  {
    id: 'rt-3', name: 'Route 3', area: 'Jayanagar', vehicleNo: 'KA-01-AF-4423', driverId: 'stf-nagaraj',
    stops: [{ name: 'Banashankari 2nd Stage', time: '07:30' }, { name: 'Jayanagar', time: '07:42' }, { name: 'JP Nagar 3rd Phase', time: '07:52' }],
  },
  {
    id: 'rt-4', name: 'Route 4', area: 'HSR Layout', vehicleNo: 'KA-01-AF-4431',
    stops: [{ name: 'HSR Sector 2', time: '07:32' }, { name: 'Agara', time: '07:44' }, { name: 'Ejipura', time: '07:54' }],
  },
  // Routes 5 and 6 started in September. No sample-section students ride them yet (families are on Routes 1–4).
  {
    id: 'rt-5', name: 'Route 5', area: 'Bannerghatta Road', vehicleNo: 'KA-01-AF-4437',
    stops: [{ name: 'Hulimavu', time: '07:20' }, { name: 'Arekere', time: '07:30' }, { name: 'Bilekahalli', time: '07:42' }],
  },
  {
    id: 'rt-6', name: 'Route 6', area: 'Whitefield', vehicleNo: 'KA-53-AB-2290',
    stops: [{ name: 'ITPL Main Road', time: '07:00' }, { name: 'Marathahalli Bridge', time: '07:18' }, { name: 'HAL Airport Road', time: '07:34' }],
  },
]

/** Holidays inside the attendance history window. */
export const pastHolidays = new Set(['2026-08-15'])
export const holidayNames: Record<string, string> = { '2026-08-15': 'Independence Day' }

export const calendarEvents: CalendarEvent[] = [
  { id: 'ev-ptm', title: 'Parent-teacher meeting', date: '2026-09-12', type: 'ptm' },
  { id: 'ev-ganesh', title: 'Ganesh Chaturthi', date: '2026-09-14', type: 'holiday' },
  { id: 'ev-ut2', title: 'Unit Test 2 begins', date: '2026-09-15', type: 'exam' },
  { id: 'ev-fee3', title: 'Term 3 fees due', date: '2026-09-15', type: 'fee_due' },
  { id: 'ev-sci', title: 'Science exhibition', date: '2026-09-25', type: 'event' },
  { id: 'ev-gandhi', title: 'Gandhi Jayanti', date: '2026-10-02', type: 'holiday' },
  { id: 'ev-midres', title: 'Mid-term results to parents', date: '2026-10-05', type: 'event' },
  { id: 'ev-sports', title: 'Annual sports day', date: '2026-10-10', type: 'event' },
  { id: 'ev-dussehra', title: 'Dussehra holidays', date: '2026-10-19', endDate: '2026-10-24', type: 'holiday' },
  { id: 'ev-board', title: 'Class 10 board exam orientation', date: '2026-10-31', type: 'event' },
]

const INSTALMENT_DATES = ['2026-06-10', '2026-07-10', '2026-09-15']

function structure(className: string, tuition: number, activities: number, exam: number): FeeStructure {
  const heads = [
    { name: 'Tuition', amount: tuition },
    { name: 'Transport', amount: 10_000 },
    { name: 'Activities', amount: activities },
    { name: 'Exam', amount: exam },
  ]
  const total = heads.reduce((s, h) => s + h.amount, 0)
  const part = Math.round(total / 3 / 100) * 100
  return {
    className,
    heads,
    instalments: INSTALMENT_DATES.map((dueDate, i) => ({
      name: `Term ${i + 1}`,
      dueDate,
      amount: i < 2 ? part : total - part * 2,
    })),
  }
}

/** Transport applies only to bus users. Class 10 matches Rahul's ₹60,000. */
export const feeStructures: FeeStructure[] = [
  structure('10', 40_000, 5_000, 5_000),
  structure('9', 38_000, 5_000, 4_500),
  structure('8', 34_000, 4_500, 3_500),
  structure('6', 30_000, 4_500, 3_500),
]
