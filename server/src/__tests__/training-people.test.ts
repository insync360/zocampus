// The training sandbox's fake people (Prompt 11; PLAT-7): generated from sections only, and unable to reach anyone.
import { describe, expect, it } from 'vitest'
import { normalizePhone } from '../auth/phone'
import { syntheticSchool } from '../db/seed/synthetic'
import { buildTrainingPeople, TRAINING_MAX_STUDENTS } from '../db/seed/training'
import { uuidv7 } from '../lib/uuid'

const sections = [
  { id: uuidv7(), className: '1', name: 'A' },
  { id: uuidv7(), className: '1', name: 'B' },
  { id: uuidv7(), className: 'LKG', name: 'A' },
]
const people = buildTrainingPeople({ sections, ids: () => uuidv7(), joiningDate: '2026-04-01' })

describe('training sandbox people', () => {
  it('fills every section with students, two guardians each, and a class teacher', () => {
    expect(people.students).toHaveLength(24)
    expect(people.guardians).toHaveLength(48)
    expect(people.links).toHaveLength(48)
    expect(people.enrolments.map((e) => e.section_id).sort()).toEqual(
      sections.flatMap((s) => Array(8).fill(s.id)).sort(),
    )
    expect(people.class_teachers.map((c) => c.section_id)).toEqual(sections.map((s) => s.id))
    expect(people.staff.map((s) => s.designation)).toEqual([
      'Principal',
      'Office administrator',
      'Accountant',
      'Teacher',
      'Teacher',
      'Teacher',
    ])
    // Roll numbers 1..8 in each section; one primary guardian per student.
    for (const s of sections) {
      expect(people.enrolments.filter((e) => e.section_id === s.id).map((e) => e.roll_no)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8,
      ])
    }
    for (const st of people.students) {
      expect(people.links.filter((l) => l.student_id === st.id && l.is_primary)).toHaveLength(1)
    }
  })

  it('caps the students however many sections there are', () => {
    const many = Array.from({ length: 120 }, (_, i) => ({
      id: uuidv7(),
      className: String((i % 12) + 1),
      name: `S${i}`,
    }))
    const big = buildTrainingPeople({ sections: many, ids: () => uuidv7(), joiningDate: '2026-04-01' })
    expect(big.students.length).toBeLessThanOrEqual(TRAINING_MAX_STUDENTS)
    expect(big.staff.length).toBeLessThanOrEqual(33)
  })

  it('can reach no one: phones outside every mobile range (sign-in refuses them), emails at example.com', () => {
    const phones = [...people.staff.map((s) => s.phone), ...people.guardians.map((g) => g.phone)]
    expect(new Set(phones).size).toBe(phones.length)
    for (const phone of phones) {
      expect(phone).toMatch(/^\+9155555\d{5}$/)
      expect(normalizePhone(phone)).toBeNull()
    }
    for (const s of people.staff) expect(s.email).toMatch(/@example\.com$/)
    expect(people.guardians.every((g) => g.email === null)).toBe(true)
  })

  it('never looks like a real school’s people (no overlap with a synthetic school’s names, phones or numbers)', () => {
    const real = syntheticSchool({ key: 'real-school', name: 'Real School', students: 40 })
    const realNames = new Set([
      ...real.students.map((s) => `${s.firstName} ${s.lastName}`),
      ...real.guardians.map((g) => g.name),
      ...real.staff.map((s) => s.name),
    ])
    const realPhones = new Set([...real.guardians.map((g) => g.phone), ...real.staff.map((s) => s.phone)])
    for (const s of people.students) expect(realNames.has(`${s.first_name} ${s.last_name}`)).toBe(false)
    for (const g of people.guardians) expect(realNames.has(g.name) || realPhones.has(g.phone)).toBe(false)
    for (const s of people.students) expect(s.admission_no).toMatch(/^TRN-\d{4}$/)
    for (const s of people.staff) expect(s.employee_id).toMatch(/^TRN-S-[0-9A-F]{6}$/)
  })
})
