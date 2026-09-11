// The mocked School Copilot behind /staff/ask: a keyword matcher that answers only from School OS records.
// Every figure comes from the same selectors the other screens use, so an answer always agrees with them.
// No network calls, no real clock (answers are "as of" NOW_TIME).
import { formatDate, formatINR, formatINRShort, formatTime, parseISODate, pct } from '@/lib/format'
import { useDataStore } from '@/store/data'
import {
  fullName,
  getAllExams,
  getFeeDefaulters,
  getOutstandingByClass,
  getSchoolFeeStats,
  getSchoolSyllabus,
  getStaff,
  getStaffToday,
  getStudentRemarks,
  getStudentsBelow75,
  getStudentsBySection,
  HISTORY_DAYS,
  NOW_TIME,
  schoolStats,
  sectionLabel,
  sections,
  staff,
  staffAttendance,
  STUDENTS_BELOW_75,
  subjectShort,
  TODAY_ISO,
  WEEK_START_ISO,
  type Exam,
  type RemarkCategory,
  type StaffAttendance,
  type SyllabusGapRow,
} from './index'

export interface CopilotTable {
  columns: { id: string; header: string; align?: 'left' | 'right' }[]
  /** Cells are display text; `sort` holds the raw values for sorting. */
  rows: { id: string; cells: Record<string, string>; sort?: Record<string, string | number> }[]
}

export interface CopilotAnswer {
  kind: 'syllabus' | 'fees' | 'staff' | 'attendance' | 'improved' | 'fallback'
  text: string
  /** A paragraph after the table (e.g. teachers' remarks). */
  details?: string[]
  table?: CopilotTable
  /** A bar list (label, value, formatted value). */
  bars?: { label: string; value: number; display: string }[]
  /** A principal route with the right filter. */
  link?: { label: string; to: string }
  /** Question chips (the fallback). */
  suggestions?: string[]
  /** Small grey line under every answer: what it is based on, and when. */
  sourcesLine: string
}

/** The chips on an empty chat and in the right rail. */
export const COPILOT_SUGGESTIONS = [
  'How much has Grade 10 completed?',
  'Which class has the highest pending fees?',
  'Which teachers were absent more than three times this month?',
  'Show me students below 75% attendance',
  'Which students improved in the last three months?',
]

const asOf = () => `as of ${formatTime(NOW_TIME)} today`
const lakh = (n: number) => formatINRShort(n).replace(/L$/, ' lakh').replace(/Cr$/, ' crore')
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)
const round1 = (n: number) => Math.round(n * 10) / 10
const WORD_NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }
const REMARK_LABEL: Record<RemarkCategory, string> = { positive: 'Positive', attention: 'Needs attention', academic: 'Academic', behaviour: 'Behaviour' }
const onSchoolOS = () => sections.flatMap((s) => getStudentsBySection(s.id))

/** Match a question to an answer. Order matters: the more specific topics are checked first. */
export function askCopilot(question: string): CopilotAnswer {
  const q = question.toLowerCase()
  const has = (...words: string[]) => words.some((w) => q.includes(w))
  const aboutStaff = has('teacher', 'staff')

  if (has('improv', 'better', 'most progress')) return improvedAnswer()
  if (!aboutStaff && has('attendance', 'absent', '75') && has('student', 'below', '75', 'pupil', 'children')) return belowAnswer()
  if (aboutStaff && has('absent', 'absence', 'away', 'leave', 'attendance', 'present')) return staffAnswer(q)
  if (has('fee', 'pending', 'outstanding', 'dues', 'defaulter', 'unpaid')) return feesAnswer(q)
  if (has('syllabus', 'complete', 'progress', 'behind', 'portion', 'chapter')) return syllabusAnswer(q)
  return fallback()
}

// ── Syllabus ──────────────────────────────────────────────────────────────────
function syllabusTable(list: SyllabusGapRow[]): CopilotTable {
  return {
    columns: [
      { id: 'class', header: 'Class · subject' },
      { id: 'teacher', header: 'Teacher' },
      { id: 'expected', header: 'Expected', align: 'right' },
      { id: 'actual', header: 'Actual', align: 'right' },
      { id: 'gap', header: 'Gap', align: 'right' },
    ],
    rows: list.map((r) => ({
      id: r.id,
      cells: {
        class: `${sectionLabel(r.sectionId)} ${subjectShort(r.subjectId)}`,
        teacher: getStaff(r.teacherId)?.name ?? r.teacherId,
        expected: `${r.expectedPct}%`,
        actual: `${r.actualPct}%`,
        gap: r.gap > 0 ? `${r.gap}% behind` : r.gap < 0 ? `${-r.gap}% ahead` : 'On track',
      },
      sort: { class: `${sectionLabel(r.sectionId)} ${subjectShort(r.subjectId)}`, expected: r.expectedPct, actual: r.actualPct, gap: r.gap },
    })),
  }
}

function syllabusAnswer(q: string): CopilotAnswer {
  const rows = getSchoolSyllabus()
  const classSubject = (r: SyllabusGapRow) => `${sectionLabel(r.sectionId)} ${subjectShort(r.subjectId)}`
  const grade = q.match(/\b(?:grade|class|std|standard)\s*(\d{1,2})\b/)?.[1]

  if (grade) {
    const mine = rows.filter((r) => sectionLabel(r.sectionId).split('-')[0] === grade)
    if (!mine.length) {
      return {
        kind: 'syllabus',
        text: `I don't have any syllabus plans for Grade ${grade} yet. Teachers add them from their Class screen.`,
        link: { label: 'Open Academics', to: '/staff/academics' },
        sourcesLine: `Based on ${rows.length} tracked syllabus plans, ${asOf()}`,
      }
    }
    const actual = Math.round(mean(mine.map((r) => r.actualPct)))
    const expected = Math.round(mean(mine.map((r) => r.expectedPct)))
    const gap = expected - actual
    const worst = mine[0] // getSchoolSyllabus is sorted by gap, largest first
    return {
      kind: 'syllabus',
      text:
        `Grade ${grade} is ${actual}% complete. Expected progress is ${expected}%, so the grade is ${gap > 0 ? `${gap}% behind` : gap < 0 ? `${-gap}% ahead` : 'on track'}.` +
        (worst.gap > 0 ? ` ${classSubject(worst)} has the largest gap at ${worst.gap}%.` : ''),
      table: syllabusTable(mine),
      link: { label: 'Open Academics', to: '/staff/academics' },
      sourcesLine: `Based on ${plural(mine.length, 'tracked syllabus plan', 'tracked syllabus plans')} for Grade ${grade}, ${asOf()}`,
    }
  }

  const behind = rows.filter((r) => r.gap > 10)
  const actual = Math.round(schoolStats.academicProgress.actual * 100)
  const expected = Math.round(schoolStats.academicProgress.expected * 100)
  return {
    kind: 'syllabus',
    text: behind.length
      ? `${plural(behind.length, 'class is', 'classes are')} more than 10% behind syllabus: ${behind.map((r) => `${classSubject(r)} (${r.gap}% behind)`).join(', ')}. Across the school, progress is ${actual}% against ${expected}% expected.`
      : `No class is more than 10% behind syllabus. Across the school, progress is ${actual}% against ${expected}% expected.`,
    table: syllabusTable(behind.length ? behind : rows.slice(0, 5)),
    link: { label: 'Open list', to: '/staff/academics?filter=behind' },
    sourcesLine: `Based on ${rows.length} tracked syllabus plans, ${asOf()}`,
  }
}

// ── Fees ──────────────────────────────────────────────────────────────────────
function feesAnswer(q: string): CopilotAnswer {
  const { outstanding, outstandingStudents } = getSchoolFeeStats()
  const accounts = onSchoolOS().length
  const amount = q.replace(/,/g, '').match(/(\d{4,})/)?.[1]

  if (amount) {
    const min = Number(amount)
    const list = getFeeDefaulters()
      .filter((d) => d.overdue >= min)
      .sort((a, b) => b.overdue - a.overdue)
    const top = list[0]
    return {
      kind: 'fees',
      text:
        (list.length
          ? `${plural(list.length, 'student has', 'students have')} ${formatINR(min)} or more overdue in the classes on School OS. ${fullName(top.student)} (${sectionLabel(top.student.sectionId)}) has the most overdue at ${formatINR(top.overdue)}.`
          : `No student in the classes on School OS has ${formatINR(min)} or more overdue.`) +
        ` Across the school, ${lakh(outstanding)} is outstanding from ${outstandingStudents} students.`,
      table: list.length
        ? {
            columns: [
              { id: 'student', header: 'Student' },
              { id: 'class', header: 'Class' },
              { id: 'overdue', header: 'Overdue', align: 'right' },
              { id: 'days', header: 'Days overdue', align: 'right' },
            ],
            rows: list.map((d) => ({
              id: d.student.id,
              cells: { student: fullName(d.student), class: sectionLabel(d.student.sectionId), overdue: formatINR(d.overdue), days: `${d.daysOverdue} days` },
              sort: { student: fullName(d.student), class: sectionLabel(d.student.sectionId), overdue: d.overdue, days: d.daysOverdue },
            })),
          }
        : undefined,
      link: { label: 'Open Money', to: '/staff/money' },
      sourcesLine: `Based on ${accounts} fee accounts on School OS and the school's fee totals, ${asOf()}`,
    }
  }

  const byClass = getOutstandingByClass()
    .map((r) => ({ label: sectionLabel(r.sectionId), value: r.overdue }))
    .sort((a, b) => b.value - a.value)
  const top = byClass[0]
  return {
    kind: 'fees',
    text:
      `Total outstanding is ${lakh(outstanding)} across ${outstandingStudents} students.` +
      (top && top.value > 0 ? ` Of the classes on School OS, ${top.label} has the highest amount overdue at ${formatINR(top.value)}.` : ''),
    bars: byClass.map((b) => ({ label: b.label, value: b.value, display: formatINR(b.value) })),
    link: { label: 'Open Money', to: '/staff/money' },
    sourcesLine: `Based on ${accounts} fee accounts on School OS and the school's fee totals, ${asOf()}`,
  }
}

// ── Staff attendance ──────────────────────────────────────────────────────────
function staffAnswer(q: string): CopilotAnswer {
  const week = q.includes('week')
  const from = week ? WEEK_START_ISO : `${TODAY_ISO.slice(0, 7)}-01`
  const periodWord = week ? 'this week' : 'this month'
  const period = `${formatDate(parseISODate(from))} – ${formatDate(parseISODate(TODAY_ISO))}`
  const teachersOnly = q.includes('teacher')
  const people = staff.filter((s) => !teachersOnly || s.type === 'teaching')
  const noun = (n: number) => (teachersOnly ? plural(n, 'teacher', 'teachers') : plural(n, 'staff member', 'staff members'))

  const recordsOf = (id: string): StaffAttendance[] => {
    const today = getStaffToday(id)
    return [...staffAttendance.filter((r) => r.staffId === id && r.date >= from && r.date < TODAY_ISO), ...(today ? [today] : [])]
  }
  const rows = people.map((s) => {
    const records = recordsOf(s.id)
    const absent = records.filter((r) => r.status === 'absent').length
    const leave = records.filter((r) => r.status === 'leave').length
    return { s, absent, leave, away: absent + leave, days: records.length }
  })
  const withAway = rows.filter((r) => r.away > 0).sort((a, b) => b.away - a.away || a.s.name.localeCompare(b.s.name))
  const recordCount = rows.reduce((n, r) => n + r.days, 0)

  const thresholdText = q.match(/more than (\d+|one|two|three|four|five|six|seven|eight|nine|ten)/)?.[1]
  const threshold = thresholdText ? (WORD_NUMBERS[thresholdText] ?? Number(thresholdText)) : undefined
  const tableOf = (list: typeof rows): CopilotTable => ({
    columns: [
      { id: 'name', header: teachersOnly ? 'Teacher' : 'Staff member' },
      { id: 'role', header: 'Role' },
      { id: 'absent', header: 'Absent', align: 'right' },
      { id: 'leave', header: 'On leave', align: 'right' },
      { id: 'away', header: 'Days away', align: 'right' },
    ],
    rows: list.map((r) => ({
      id: r.s.id,
      cells: { name: r.s.name, role: r.s.designation, absent: String(r.absent), leave: String(r.leave), away: String(r.away) },
      sort: { name: r.s.name, role: r.s.designation, absent: r.absent, leave: r.leave, away: r.away },
    })),
  })

  let text: string
  let list = withAway
  if (threshold != null) {
    const over = withAway.filter((r) => r.away > threshold)
    if (over.length) {
      text = `${noun(over.length)} had more than ${threshold} days away ${periodWord} (${period}).`
      list = over
    } else {
      const most = withAway[0]?.away ?? 0
      const leaders = withAway.filter((r) => r.away === most).map((r) => r.s.name)
      text =
        `No ${teachersOnly ? 'teacher' : 'staff member'} was away more than ${threshold} days ${periodWord} (${period}).` +
        (most ? ` The most was ${plural(most, 'day', 'days')}: ${leaders.join(', ')}.` : ' Everyone was in every day.')
    }
  } else {
    const { present, total, rate } = schoolStats.staffAttendance
    const absentTotal = rows.reduce((n, r) => n + r.absent, 0)
    const leaveTotal = rows.reduce((n, r) => n + r.leave, 0)
    text =
      `Staff attendance today is ${pct(rate)} (${present} of ${total} present). ${week ? 'This week' : 'This month'} (${period}), the ${noun(people.length)} on School OS ` +
      `missed ${plural(absentTotal + leaveTotal, 'day', 'days')} in all: ${absentTotal} absent and ${leaveTotal} on leave.`
  }

  return {
    kind: 'staff',
    text,
    table: list.length ? tableOf(list) : undefined,
    link: { label: 'Open staff', to: '/staff/people?tab=staff' },
    sourcesLine: `Based on ${recordCount} staff attendance records for ${period}, ${asOf()}`,
  }
}

// ── Students below 75% ────────────────────────────────────────────────────────
function belowAnswer(): CopilotAnswer {
  // The same list as the dashboard alert, the principal's People → Below 75% and the students console.
  const list = getStudentsBelow75()
  const classes = sections.map((s) => sectionLabel(s.id)).join(', ')
  return {
    kind: 'attendance',
    text:
      `${STUDENTS_BELOW_75} students across the school are below 75% attendance this term. ` +
      (list.length
        ? `${list.length} of them ${list.length === 1 ? 'is' : 'are'} in the classes on School OS (${classes}), listed here lowest first; the rest are in sections whose registers are still on paper.`
        : `None of them are in the classes on School OS (${classes}); they are in sections whose registers are still on paper.`),
    table: {
      columns: [
        { id: 'student', header: 'Student' },
        { id: 'class', header: 'Class' },
        { id: 'attendance', header: 'Attendance', align: 'right' },
      ],
      rows: list.map((s) => ({
        id: s.id,
        cells: { student: fullName(s), class: `${sectionLabel(s.sectionId)} · Roll ${s.rollNo}`, attendance: `${s.attendancePct}%` },
        sort: { student: fullName(s), class: `${sectionLabel(s.sectionId)}-${String(s.rollNo).padStart(2, '0')}`, attendance: s.attendancePct },
      })),
    },
    link: { label: 'Open list', to: '/staff/people?tab=students&filter=below75' },
    sourcesLine: `Based on ${HISTORY_DAYS.length} school days of attendance for ${onSchoolOS().length} students on School OS, ${asOf()}`,
  }
}

// ── Improvement ───────────────────────────────────────────────────────────────
function improvedAnswer(): CopilotAnswer {
  const published = getAllExams().filter((e) => e.status === 'published') // newest first
  if (published.length < 2) {
    return {
      kind: 'improved',
      text: 'I need two published exams to compare, and there is only one so far.',
      link: { label: 'Open exams', to: '/staff/academics?tab=exams' },
      sourcesLine: `Based on ${published.length} published exam, ${asOf()}`,
    }
  }
  const [later, earlier] = published
  const index = new Map(
    useDataStore
      .getState()
      .marks.filter((m) => m.examId === later.id || m.examId === earlier.id)
      .map((m) => [`${m.examId}|${m.studentId}|${m.subjectId}`, m]),
  )
  const pctIn = (exam: Exam, studentId: string) => {
    let got = 0
    let max = 0
    for (const sub of exam.subjects) {
      const m = index.get(`${exam.id}|${studentId}|${sub.subjectId}`)
      if (m?.marks != null) {
        got += m.marks
        max += sub.maxMarks
      }
    }
    return max ? (got / max) * 100 : null
  }

  const students = onSchoolOS()
  const changes = students
    .flatMap((s) => {
      const before = pctIn(earlier, s.id)
      const after = pctIn(later, s.id)
      return before != null && after != null ? [{ s, before, after, change: after - before }] : []
    })
    .filter((c) => c.change > 0)
    .sort((a, b) => b.change - a.change)
  const top = changes.slice(0, 5)

  // The paragraph comes from teachers' remarks: the top five first (saying plainly who has none on record),
  // then up to two other students who improved and whose teachers did write something.
  const remarkLine = (c: (typeof changes)[number]) => {
    const latest = getStudentRemarks(c.s.id)[0]
    return latest
      ? `${fullName(c.s)} (+${round1(c.change)} pts): “${latest.text}” (${REMARK_LABEL[latest.category]}, ${formatDate(parseISODate(latest.date))}).`
      : undefined
  }
  const listNames = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0])
  const topWith = top.map(remarkLine).filter((x): x is string => Boolean(x))
  const topWithout = top.filter((c) => !getStudentRemarks(c.s.id).length).map((c) => fullName(c.s))
  const others = changes
    .slice(top.length)
    .map(remarkLine)
    .filter((x): x is string => Boolean(x))
    .slice(0, 2)
  const remarkCount = topWith.length + others.length
  const details: string[] = []
  if (topWith.length) details.push('What their teachers noted:', ...topWith)
  if (topWithout.length) details.push(`No teacher remarks are on record yet for ${listNames(topWithout)}.`)
  if (others.length) details.push('Among other students who improved, teachers noted:', ...others)

  return {
    kind: 'improved',
    text: top.length
      ? `Comparing ${earlier.name} with ${later.name}, the last two published exams, ${changes.length} of the ${students.length} students on School OS improved. ` +
        `${fullName(top[0].s)} (${sectionLabel(top[0].s.sectionId)}) improved the most, from ${Math.round(top[0].before)}% to ${Math.round(top[0].after)}%. The five biggest gains:`
      : `No student on School OS scored higher in ${later.name} than in ${earlier.name}.`,
    table: top.length
      ? {
          columns: [
            { id: 'student', header: 'Student' },
            { id: 'class', header: 'Class' },
            { id: 'before', header: earlier.name, align: 'right' },
            { id: 'after', header: later.name, align: 'right' },
            { id: 'change', header: 'Change', align: 'right' },
          ],
          rows: top.map((c) => ({
            id: c.s.id,
            cells: {
              student: fullName(c.s),
              class: sectionLabel(c.s.sectionId),
              before: `${round1(c.before)}%`,
              after: `${round1(c.after)}%`,
              change: `+${round1(c.change)} pts`,
            },
            sort: { student: fullName(c.s), class: sectionLabel(c.s.sectionId), before: c.before, after: c.after, change: c.change },
          })),
        }
      : undefined,
    details: details.length ? details : undefined,
    link: { label: 'Open exams', to: '/staff/academics?tab=exams' },
    sourcesLine: `Based on ${earlier.name} and ${later.name} marks for ${students.length} students and ${plural(remarkCount, 'teacher remark', 'teacher remarks')}, ${asOf()}`,
  }
}

// ── Anything else ─────────────────────────────────────────────────────────────
function fallback(): CopilotAnswer {
  return {
    kind: 'fallback',
    text: 'I can only answer from records in School OS. Try one of these:',
    suggestions: COPILOT_SUGGESTIONS,
    sourcesLine: "Answers use only your school's records",
  }
}
