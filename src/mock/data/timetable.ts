import type { TimetableSlot, Weekday } from '../types'
import { bellSchedule, sections } from './school'
import { TEACHING } from './staff'
import { createRng } from './util'

// Weekly periods per subject (48 = 6 days × 8 periods). Exported for the timetable builder (timetableConsole.ts).
export const SENIOR: Record<string, number> = {
  'sub-mat': 8, 'sub-sci': 8, 'sub-eng': 7, 'sub-sst': 7, 'sub-hin': 5, 'sub-kan': 5, 'sub-cs': 3, 'sub-pe': 3, 'sub-lib': 2,
}
export const MIDDLE: Record<string, number> = {
  'sub-mat': 7, 'sub-sci': 7, 'sub-eng': 7, 'sub-sst': 6, 'sub-hin': 5, 'sub-kan': 5, 'sub-cs': 3, 'sub-pe': 3, 'sub-art': 3, 'sub-lib': 2,
}
export const ONCE_A_DAY = new Set(['sub-hin', 'sub-kan', 'sub-cs', 'sub-pe', 'sub-art', 'sub-lib'])
export const ROOMS: Record<string, string> = { 'sub-cs': 'Computer Lab', 'sub-pe': 'Playground', 'sub-lib': 'Library', 'sub-art': 'Art Room' }

/** Greedy, clash-free timetable: a teacher is never in two sections in the same period. */
function build(): TimetableSlot[] {
  const rng = createRng(610)
  const slots: TimetableSlot[] = []
  const remaining = Object.fromEntries(sections.map((s) => [s.id, { ...(Number(s.className) >= 9 ? SENIOR : MIDDLE) }]))
  const busy = new Set<string>()

  for (let day = 1 as Weekday; day <= 6; day = (day + 1) as Weekday) {
    const todayCount: Record<string, Record<string, number>> = Object.fromEntries(sections.map((s) => [s.id, {}]))
    const last: Record<string, string> = {}

    for (const bell of bellSchedule) {
      const order = [...sections]
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rng.next() * (i + 1))
        ;[order[i], order[j]] = [order[j], order[i]]
      }

      for (const section of order) {
        const rem = remaining[section.id]
        const teacherOf = (subj: string) => TEACHING[section.id][subj]
        const free = (subj: string) => !busy.has(`${teacherOf(subj)}|${day}|${bell.period}`)
        const underCap = (subj: string) => (todayCount[section.id][subj] ?? 0) < (ONCE_A_DAY.has(subj) ? 1 : 2)
        const subjects = Object.keys(rem)

        let candidates = subjects.filter((s) => rem[s] > 0 && free(s) && underCap(s) && s !== last[section.id])
        if (!candidates.length) candidates = subjects.filter((s) => rem[s] > 0 && free(s))
        if (!candidates.length) candidates = subjects.filter(free)

        const daysLeft = 7 - day
        let best = candidates[0]
        let bestScore = -Infinity
        for (const s of candidates) {
          const score = rem[s] / daysLeft + rng.next() * 0.6
          if (score > bestScore) {
            best = s
            bestScore = score
          }
        }

        const teacherId = teacherOf(best)
        rem[best] = Math.max(0, rem[best] - 1)
        todayCount[section.id][best] = (todayCount[section.id][best] ?? 0) + 1
        last[section.id] = best
        busy.add(`${teacherId}|${day}|${bell.period}`)
        slots.push({
          id: `tt-${section.id}-${day}-${bell.period}`,
          sectionId: section.id,
          day,
          period: bell.period,
          startTime: bell.startTime,
          endTime: bell.endTime,
          subjectId: best,
          teacherId,
          room: ROOMS[best] ?? section.room,
        })
      }
    }
  }
  return slots.sort((a, b) => a.sectionId.localeCompare(b.sectionId) || a.day - b.day || a.period - b.period)
}

/** 4 sections × 6 days × 8 periods = 192 slots. */
export const timetableSlots: TimetableSlot[] = build()
