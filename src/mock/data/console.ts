// Whole-school fixtures for the admin console. Lists elsewhere show the four sample sections; the console's
// dashboards show every section in the school, and their totals agree with schoolStats (1,250 students, 94.5%).
import type { DailyCollection, FunnelStage, SchoolSection, SyllabusSnapshot } from '../types'
import { pastHolidays, schoolStats, sections, TODAY_ISO } from './school'
import { staff } from './staff'
import { attendanceRecords, students } from './students'
import { addDays, createRng, fromISO, weekdayOf } from './util'

// ── Sections: classes 1–10, three sections each, four in classes 8 and 9 ─────────
const LETTERS: Record<number, string[]> = { 8: ['A', 'B', 'C', 'D'], 9: ['A', 'B', 'C', 'D'] }

/** Class teachers of the non-sample secondary sections (all in the staff fixture). */
const CLASS_TEACHER_IDS: Record<string, string> = {
  '6-A': 'stf-shwetha', '6-C': 'stf-pooja',
  '7-A': 'stf-sunita', '7-B': 'stf-meenakshi', '7-C': 'stf-geetha',
  '8-B': 'stf-mohan', '8-C': 'stf-abdul', '8-D': 'stf-neha',
  '9-A': 'stf-deepa', '9-C': 'stf-sanjay', '9-D': 'stf-kavitha',
  '10-B': 'stf-anitha', '10-C': 'stf-joseph',
}

/** Primary class teachers (classes 1–5). The staff fixture only covers the teachers of the sample sections. */
const PRIMARY_TEACHERS: Record<string, string> = {
  '1-A': 'Sneha Pillai', '1-B': 'Rukmini Iyer', '1-C': 'Asha Hegde',
  '2-A': 'Latha Srinivas', '2-B': 'Bhavana Rao', '2-C': 'Kusuma Devi',
  '3-A': 'Shobha Naidu', '3-B': 'Radhika Menon', '3-C': 'Vidya Prasad',
  '4-A': 'Uma Shankar', '4-B': 'Jyothi Kamath', '4-C': 'Nirmala Joseph',
  '5-A': 'Padma Reddy', '5-B': 'Savitha Gowda', '5-C': 'Anjali Desai',
}

/** Sections whose morning register is still not submitted at 1:10 PM. 9-C's class teacher, Sanjay Gupta, is on leave today. */
export const UNMARKED_SECTION_IDS = ['sec-9c', 'sec-3b']
/** Joseph Mathew checked in late today, so 10-C's register went in late. */
const LATE_MARKED: Record<string, string> = { 'sec-10c': '09:48' }

const PRESENT = new Set(['present', 'late', 'halfday'])
const staffName = (id: string) => staff.find((s) => s.id === id)?.name ?? id
const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`

function buildSections(): SchoolSection[] {
  const rng = createRng(1717)
  const sampleIds = new Set(sections.map((s) => s.id))
  const layout = Array.from({ length: 10 }, (_, i) => i + 1).flatMap((cls) =>
    (LETTERS[cls] ?? ['A', 'B', 'C']).map((letter) => ({ id: `sec-${cls}${letter.toLowerCase()}`, className: String(cls), sectionName: letter })),
  )
  const others = layout.filter((s) => !sampleIds.has(s.id))

  // Strengths: 36–42, adjusted so the school totals 1,250 (the sample sections hold every fixture student).
  const strengths = others.map(() => rng.int(36, 42))
  let diff = schoolStats.students - students.length - strengths.reduce((a, b) => a + b, 0)
  for (let i = 0; diff !== 0; i = (i + 1) % strengths.length) {
    const step = Math.sign(diff)
    if (strengths[i] + step >= 34 && strengths[i] + step <= 44) {
      strengths[i] += step
      diff -= step
    }
  }

  // Absences: spread so the marked sections, sample ones included, come to schoolStats' 94.5%.
  const morning = attendanceRecords.filter((r) => r.date === TODAY_ISO && r.period === undefined)
  const samplePresent = morning.filter((r) => PRESENT.has(r.status)).length
  const marked = others.map((s, i) => ({ ...s, strength: strengths[i] })).filter((s) => !UNMARKED_SECTION_IDS.includes(s.id))
  const markedTotal = morning.length + marked.reduce((a, s) => a + s.strength, 0)
  const targetPresent = Math.round(schoolStats.studentAttendance * markedTotal)
  let absences = markedTotal - morning.length - (targetPresent - samplePresent)
  const absent = new Map(marked.map((s) => [s.id, 0]))
  while (absences > 0) {
    const s = rng.pick(marked)
    if (absent.get(s.id)! < Math.floor(s.strength * 0.15)) {
      absent.set(s.id, absent.get(s.id)! + 1)
      absences -= 1
    }
  }

  return layout.map((s) => {
    const label = `${s.className}-${s.sectionName}`
    const sample = sections.find((x) => x.id === s.id)
    if (sample) {
      return { ...s, classTeacher: staffName(sample.classTeacherId), classTeacherId: sample.classTeacherId, strength: students.filter((st) => st.sectionId === s.id).length, sample: true }
    }
    const strength = strengths[others.findIndex((o) => o.id === s.id)]
    const teacherId = CLASS_TEACHER_IDS[label]
    const markedAt = LATE_MARKED[s.id] ?? hhmm(8 * 60 + 40 + rng.int(0, 40))
    return {
      ...s,
      classTeacher: teacherId ? staffName(teacherId) : PRIMARY_TEACHERS[label],
      classTeacherId: teacherId,
      strength,
      sample: false,
      register: absent.has(s.id) ? { present: strength - absent.get(s.id)!, markedAt } : undefined,
    }
  })
}

export const schoolSections: SchoolSection[] = buildSections()

// ── Syllabus outside the sample plans ──────────────────────────────────────────
/**
 * Class-subject plans outside Priya's live Maths plans that are behind schedule or stale.
 * With 10-A Maths (61% vs 75%), three classes are more than 10% behind (10-A, 7-B, 9-A), and four teachers
 * haven't updated progress this week (Priya's 9-B on 4 Sep, Meenakshi, Sanjay, Joseph).
 */
export const syllabusSnapshots: SyllabusSnapshot[] = [
  { sectionId: 'sec-7b', subjectId: 'sub-sci', teacherId: 'stf-meenakshi', expectedPct: 70, actualPct: 57, lastUpdated: '2026-09-02' },
  { sectionId: 'sec-9a', subjectId: 'sub-eng', teacherId: 'stf-sanjay', expectedPct: 72, actualPct: 60, lastUpdated: '2026-09-03' },
  { sectionId: 'sec-8c', subjectId: 'sub-sst', teacherId: 'stf-abdul', expectedPct: 68, actualPct: 60, lastUpdated: '2026-09-08' },
  { sectionId: 'sec-6a', subjectId: 'sub-hin', teacherId: 'stf-pooja', expectedPct: 74, actualPct: 68, lastUpdated: '2026-09-09' },
  { sectionId: 'sec-10b', subjectId: 'sub-sci', teacherId: 'stf-joseph', expectedPct: 78, actualPct: 73, lastUpdated: '2026-08-31' },
  { sectionId: 'sec-10c', subjectId: 'sub-mat', teacherId: 'stf-deepa', expectedPct: 76, actualPct: 73, lastUpdated: '2026-09-07' },
]

/** Students below 75% attendance this term, across the whole school (none of them are in the sample sections). */
export const STUDENTS_BELOW_75 = 18

// ── Fee collection, whole school, last 60 days ─────────────────────────────────
/** 1–10 September: sums to ₹18,40,000 (schoolStats, this month); today is ₹2,45,000. Payments climb before Term 3 falls due on 15 Sep. */
const SEPTEMBER = [1_40_000, 1_48_500, 1_61_000, 1_86_500, 2_12_000, 42_000, 2_26_500, 2_38_000, 2_40_500, 2_45_000]
export const FEE_HISTORY_DAYS = 60

function buildCollections(): DailyCollection[] {
  const rng = createRng(2929)
  const start = addDays(TODAY_ISO, -(FEE_HISTORY_DAYS - 1))
  const daysSince = (from: string, to: string) => Math.round((fromISO(to).getTime() - fromISO(from).getTime()) / 86_400_000)
  return Array.from({ length: FEE_HISTORY_DAYS }, (_, i) => {
    const date = addDays(start, i)
    if (date >= '2026-09-01') return { date, amount: SEPTEMBER[Number(date.slice(8)) - 1] }
    // Late Term 2 payments after 10 Jul tail off; reminders lift collections from 24 Aug.
    let base = 42_000 + 85_000 * Math.exp(-daysSince('2026-07-10', date) / 6)
    if (date >= '2026-08-24') base += (daysSince('2026-08-24', date) + 1) * 9_000
    const closed = weekdayOf(date) === 0 || pastHolidays.has(date)
    const amount = closed ? rng.int(8, 30) * 1_000 : Math.round((base * (0.75 + rng.next() * 0.5)) / 500) * 500
    return { date, amount }
  })
}

/** Oldest first; the last entry is today. Sundays and holidays are online payments only. */
export const feeCollections: DailyCollection[] = buildCollections()

// ── Admissions and setup ───────────────────────────────────────────────────────
/** Enquiries that came in this week (from Mon 7 Sep) and how far they have got. */
export const admissionsThisWeek: FunnelStage[] = [
  { stage: 'new', label: 'New', count: 12 },
  { stage: 'contacted', label: 'Contacted', count: 9 },
  { stage: 'visit', label: 'Visit', count: 5 },
  { stage: 'applied', label: 'Applied', count: 3 },
  { stage: 'admitted', label: 'Admitted', count: 1 },
]

/** The setup wizard (Prompt 29): 5 of 7 steps done. Progress lives in the store (setupStepsDone). */
export const SETUP_STEPS = { total: 7, completed: 5 }
