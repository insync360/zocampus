// Prompt 37: the load test's synthetic school is launch-sized, valid seed data, and can never reach a real person.
import { describe, expect, it } from 'vitest'
import { normalizePhone } from '../auth/phone'
import { seedDataSchema } from '../db/seed/data'
import { SYNTHETIC_EMAIL_DOMAIN } from '../ops/load/guards'
import { academicYearOf, loadParents, loadTestSchool, schoolDaysBefore } from '../ops/load/school'

const school = loadTestSchool({ number: 3, today: '2026-10-19', withFees: true })

describe('loadTestSchool', () => {
  it('is launch-sized: 30 sections of 40, 60 teachers, 63 people who sign in', () => {
    expect(seedDataSchema.safeParse(school.data).success).toBe(true)
    expect(school.data.sections).toHaveLength(30)
    expect(school.data.students).toHaveLength(1200)
    expect(school.data.guardians).toHaveLength(2400)
    expect(school.people.filter((p) => p.role === 'teacher')).toHaveLength(60)
    expect(school.people.filter((p) => p.sectionKey)).toHaveLength(30)
    expect(school.people).toHaveLength(63)
    expect(school.data.school).toMatchObject({ subdomain: 'loadtest-03', name: 'LOADTEST School 03' })
  })

  it('never puts a teacher in two rooms at once, and gives each class teacher period 1 of her section', () => {
    const seen = new Set<string>()
    for (const slot of school.data.timetableSlots ?? []) {
      const key = `${slot.teacherKey}:${slot.day}:${slot.period}`
      expect(seen.has(key)).toBe(false)
      seen.add(key)
    }
    for (const section of school.data.sections) {
      const first = school.data.timetableSlots!.find((s) => s.sectionKey === section.key && s.period === 1)
      expect(first!.teacherKey).toBe(section.classTeacherKey)
    }
  })

  it('has phones that are never an Indian mobile and emails at a reserved domain', () => {
    for (const p of [...school.data.guardians, ...school.data.staff]) {
      expect(normalizePhone(p.phone!)).toBeNull()
      expect(p.phone).toMatch(/^\+911\d{9}$/)
    }
    for (const s of school.data.staff) expect(s.email!.endsWith(`@${SYNTHETIC_EMAIL_DOMAIN}`)).toBe(true)
    const other = loadTestSchool({ number: 4, today: '2026-10-19', withFees: false })
    const phones = new Set(school.data.guardians.map((g) => g.phone))
    expect(other.data.guardians.some((g) => phones.has(g.phone))).toBe(false)
  })

  it('has 20 school days of morning registers, none on a Sunday, about 6% not present', () => {
    const days = new Set(school.data.attendanceRegisters!.map((r) => r.date))
    expect(days.size).toBe(20)
    for (const day of days) expect(new Date(`${day}T00:00:00Z`).getUTCDay()).not.toBe(0)
    const marks = school.data.attendanceRegisters!.reduce((n, r) => n + Object.keys(r.marks).length, 0)
    const rate = marks / (20 * 1200)
    expect(rate).toBeGreaterThan(0.04)
    expect(rate).toBeLessThan(0.08)
  })

  it('spreads the signed-in parents over every section', () => {
    const parents = loadParents(school, 237)
    expect(parents).toHaveLength(237)
    expect(new Set(parents.map((p) => p.sectionKey)).size).toBe(30)
    expect(new Set(parents.map((p) => p.phone)).size).toBe(237)
  })

  it('leaves out fee records when asked (a school that must be deleted afterwards)', () => {
    expect(loadTestSchool({ number: 1, today: '2026-10-19', withFees: false }).data.fees).toBeUndefined()
    expect(school.data.fees!.structures).toHaveLength(10)
  })
})

describe('dates', () => {
  it('finds the academic year and the school days before a date', () => {
    expect(academicYearOf('2026-10-19')).toEqual({ label: '2026-27', startsOn: '2026-04-01', endsOn: '2027-03-31' })
    expect(academicYearOf('2027-02-01').label).toBe('2026-27')
    expect(academicYearOf('2027-04-01').label).toBe('2027-28')
    expect(schoolDaysBefore('2026-10-19', 2)).toEqual(['2026-10-16', '2026-10-17'])
  })
})
