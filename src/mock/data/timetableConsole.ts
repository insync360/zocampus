// Timetable builder fixtures: each class's weekly subject plan, who teaches what in each section, and the default settings.
// The timetable itself is the timetableSlots fixture (the store keeps the editable copy); nothing here generates periods.
import type { TimetableSettings, Weekday } from '../types'
import { schoolSections } from './console'
import { bellSchedule, lunchBreak } from './school'
import { staff, TEACHING } from './staff'
import { MIDDLE, ONCE_A_DAY, ROOMS, SENIOR } from './timetable'

/** Classes 1–5, 48 periods a week (Science is EVS). */
const PRIMARY: Record<string, number> = {
  'sub-mat': 8, 'sub-eng': 8, 'sub-sci': 6, 'sub-hin': 6, 'sub-kan': 6, 'sub-sst': 4, 'sub-pe': 4, 'sub-art': 4, 'sub-lib': 2,
}

/** Periods a week per subject for a class. The sample sections' timetable was generated from the same plans. */
export function weeklyPlanFor(className: string): Record<string, number> {
  const n = Number(className)
  return n >= 9 ? SENIOR : n >= 6 ? MIDDLE : PRIMARY
}

export { ONCE_A_DAY as ONCE_A_DAY_SUBJECTS, ROOMS as SUBJECT_ROOMS }

/**
 * Section → subject → teacher. The sample sections follow TEACHING (what the timetable was built from). Other secondary
 * sections start with their class teacher taking their own subject; the office picks the rest in Settings.
 */
export const initialSubjectTeachers: Record<string, Record<string, string>> = Object.fromEntries(
  schoolSections.map((s) => {
    if (TEACHING[s.id]) return [s.id, { ...TEACHING[s.id] }]
    const ct = s.classTeacherId ? staff.find((x) => x.id === s.classTeacherId) : undefined
    const subject = ct?.subjectIds.find((id) => id in weeklyPlanFor(s.className))
    return [s.id, ct && subject ? { [subject]: ct.id } : {}]
  }),
)

export const defaultTimetableSettings: TimetableSettings = {
  periodsPerDay: bellSchedule.length,
  bells: bellSchedule.map((b) => ({ ...b })),
  lunchAfter: lunchBreak.afterPeriod,
  lunch: { startTime: lunchBreak.startTime, endTime: lunchBreak.endTime },
  workingDays: [1, 2, 3, 4, 5, 6] as Weekday[],
}
