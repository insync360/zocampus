// Console Communication fixtures (Prompt 23): message templates, message rates, query teams and the parents who
// took the fixture PTM slots. Fixed seed, so every reload is identical.
import { DEFAULT_MESSAGE_TEMPLATES } from '@shared/message-templates'
import type { MessageTemplate, QueryCategory } from '../types'
import { ptmTakenSlots } from './comms'
import { sections } from './school'
import { guardians, students } from './students'
import { createRng } from './util'

/** Per-message cost. Push notifications in the app are free. */
export const MESSAGE_RATES = { whatsapp: 0.15, sms: 0.17 }

/** Variables the composer offers as chips. Templates may also use {date}, {month} and {receipt_no}. */
export const COMPOSE_VARIABLES = ['student_name', 'class', 'due_amount', 'due_date'] as const

/** The six templates every school starts with (shared/message-templates.ts, also seeded by onboarding). */
export const COMM_TEMPLATES: MessageTemplate[] = structuredClone(DEFAULT_MESSAGE_TEMPLATES) as MessageTemplate[]

/** Who answers parents' queries by default, and the name replies go out under. Academics goes to the class teacher. */
export const QUERY_TEAM: Record<QueryCategory, { staffId?: string; label: string }> = {
  Fees: { staffId: 'stf-shalini', label: 'Accounts office' },
  Transport: { staffId: 'stf-ramesh', label: 'Transport desk' },
  Academics: { label: 'Class teacher' },
  Other: { staffId: 'stf-ramesh', label: 'Office' },
}

/** The families behind the fixture PTM slots other parents took (ptmTakenSlots), from the teacher's own class. */
function buildTakenBy(): Record<string, { guardianName: string; studentName: string; studentId: string; guardianId: string }> {
  const rng = createRng(1212)
  const out: Record<string, { guardianName: string; studentName: string; studentId: string; guardianId: string }> = {}
  for (const [staffId, times] of Object.entries(ptmTakenSlots)) {
    const sectionId = sections.find((s) => s.classTeacherId === staffId)?.id
    const pool = students.filter((s) => s.sectionId === sectionId && s.id !== 'stu-rahul' && s.id !== 'stu-ananya')
    const used = new Set<string>()
    for (const time of times) {
      let s = rng.pick(pool)
      while (used.has(s.id) && used.size < pool.length) s = rng.pick(pool)
      used.add(s.id)
      const g = guardians.find((x) => x.id === s.guardianIds[0])
      // The ids too: the demo seed books these slots for the same families (server/db/seed/aarambh.json).
      out[`${staffId}|${time}`] = { guardianName: g?.name ?? 'Parent', studentName: `${s.firstName} ${s.lastName}`, studentId: s.id, guardianId: s.guardianIds[0] }
    }
  }
  return out
}

/** "stf-priya|09:00" → the family that booked it. */
export const ptmTakenBy = buildTakenBy()
