// The timetable API (Prompt 12; PRD ATT-7): the class grid with the clash check on the server (and in the database),
// teacher and section weeks with their scopes, settings, subject teachers, substitutions, free teachers, and "Notify
// teachers" through the message gateway. School A (the people harness): sections 1-A (class teacher T-001, "teacher")
// and 2-A (T-002, "otherTeacher"); teaching staff P-001 (the head), T-001, T-002; N-001 is non-teaching (the admin).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type {
  ApiSubstitution,
  CellsSaved,
  FreeTeacher,
  NotifyResult,
  SchoolTimetable,
  SectionTimetable,
  TeacherTimetable,
  TimetableSettingsBody,
} from '@shared/timetable'
import { DEFAULT_TIMETABLE_SETTINGS } from '@shared/timetable'
import type { Browser } from './auth-harness'
import { createPeopleHarness, type PeopleHarness } from './people-harness'

let p: PeopleHarness
let MAT: string
let ENG: string
let head: string
let office: string
// The test clock is Friday 2 Oct 2026; 5 Oct is a Monday (day 1), 4 Oct a Sunday.
const MONDAY = '2026-10-05'

beforeAll(async () => {
  p = await createPeopleHarness()
  const subjects = await p.h.db.pool.query<{ id: string; code: string }>(
    'SELECT id, code FROM subjects WHERE school_id = $1',
    [p.h.a.id],
  )
  MAT = subjects.rows.find((s) => s.code === 'MAT')!.id
  ENG = subjects.rows.find((s) => s.code === 'ENG')!.id
  const staff = await p.h.db.pool.query<{ id: string; employee_id: string }>(
    'SELECT id, employee_id FROM staff WHERE school_id = $1',
    [p.h.a.id],
  )
  head = staff.rows.find((s) => s.employee_id === 'P-001')!.id
  office = staff.rows.find((s) => s.employee_id === 'N-001')!.id
}, 120_000)

afterAll(async () => {
  await p?.close()
}, 30_000)

const write = <T>(b: Browser, method: string, path: string, body?: unknown, key = p.key()) =>
  b.request<T>(method, path, body, { headers: { 'idempotency-key': key } })

const cell = (sectionId: string, day: number, period: number, subjectId: string, teacherId: string) => ({
  sectionId,
  day,
  period,
  subjectId,
  teacherId,
})

async function slotCount(): Promise<number> {
  const { rows } = await p.h.db.pool.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM timetable_slots WHERE school_id = $1',
    [p.h.a.id],
  )
  return rows[0]!.n
}

describe('the class grid', () => {
  it('a school with no timetable reads as empty, with the default settings', async () => {
    const admin = await p.as('admin')
    const r = await admin.get<SchoolTimetable>('/api/v1/timetable')
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.slots).toEqual([])
    expect(r.body.substitutions).toEqual([])
    expect(r.body.settingsSaved).toBe(false)
    expect(r.body.settings).toEqual(DEFAULT_TIMETABLE_SETTINGS)
    expect(r.body.sections.map((s) => `${s.className}-${s.sectionName}`)).toEqual(['1-A', '2-A'])
    // Teaching staff only (the office administrator isn't offered).
    expect(r.body.teachers.map((t) => t.id).sort()).toEqual([head, p.staffIds.teacher, p.staffIds.otherTeacher].sort())
  })

  it('saves lessons, with times from the bell schedule, and audits each section', async () => {
    const admin = await p.as('admin')
    const r = await write<CellsSaved>(admin, 'PUT', '/api/v1/timetable/cells', {
      cells: [
        cell(p.sections.own, 1, 1, MAT, p.staffIds.teacher),
        cell(p.sections.other, 1, 2, ENG, p.staffIds.otherTeacher),
      ],
      clear: [],
    })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.sectionIds.sort()).toEqual([p.sections.own, p.sections.other].sort())
    const first = r.body.slots.find((s) => s.sectionId === p.sections.own)!
    expect(first).toMatchObject({ day: 1, period: 1, subjectId: MAT, teacherId: p.staffIds.teacher })
    expect(first.startTime).toBe('09:00') // the synthetic school's bell schedule
    expect(first.room).toBe('Room 1') // the section's room when the lesson has none
    const { rows } = await p.h.db.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log WHERE school_id = $1 AND action = 'timetable.cells_saved'`,
      [p.h.a.id],
    )
    expect(rows[0]!.n).toBe(2)
  })

  it('refuses a clash on the server: a teacher in two sections in one period (409, nothing written)', async () => {
    const admin = await p.as('admin')
    const before = await slotCount()
    const r = await write<{ error: { code: string; details: unknown } }>(admin, 'PUT', '/api/v1/timetable/cells', {
      cells: [cell(p.sections.other, 1, 1, MAT, p.staffIds.teacher)],
      clear: [],
    })
    expect(r.status).toBe(409)
    expect(r.body.error.code).toBe('timetable_clash')
    expect(r.body.error.details).toEqual([
      { teacherId: p.staffIds.teacher, day: 1, period: 1, sectionIds: [p.sections.own, p.sections.other].sort() },
    ])
    expect(await slotCount()).toBe(before)
  })

  it('the database holds the rule too: a clashing row written directly is refused', async () => {
    const { rows } = await p.h.db.pool.query<{ academic_year_id: string }>(
      'SELECT academic_year_id FROM timetable_slots WHERE school_id = $1 LIMIT 1',
      [p.h.a.id],
    )
    await expect(
      p.h.db.pool.query(
        `INSERT INTO timetable_slots (id, school_id, academic_year_id, section_id, day, period, subject_id, teacher_id)
         VALUES (gen_random_uuid(), $1, $2, $3, 1, 1, $4, $5)`,
        [p.h.a.id, rows[0]!.academic_year_id, p.sections.other, MAT, p.staffIds.teacher],
      ),
    ).rejects.toMatchObject({ code: '23505' })
  })

  it('a swap in one save (the teacher moves, the other class gets another teacher) is allowed', async () => {
    const admin = await p.as('admin')
    const r = await write<CellsSaved>(admin, 'PUT', '/api/v1/timetable/cells', {
      cells: [
        cell(p.sections.other, 1, 1, MAT, p.staffIds.teacher),
        cell(p.sections.own, 1, 1, ENG, p.staffIds.otherTeacher),
      ],
      clear: [],
    })
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    const week = (await admin.get<SchoolTimetable>('/api/v1/timetable')).body.slots
    expect(
      week
        .filter((s) => s.day === 1 && s.period === 1)
        .map((s) => [s.sectionId, s.teacherId])
        .sort(),
    ).toEqual(
      [
        [p.sections.other, p.staffIds.teacher],
        [p.sections.own, p.staffIds.otherTeacher],
      ].sort(),
    )
  })

  it('clears a cell', async () => {
    const admin = await p.as('admin')
    const r = await write<CellsSaved>(admin, 'PUT', '/api/v1/timetable/cells', {
      cells: [],
      clear: [{ sectionId: p.sections.other, day: 1, period: 2 }],
    })
    expect(r.status).toBe(200)
    expect(r.body.slots.some((s) => s.sectionId === p.sections.other && s.period === 2)).toBe(false)
  })

  it('refuses non-teaching staff, a period outside the school day, two lessons in one cell, and an empty save', async () => {
    const admin = await p.as('admin')
    const put = (body: unknown) => write<{ error: { code: string } }>(admin, 'PUT', '/api/v1/timetable/cells', body)
    expect((await put({ cells: [cell(p.sections.own, 2, 1, MAT, office)], clear: [] })).status).toBe(409)
    expect((await put({ cells: [cell(p.sections.own, 2, 9, MAT, p.staffIds.teacher)], clear: [] })).status).toBe(400)
    expect(
      (
        await put({
          cells: [cell(p.sections.own, 2, 1, MAT, p.staffIds.teacher), cell(p.sections.own, 2, 1, ENG, head)],
          clear: [],
        })
      ).status,
    ).toBe(400)
    expect((await put({ cells: [], clear: [] })).status).toBe(400)
    expect((await put({ cells: [{ ...cell(p.sections.own, 7, 1, MAT, head) }], clear: [] })).status).toBe(400)
  })

  it('replays a save with the same key, and refuses the key with another body', async () => {
    const admin = await p.as('admin')
    const key = p.key()
    const body = { cells: [cell(p.sections.own, 3, 1, MAT, p.staffIds.teacher)], clear: [] }
    const first = await write<CellsSaved>(admin, 'PUT', '/api/v1/timetable/cells', body, key)
    const again = await write<CellsSaved>(admin, 'PUT', '/api/v1/timetable/cells', body, key)
    expect(again.status).toBe(200)
    expect(again.headers.get('idempotent-replayed')).toBe('true')
    expect(again.body).toEqual(first.body)
    const other = await write(
      admin,
      'PUT',
      '/api/v1/timetable/cells',
      { ...body, clear: [{ ...body.cells[0]!, subjectId: undefined }] },
      key,
    )
    expect(other.status).toBe(422)
  })
})

describe('who may read and write the timetable', () => {
  const cellsBody = () => ({ cells: [cell(p.sections.own, 4, 4, MAT, p.staffIds.teacher)], clear: [] })

  it('only the admin writes: teachers, the principal, the accountant and parents are refused (403)', async () => {
    for (const who of ['teacher', 'principal', 'accountant', 'counsellor', 'frontOffice'] as const) {
      const b = await p.as(who)
      expect((await write(b, 'PUT', '/api/v1/timetable/cells', cellsBody())).status, who).toBe(403)
      expect((await write(b, 'PUT', '/api/v1/timetable/settings', DEFAULT_TIMETABLE_SETTINGS)).status, who).toBe(403)
      expect(
        (
          await write(b, 'POST', '/api/v1/timetable/substitutions', {
            date: MONDAY,
            sectionId: p.sections.own,
            period: 1,
            substituteId: head,
          })
        ).status,
        who,
      ).toBe(403)
    }
    const parent = await p.asParent()
    expect((await write(parent, 'PUT', '/api/v1/timetable/cells', cellsBody())).status).toBe(403)
  })

  it('the whole-school week is for whole-school roles: the principal reads it, a teacher and a parent may not', async () => {
    expect((await (await p.as('principal')).get('/api/v1/timetable')).status).toBe(200)
    expect((await (await p.as('teacher')).get('/api/v1/timetable')).status).toBe(403)
    expect((await (await p.asParent()).get('/api/v1/timetable')).status).toBe(403)
  })

  it('a teacher reads her own week, never another teacher’s', async () => {
    const teacher = await p.as('teacher')
    const mine = await teacher.get<TeacherTimetable>(`/api/v1/timetable/teachers/${p.staffIds.teacher}`)
    expect(mine.status).toBe(200)
    expect(mine.body.slots.length).toBeGreaterThan(0)
    expect(mine.body.slots.every((s) => s.teacherId === p.staffIds.teacher)).toBe(true)
    expect((await teacher.get(`/api/v1/timetable/teachers/${p.staffIds.otherTeacher}`)).status).toBe(403)
    // /timetable/me is the same week, found from the session (the app doesn't know its API staff id).
    const me = await teacher.get<TeacherTimetable>('/api/v1/timetable/me')
    expect(me.status).toBe(200)
    expect(me.body).toEqual(mine.body)
    expect((await (await p.asParent()).get('/api/v1/timetable/me')).status).toBe(403)
    expect((await (await p.as('counsellor')).get('/api/v1/timetable/me')).status).toBe(403)
    expect((await (await p.asParent()).get(`/api/v1/timetable/teachers/${p.staffIds.teacher}`)).status).toBe(403)
    expect((await (await p.as('admin')).get(`/api/v1/timetable/teachers/${p.staffIds.otherTeacher}`)).status).toBe(200)
  })

  it('a parent reads their child’s section (without cover arrangements), never another section', async () => {
    const parent = await p.asParent()
    const children = await parent.get<{ items: { enrolment: { sectionId: string } | null }[] }>('/api/v1/students')
    const childSection = children.body.items[0]!.enrolment!.sectionId
    const otherSection = childSection === p.sections.own ? p.sections.other : p.sections.own
    const mine = await parent.get<SectionTimetable>(`/api/v1/timetable/sections/${childSection}`)
    expect(mine.status, JSON.stringify(mine.body)).toBe(200)
    expect(mine.body.substitutions).toEqual([])
    expect(
      mine.body.teachers.every((t) => Object.keys(t).sort().join() === 'designation,employeeId,id,name,subjectIds'),
    ).toBe(true)
    // Names only: no designation, and only the subjects they teach in this class.
    expect(mine.body.teachers.every((t) => t.designation === null)).toBe(true)
    for (const t of mine.body.teachers) {
      expect(t.subjectIds.every((s) => mine.body.slots.some((l) => l.teacherId === t.id && l.subjectId === s))).toBe(
        true,
      )
    }
    expect((await parent.get(`/api/v1/timetable/sections/${otherSection}`)).status).toBe(403)
  })

  it('a teacher reads her own class’s section; another section is refused', async () => {
    const teacher = await p.as('teacher')
    expect((await teacher.get(`/api/v1/timetable/sections/${p.sections.own}`)).status).toBe(200)
    expect((await teacher.get(`/api/v1/timetable/sections/${p.sections.other}`)).status).toBe(403)
  })
})

describe('settings and subject teachers', () => {
  it('saves valid settings (audited) and refuses ones that overlap', async () => {
    const admin = await p.as('admin')
    const next: TimetableSettingsBody = { ...structuredClone(DEFAULT_TIMETABLE_SETTINGS), workingDays: [1, 2, 3, 4, 5] }
    const ok = await write<TimetableSettingsBody>(admin, 'PUT', '/api/v1/timetable/settings', next)
    expect(ok.status, JSON.stringify(ok.body)).toBe(200)
    const read = await admin.get<SchoolTimetable>('/api/v1/timetable')
    expect(read.body.settingsSaved).toBe(true)
    expect(read.body.settings.workingDays).toEqual([1, 2, 3, 4, 5])
    const bad = structuredClone(next)
    bad.lunch.startTime = '11:00'
    const refused = await write<{ error: { code: string; message: string } }>(
      admin,
      'PUT',
      '/api/v1/timetable/settings',
      bad,
    )
    expect(refused.status).toBe(400)
    expect(refused.body.error.message).toBe('Lunch starts before period 4 ends.')
    // Back to six days for the tests below.
    expect((await write(admin, 'PUT', '/api/v1/timetable/settings', DEFAULT_TIMETABLE_SETTINGS)).status).toBe(200)
    const { rows } = await p.h.db.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_log WHERE school_id = $1 AND action = 'timetable.settings_saved'`,
      [p.h.a.id],
    )
    expect(rows[0]!.n).toBe(2)
  })

  it('maps a subject teacher, and removes the mapping with null', async () => {
    const admin = await p.as('admin')
    const set = await write(admin, 'PUT', '/api/v1/timetable/subject-teachers', {
      sectionId: p.sections.other,
      subjectId: ENG,
      teacherId: head,
    })
    expect(set.status, JSON.stringify(set.body)).toBe(200)
    let read = await admin.get<SchoolTimetable>('/api/v1/timetable')
    expect(read.body.subjectTeachers).toContainEqual({ sectionId: p.sections.other, subjectId: ENG, teacherId: head })
    expect(read.body.teachers.find((t) => t.id === head)!.subjectIds).toContain(ENG)
    await write(admin, 'PUT', '/api/v1/timetable/subject-teachers', {
      sectionId: p.sections.other,
      subjectId: ENG,
      teacherId: null,
    })
    read = await admin.get<SchoolTimetable>('/api/v1/timetable')
    expect(read.body.subjectTeachers.some((m) => m.teacherId === head)).toBe(false)
    expect(
      (
        await write(admin, 'PUT', '/api/v1/timetable/subject-teachers', {
          sectionId: p.sections.other,
          subjectId: ENG,
          teacherId: office,
        })
      ).status,
    ).toBe(409)
  })
})

describe('substitutions', () => {
  // The week now: Monday P1 is 1-A English (T-002) and 2-A Maths (T-001); Wednesday P1 1-A Maths (T-001).
  let sub: ApiSubstitution

  it('lists free teachers for a period: the teachers teaching then are left out', async () => {
    const admin = await p.as('admin')
    const free = await admin.get<FreeTeacher[]>(
      `/api/v1/timetable/free-teachers?date=${MONDAY}&period=1&subjectId=${MAT}`,
    )
    expect(free.status).toBe(200)
    expect(free.body.map((f) => f.teacherId)).toEqual([head])
    const p3 = await admin.get<FreeTeacher[]>(
      `/api/v1/timetable/free-teachers?date=${MONDAY}&period=3&subjectId=${MAT}`,
    )
    // Same subject (T-001 teaches Maths) first, then the lowest load.
    expect(p3.body.map((f) => [f.teacherId, f.sameSubject])).toEqual([
      [p.staffIds.teacher, true],
      [head, false],
      [p.staffIds.otherTeacher, false],
    ])
    expect(
      (await admin.get<FreeTeacher[]>(`/api/v1/timetable/free-teachers?date=2026-10-04&period=1&subjectId=${MAT}`))
        .body,
    ).toEqual([])
  })

  it('assigns a free teacher to cover a lesson (audited); the lesson’s teacher is recorded as away', async () => {
    const admin = await p.as('admin')
    const r = await write<ApiSubstitution>(admin, 'POST', '/api/v1/timetable/substitutions', {
      date: MONDAY,
      sectionId: p.sections.other,
      period: 1,
      substituteId: head,
    })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    sub = r.body
    expect(sub).toMatchObject({
      date: MONDAY,
      sectionId: p.sections.other,
      period: 1,
      subjectId: MAT,
      absentTeacherId: p.staffIds.teacher,
      substituteId: head,
      notified: false,
    })
    expect(sub.assignedAt).toMatch(/^\d{2}:\d{2}$/)
    const free = await admin.get<FreeTeacher[]>(
      `/api/v1/timetable/free-teachers?date=${MONDAY}&period=3&subjectId=${MAT}`,
    )
    // T-001 is away that day now, and the head's cover counts towards his load (a tie with T-002: by name).
    expect(free.body.map((f) => [f.teacherId, f.load])).toEqual([
      [head, 1],
      [p.staffIds.otherTeacher, 1],
    ])
  })

  it('refuses a busy, away or same teacher, a Sunday, a date outside the year and a period with no lesson', async () => {
    const admin = await p.as('admin')
    const post = (body: Record<string, unknown>) =>
      write<{ error: { code: string } }>(admin, 'POST', '/api/v1/timetable/substitutions', {
        date: MONDAY,
        sectionId: p.sections.own,
        period: 1,
        substituteId: head,
        ...body,
      })
    expect((await post({})).status).toBe(409) // the head already covers period 1
    expect((await post({ substituteId: p.staffIds.otherTeacher })).status).toBe(409) // it is his own lesson
    expect((await post({ substituteId: p.staffIds.teacher })).status).toBe(409) // away that day
    expect((await post({ date: '2026-10-04' })).status).toBe(400)
    expect((await post({ date: '2027-04-05' })).status).toBe(400)
    expect((await post({ period: 6 })).status).toBe(404)
    expect((await post({ substituteId: office })).status).toBe(409)
    // A real school assigns cover for today or later (only the demo school works on its fixed day in September).
    expect((await post({ date: '2026-09-28', substituteId: p.staffIds.teacher })).status).toBe(400)
  })

  it('a teacher covering a class that day can’t be marked away, nor given a lesson over that cover', async () => {
    const admin = await p.as('admin')
    // The head covers 2-A Monday P1 on MONDAY. Give him a lesson on Monday P3, then try to cover it that day.
    const put = (body: unknown) => write<{ error: { message: string } }>(admin, 'PUT', '/api/v1/timetable/cells', body)
    expect((await put({ cells: [cell(p.sections.own, 1, 3, ENG, head)], clear: [] })).status).toBe(200)
    const cover = await write<{ error: { message: string } }>(admin, 'POST', '/api/v1/timetable/substitutions', {
      date: MONDAY,
      sectionId: p.sections.own,
      period: 3,
      substituteId: p.staffIds.otherTeacher,
    })
    expect(cover.status).toBe(409)
    expect(cover.body.error.message).toMatch(/covering another class that day/)
    expect((await put({ cells: [], clear: [{ sectionId: p.sections.own, day: 1, period: 3 }] })).status).toBe(200)
    // A weekly lesson at Monday P1 for the head would double-book him on MONDAY, where he covers 2-A.
    const lesson = await put({ cells: [cell(p.sections.own, 1, 1, ENG, head)], clear: [] })
    expect(lesson.status).toBe(409)
    expect(lesson.body.error.message).toMatch(/covering a class in Mon P1/)
  })

  it('the substitute’s week shows the cover; the teacher away sees who covers her', async () => {
    const headWeek = await (
      await p.as('admin')
    ).get<TeacherTimetable>(`/api/v1/timetable/teachers/${head}?from=${MONDAY}&to=${MONDAY}`)
    expect(headWeek.body.substitutions.map((s) => s.id)).toEqual([sub.id])
    expect(headWeek.body.coverSlots).toHaveLength(1)
    expect(headWeek.body.coverSlots[0]).toMatchObject({
      sectionId: p.sections.other,
      day: 1,
      period: 1,
      teacherId: p.staffIds.teacher,
    })
    const teacher = await p.as('teacher')
    const mine = await teacher.get<TeacherTimetable>(
      `/api/v1/timetable/teachers/${p.staffIds.teacher}?from=${MONDAY}&to=${MONDAY}`,
    )
    expect(mine.body.substitutions).toEqual([sub])
    expect(mine.body.teachers.map((t) => t.id)).toContain(head)
    // Outside the range there is nothing.
    const later = await teacher.get<TeacherTimetable>(
      `/api/v1/timetable/teachers/${p.staffIds.teacher}?from=2026-10-06&to=2026-10-11`,
    )
    expect(later.body.substitutions).toEqual([])
    expect(
      (await teacher.get(`/api/v1/timetable/teachers/${p.staffIds.teacher}?from=2026-10-06&to=2026-12-31`)).status,
    ).toBe(400)
  })

  it('notifies substitutes through the message gateway, once; a replay sends nothing again', async () => {
    const admin = await p.as('admin')
    const key = p.key()
    const r = await write<NotifyResult>(admin, 'POST', '/api/v1/timetable/substitutions/notify', { date: MONDAY }, key)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body).toEqual({ periods: 1, substitutes: 1 })
    const logged = await p.h.db.pool.query<{ purpose: string; channel: string; status: string }>(
      `SELECT purpose, channel, status FROM message_log WHERE school_id = $1 AND purpose = 'substitution'`,
      [p.h.a.id],
    )
    // The school has no paid channels on: the gateway sends the WhatsApp notice to the head's email instead.
    expect(logged.rows).toEqual([{ purpose: 'substitution', channel: 'email', status: 'delivered' }])
    const replay = await write<NotifyResult>(
      admin,
      'POST',
      '/api/v1/timetable/substitutions/notify',
      { date: MONDAY },
      key,
    )
    expect(replay.headers.get('idempotent-replayed')).toBe('true')
    expect(replay.body).toEqual(r.body)
    const again = await write<NotifyResult>(admin, 'POST', '/api/v1/timetable/substitutions/notify', { date: MONDAY })
    expect(again.body).toEqual({ periods: 0, substitutes: 0 })
    const count = await p.h.db.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM message_log WHERE school_id = $1 AND purpose = 'substitution'`,
      [p.h.a.id],
    )
    expect(count.rows[0]!.n).toBe(1)
    const list = await admin.get<ApiSubstitution[]>(`/api/v1/timetable/substitutions?date=${MONDAY}`)
    expect(list.body.map((s) => s.notified)).toEqual([true])
  })

  it('removes a substitution (audited); a second delete is 404', async () => {
    const admin = await p.as('admin')
    expect((await write(admin, 'DELETE', `/api/v1/timetable/substitutions/${sub.id}`)).status).toBe(200)
    expect((await admin.get<ApiSubstitution[]>(`/api/v1/timetable/substitutions?date=${MONDAY}`)).body).toEqual([])
    expect((await write(admin, 'DELETE', `/api/v1/timetable/substitutions/${sub.id}`)).status).toBe(404)
    const { rows } = await p.h.db.pool.query<{ action: string }>(
      `SELECT action FROM audit_log WHERE school_id = $1 AND entity_type = 'substitution' ORDER BY occurred_at`,
      [p.h.a.id],
    )
    expect(rows.map((r) => r.action)).toEqual(['substitution.assigned', 'substitution.removed'])
  })
})

describe('school B never reaches school A’s timetable', () => {
  let subA: ApiSubstitution

  beforeAll(async () => {
    const admin = await p.as('admin')
    const r = await write<ApiSubstitution>(admin, 'POST', '/api/v1/timetable/substitutions', {
      date: MONDAY,
      sectionId: p.sections.other,
      period: 1,
      substituteId: head,
    })
    expect(r.status, JSON.stringify(r.body)).toBe(201)
    subA = r.body
  })

  it('reads nothing of A and writes nothing into A', async () => {
    const adminB = await p.as('adminB')
    const week = await adminB.get<SchoolTimetable>(`/api/v1/timetable?from=${MONDAY}&to=${MONDAY}`)
    expect(week.status).toBe(200)
    expect(week.body.slots).toEqual([])
    expect(week.body.substitutions).toEqual([])
    expect(week.body.sections.some((s) => s.id === p.sections.own)).toBe(false)
    expect((await adminB.get(`/api/v1/timetable/sections/${p.sections.own}`)).status).toBe(404)
    expect((await adminB.get(`/api/v1/timetable/teachers/${p.staffIds.teacher}`)).status).toBe(404)
    expect((await adminB.get<ApiSubstitution[]>(`/api/v1/timetable/substitutions?date=${MONDAY}`)).body).toEqual([])
    const before = await slotCount()
    expect(
      (
        await write(adminB, 'PUT', '/api/v1/timetable/cells', {
          cells: [cell(p.sections.own, 5, 1, MAT, p.staffIds.teacher)],
          clear: [],
        })
      ).status,
    ).toBe(404)
    expect(
      (
        await write(adminB, 'PUT', '/api/v1/timetable/cells', {
          cells: [],
          clear: [{ sectionId: p.sections.own, day: 1, period: 1 }],
        })
      ).status,
    ).toBe(404)
    expect(await slotCount()).toBe(before)
    expect(
      (
        await write(adminB, 'PUT', '/api/v1/timetable/subject-teachers', {
          sectionId: p.sections.own,
          subjectId: MAT,
          teacherId: null,
        })
      ).status,
    ).toBe(404)
    expect(
      (
        await write(adminB, 'POST', '/api/v1/timetable/substitutions', {
          date: MONDAY,
          sectionId: p.sections.own,
          period: 1,
          substituteId: head,
        })
      ).status,
    ).toBe(404)
    expect((await write(adminB, 'DELETE', `/api/v1/timetable/substitutions/${subA.id}`)).status).toBe(404)
    expect(
      (await write<NotifyResult>(adminB, 'POST', '/api/v1/timetable/substitutions/notify', { date: MONDAY })).body,
    ).toEqual({
      periods: 0,
      substitutes: 0,
    })
    const stillThere = await (
      await p.as('admin')
    ).get<ApiSubstitution[]>(`/api/v1/timetable/substitutions?date=${MONDAY}`)
    expect(stillThere.body.map((s) => [s.id, s.notified])).toEqual([[subA.id, false]])
    const freeB = await adminB.get<FreeTeacher[]>(
      `/api/v1/timetable/free-teachers?date=${MONDAY}&period=1&subjectId=${MAT}`,
    )
    expect(freeB.status).toBe(200)
    const aStaff = [head, office, p.staffIds.teacher, p.staffIds.otherTeacher]
    expect(freeB.body.some((f) => aStaff.includes(f.teacherId) || f.sameSubject)).toBe(false)
  })
})
