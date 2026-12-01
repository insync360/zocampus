// Admin → Academics: class-sections, each with every subject it is taught, tracked by a syllabus plan or not.
// Pure: the screen reads the sections, subjects and plans and passes them in.
import { BEHIND_GAP } from '@shared/learning'
import type { SyllabusGapRow } from '@/mock'

export interface ClassSubject {
  subjectId: string
  subject: string
  /** Display name; "Not assigned" when nobody teaches it yet. */
  teacher: string
  /** Absent: no syllabus plan for this subject yet. */
  plan?: SyllabusGapRow
  stale: boolean
}

export interface ClassGroup {
  sectionId: string
  className: string
  /** "10-A" */
  label: string
  subjects: ClassSubject[]
  /** How many subjects the section has, whatever the filters leave. */
  total: number
  tracked: number
  behind: number
  stale: number
}

export interface ClassGroupInput {
  sections: { id: string; className: string; sectionName: string }[]
  plans: SyllabusGapRow[]
  subjectIdsOf: (sectionId: string) => string[]
  subjectName: (subjectId: string) => string
  /** The teacher of a subject with no plan. A planned subject names its plan's teacher. */
  teacherOf: (sectionId: string, subjectId: string) => string
  teacherName: (teacherId: string) => string
  isStale: (plan: SyllabusGapRow) => boolean
}

export interface ClassFilter {
  className?: string
  behind?: boolean
  stale?: boolean
  q?: string
}

export const isBehind = (plan: Pick<SyllabusGapRow, 'gap'>) => plan.gap > BEHIND_GAP

/** Pre-primary comes after Class 1, in the order children go through it. */
const PRE_PRIMARY = ['UKG', 'LKG', 'NURSERY', 'PLAYGROUP']
function classRank(name: string): number {
  if (/^\d+$/.test(name)) return Number(name)
  const i = PRE_PRIMARY.indexOf(name.toUpperCase())
  return i < 0 ? -PRE_PRIMARY.length - 1 : -i
}

const byClassDesc = (a: ClassGroup, b: ClassGroup) =>
  classRank(b.className) - classRank(a.className) || a.label.localeCompare(b.label, 'en-IN', { numeric: true })

const byGapThenName = (a: ClassSubject, b: ClassSubject) => {
  if (a.plan && b.plan) return b.plan.gap - a.plan.gap || a.subject.localeCompare(b.subject)
  return Number(Boolean(b.plan)) - Number(Boolean(a.plan)) || a.subject.localeCompare(b.subject)
}

/** Every section (highest class first). Its planned subjects come first, furthest behind first, then the rest by name. */
export function classGroups(input: ClassGroupInput): ClassGroup[] {
  const plansBySection = new Map<string, SyllabusGapRow[]>()
  for (const p of input.plans) plansBySection.set(p.sectionId, [...(plansBySection.get(p.sectionId) ?? []), p])
  return input.sections
    .map((s) => {
      const plans = new Map((plansBySection.get(s.id) ?? []).map((p) => [p.subjectId, p]))
      const subjects = [...new Set([...plans.keys(), ...input.subjectIdsOf(s.id)])].map((subjectId): ClassSubject => {
        const plan = plans.get(subjectId)
        return {
          subjectId,
          subject: input.subjectName(subjectId),
          teacher: plan ? input.teacherName(plan.teacherId) : input.teacherOf(s.id, subjectId),
          plan,
          stale: plan ? input.isStale(plan) : false,
        }
      })
      subjects.sort(byGapThenName)
      return {
        sectionId: s.id,
        className: s.className,
        label: `${s.className}-${s.sectionName}`,
        subjects,
        total: subjects.length,
        tracked: plans.size,
        behind: [...plans.values()].filter(isBehind).length,
        stale: subjects.filter((x) => x.stale).length,
      }
    })
    .sort(byClassDesc)
}

/**
 * The sections and subjects the filters leave. A section's counts stay the whole section's. Every word of the search
 * must match the class, the subject or the teacher ("10-A maths", "priya"); a search for the class keeps all its
 * subjects.
 */
export function filterClassGroups(groups: ClassGroup[], f: ClassFilter): ClassGroup[] {
  const words = (f.q ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean)
  return groups.flatMap((g) => {
    if (f.className && g.className !== f.className) return []
    const classText = `class ${g.label}`.toLowerCase()
    const subjects = g.subjects.filter(
      (s) =>
        (!f.behind || (s.plan && isBehind(s.plan))) &&
        (!f.stale || s.stale) &&
        words.every((w) => `${classText} ${s.subject} ${s.teacher}`.toLowerCase().includes(w)),
    )
    // A section with no subjects yet still shows when nothing asks for a particular subject.
    const emptySection = g.subjects.length === 0 && !f.behind && !f.stale && words.every((w) => classText.includes(w))
    return subjects.length || emptySection ? [{ ...g, subjects }] : []
  })
}
