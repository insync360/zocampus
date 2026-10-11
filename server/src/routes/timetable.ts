// The timetable and substitutions (Prompt 12; PRD ATT-7). The contract is shared/timetable.ts.
//
//   GET    /timetable                          academics.view (whole school)  SchoolTimetable: the console's week
//   GET    /timetable/sections/:id             academics.view + scope         SectionTimetable (a parent: own child's)
//   GET    /timetable/me                       academics.view (own record)    TeacherTimetable: the signed-in teacher's
//   GET    /timetable/teachers/:id             academics.view + scope         TeacherTimetable (a teacher: her own)
//   GET    /timetable/substitutions?date=      academics.view (whole school)  ApiSubstitution[]
//   GET    /timetable/free-teachers            academics.view (whole school)  FreeTeacher[] for a date and period
//   PUT    /timetable/cells                    timetable.edit                 CellsSaved; a clash is 409 timetable_clash
//   PUT    /timetable/subject-teachers         timetable.edit                 ApiSubjectTeacher (teacherId null removes)
//   PUT    /timetable/settings                 timetable.edit                 TimetableSettingsBody
//   POST   /timetable/substitutions            timetable.edit                 201 ApiSubstitution
//   DELETE /timetable/substitutions/:id        timetable.edit                 { id }
//   POST   /timetable/substitutions/notify     timetable.edit                 NotifyResult; messages via the gateway
//
// Writes are one transaction each with the idempotency record and the audit entry. timetable.edit is the office's
// admin's and also needs the school's Academics edit, so teachers, who edit Academics for their own
// classes, never change the timetable. "Notify teachers" marks the substitutions sent in the transaction and then
// hands one message per substitute to the message gateway (src/messaging), which applies the school's channels, cap
// and UAT whitelist and logs each send.
import { Hono, type Context } from 'hono'
import { sql } from 'drizzle-orm'
import {
  addDaysIso,
  daysBetween,
  freeTeachers,
  weekdayOf,
  MAX_RANGE_DAYS,
  type ApiSubstitution,
  type CellsSaved,
  type NotifyResult,
  type SchoolTimetable,
  type SectionTimetable,
  type TeacherTimetable,
  type TimetableTeacher,
} from '@shared/timetable'
import type { OutboundMessage } from '../messaging'
import { audit, auditContextOf } from '../audit/audit'
import { principalOf } from '../auth/principal'
import { findUserById } from '../auth/users'
import type { SchoolScope } from '../db/school-scope'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { AppError } from '../lib/errors'
import { hrActor, hrToday, lockCalendarForChange } from '../hr/common'
import { recountLeave, staffOnFullDayLeave } from '../hr/leave'
import { uuidArray } from '../people/common'
import { byId } from './people-schemas'
import { readSchool } from './students'
import {
  cellsBody,
  freeTeachersQuery,
  newSubstitutionBody,
  notifyBody,
  rangeQuery,
  settingsBody,
  subjectTeacherBody,
  substitutionsQuery,
} from './timetable-schemas'
import {
  bellsFor,
  readSections,
  readSettings,
  readSlots,
  readSubjects,
  readSubjectTeachers,
  readSubstitution,
  readSubstitutions,
  readTeachers,
  readWeek,
  requireSection,
  requireYear,
} from '../timetable/read'
import {
  assignSubstitute,
  cellName,
  cellsForAudit,
  markNotified,
  refusePastDate,
  removeSubstitute,
  saveCells,
  saveSettings,
  setSubjectTeacher,
  type CoverToSend,
} from '../timetable/writes'

/** The substitutions window a read covers: `from` (default today, IST) to `to` (default six weeks on). */
function rangeOf(c: Context<AppEnv>, q: { from?: string; to?: string }): { from: string; to: string } {
  const from = q.from ?? c.var.deps.clock.todayIST()
  const to = q.to ?? addDaysIso(from, 41)
  const span = daysBetween(from, to)
  if (span < 0) throw new AppError('bad_request', '`to` must not be before `from`.')
  if (span > MAX_RANGE_DAYS) throw new AppError('bad_request', `Ask for at most ${MAX_RANGE_DAYS} days at a time.`)
  return { from, to }
}

const ids = (list: readonly (string | null | undefined)[]) => [...new Set(list.filter((x): x is string => Boolean(x)))]

/** One message per substitute: WhatsApp to their phone (the gateway falls back to email or suppresses), else email. */
function coverMessages(people: readonly CoverToSend[], date: string, schoolName: string): OutboundMessage[] {
  const day = cellName({ day: weekdayOf(date), period: 0 }).split(' ')[0]
  const out: OutboundMessage[] = []
  for (const p of people) {
    const to = p.phone ?? p.email
    if (!to) continue
    out.push({
      channel: p.phone ? 'whatsapp' : 'email',
      to,
      recipient: { phone: p.phone, email: p.email },
      purpose: 'substitution',
      text: `${schoolName}: you are covering on ${day} ${date}: ${p.lines.join('; ')}.`,
      schoolName,
    })
  }
  return out
}

export function timetableRoutes() {
  const r = new Hono<AppEnv>()

  r.get(
    '/timetable',
    permission('academics.view', { scope: 'school-only' }),
    validate('query', rangeQuery),
    async (c) => {
      const { from, to } = rangeOf(c, c.req.valid('query'))
      const body = await readSchool(c, async (scope): Promise<SchoolTimetable> => {
        const year = await requireYear(scope)
        const { settings, saved } = await readSettings(scope, year.id)
        const bells = await bellsFor(scope, year.id)
        return {
          settings,
          settingsSaved: saved,
          bells,
          sections: await readSections(scope, year.id),
          subjects: await readSubjects(scope),
          teachers: await readTeachers(scope, year.id),
          slots: await readSlots(scope, year.id, bells),
          subjectTeachers: await readSubjectTeachers(scope, year.id),
          substitutions: await readSubstitutions(scope, from, to),
        }
      })
      return c.json(body)
    },
  )

  r.get(
    '/timetable/sections/:id',
    permission('academics.view'),
    validate('param', byId),
    validate('query', rangeQuery),
    async (c) => {
      const { id } = c.req.valid('param')
      const range = rangeOf(c, c.req.valid('query'))
      const principal = await principalOf(c)
      const body = await readSchool(c, async (scope): Promise<SectionTimetable> => {
        // Scope before anything is read: a parent reaches the section through a child enrolled in it, a teacher
        // through her own sections; others are refused whether or not the section exists.
        const studentId = principal.scope === 'own_children' ? await childIn(scope, id, principal.childIds) : null
        await authorize(c, 'academics.view', { sectionId: id, studentId })
        const year = await requireYear(scope)
        const section = await requireSection(scope, year.id, id)
        const bells = await bellsFor(scope, year.id)
        const slots = await readSlots(scope, year.id, bells, sql`t.section_id = ${id}`)
        // Cover arrangements are the staff's business: a parent sees the week, not who is covering whom.
        // A parent sees the names on the week, not where else each teacher teaches.
        const forViewer = (list: TimetableTeacher[]): TimetableTeacher[] =>
          principal.scope === 'own_children'
            ? list.map((t) => ({
                ...t,
                designation: null,
                subjectIds: t.subjectIds.filter((s) => slots.some((l) => l.teacherId === t.id && l.subjectId === s)),
              }))
            : list
        const substitutions =
          principal.scope === 'own_children'
            ? []
            : await readSubstitutions(scope, range.from, range.to, sql`section_id = ${id}`)
        return {
          section,
          bells,
          subjects: await readSubjects(scope),
          teachers: forViewer(
            await readTeachers(
              scope,
              year.id,
              ids([
                ...slots.map((s) => s.teacherId),
                ...substitutions.flatMap((s) => [s.substituteId, s.absentTeacherId]),
              ]),
            ),
          ),
          slots,
          substitutions,
        }
      })
      return c.json(body)
    },
  )

  r.get('/timetable/me', permission('academics.view'), validate('query', rangeQuery), async (c) => {
    const range = rangeOf(c, c.req.valid('query'))
    const principal = await principalOf(c)
    // The signed-in teacher's own week (the app knows its people by their own ids, not the API's).
    await authorize(c, 'academics.view', { staffId: principal.staffId })
    if (!principal.staffId) throw new AppError('not_found', 'You have no staff record at this school.')
    return c.json(await readSchool(c, (scope) => teacherWeek(scope, principal.staffId!, range)))
  })

  r.get(
    '/timetable/teachers/:id',
    permission('academics.view'),
    validate('param', byId),
    validate('query', rangeQuery),
    async (c) => {
      const { id } = c.req.valid('param')
      const range = rangeOf(c, c.req.valid('query'))
      // Scope first: a teacher sees only her own week, and learns nothing about another id.
      await authorize(c, 'academics.view', { staffId: id })
      return c.json(await readSchool(c, (scope) => teacherWeek(scope, id, range)))
    },
  )

  r.get(
    '/timetable/substitutions',
    permission('academics.view', { scope: 'school-only' }),
    validate('query', substitutionsQuery),
    async (c) => {
      const { date } = c.req.valid('query')
      return c.json(await readSchool(c, (scope) => readSubstitutions(scope, date, date)))
    },
  )

  r.get(
    '/timetable/free-teachers',
    permission('academics.view', { scope: 'school-only' }),
    validate('query', freeTeachersQuery),
    async (c) => {
      const { date, period, subjectId } = c.req.valid('query')
      const day = weekdayOf(date)
      if (day === 0) return c.json([])
      const body = await readSchool(c, async (scope) => {
        const year = await requireYear(scope)
        return freeTeachers({
          teachers: await readTeachers(scope, year.id),
          week: await readWeek(scope, year.id),
          subjectTeachers: await readSubjectTeachers(scope, year.id),
          substitutions: await readSubstitutions(scope, date, date),
          day,
          period,
          subjectId,
          // Prompt 28: a teacher on approved leave for the whole day can't cover.
          away: await staffOnFullDayLeave(scope, date),
        })
      })
      return c.json(body)
    },
  )

  r.put(
    '/timetable/cells',
    permission('timetable.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', cellsBody),
    async (c) => {
      const input = c.req.valid('json')
      const body = await withSchoolFor(c, async (scope) => {
        const year = await requireYear(scope)
        const saved = await saveCells(scope, year, input, c.var.deps.clock.todayIST())
        for (const sectionId of saved.sectionIds) {
          await audit(
            scope,
            auditContextOf(c),
            'timetable.cells_saved',
            { type: 'timetable_section', id: sectionId },
            cellsForAudit(saved.before, sectionId),
            cellsForAudit(saved.after, sectionId),
          )
        }
        const bells = await bellsFor(scope, year.id)
        const result: CellsSaved = {
          sectionIds: saved.sectionIds,
          slots: await readSlots(scope, year.id, bells, sql`t.section_id = ANY(${uuidArray(saved.sectionIds)})`),
        }
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(body)
    },
  )

  r.put(
    '/timetable/subject-teachers',
    permission('timetable.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', subjectTeacherBody),
    async (c) => {
      const input = c.req.valid('json')
      const body = await withSchoolFor(c, async (scope) => {
        const year = await requireYear(scope)
        const { before, after } = await setSubjectTeacher(scope, year, input)
        await audit(
          scope,
          auditContextOf(c),
          'timetable.subject_teacher_set',
          { type: 'subject_teacher', key: `${input.sectionId}.${input.subjectId}` },
          { teacherId: before },
          { teacherId: after?.teacherId ?? null },
        )
        const result = { sectionId: input.sectionId, subjectId: input.subjectId, teacherId: after?.teacherId ?? null }
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(body)
    },
  )

  r.put(
    '/timetable/settings',
    permission('timetable.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', settingsBody),
    async (c) => {
      const input = c.req.valid('json')
      const userId = auditContextOf(c).actorId
      const accountName = (await findUserById(c.var.deps.db, userId))?.name ?? ''
      const body = await withSchoolFor(c, async (scope) => {
        const year = await requireYear(scope)
        // Prompt 28: the working weekdays are what staff leave is counted on, so they change under the calendar's
        // lock (no day count is made meanwhile) and the year's leave is counted again in this transaction.
        await lockCalendarForChange(scope)
        const { before, after } = await saveSettings(scope, year, input, userId)
        const daysChanged = before.workingDays.join() !== after.workingDays.join()
        const today = await hrToday(scope, c.var.deps.clock)
        const recount = daysChanged
          ? await recountLeave(
              scope,
              c.var.deps.clock,
              // From the school's day on: the settings have no date of their own, so leave already taken stays as it
              // was taken and debited (a past Saturday that was worked stays a day of leave).
              { from: today, to: year.endsOn },
              await hrActor(scope, userId, accountName),
              { reason: 'The working days changed', keepBefore: today },
            )
          : { changed: 0, overdrawn: 0 }
        await audit(
          scope,
          auditContextOf(c),
          'timetable.settings_saved',
          { type: 'timetable_settings', key: year.label },
          { ...before },
          {
            ...after,
            ...(recount.changed ? { leaveRecounted: recount.changed } : {}),
            ...(recount.overdrawn ? { leaveOverdrawn: recount.overdrawn } : {}),
          },
        )
        await completeIdempotentIn(c, scope.tx, 200, after)
        return after
      })
      return c.json(body)
    },
  )

  r.post(
    '/timetable/substitutions',
    permission('timetable.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', newSubstitutionBody),
    async (c) => {
      const input = c.req.valid('json')
      const ctx = auditContextOf(c)
      const body = await withSchoolFor(c, async (scope) => {
        const year = await requireYear(scope)
        const done = await assignSubstitute(scope, year, input, { clock: c.var.deps.clock, userId: ctx.actorId })
        await audit(
          scope,
          ctx,
          'substitution.assigned',
          { type: 'substitution', id: done.id },
          done.replaced ? { substituteId: done.replaced } : null,
          { ...input, subjectId: done.subjectId, absentTeacherId: done.absentTeacherId },
        )
        const row = (await readSubstitution(scope, done.id))!
        await completeIdempotentIn(c, scope.tx, 201, row)
        return row
      })
      return c.json(body, 201)
    },
  )

  r.post(
    '/timetable/substitutions/notify',
    permission('timetable.edit', { scope: 'school-only' }),
    idempotent(),
    validate('json', notifyBody),
    async (c) => {
      const { date } = c.req.valid('json')
      const { clock, messaging } = c.var.deps
      const sent = await withSchoolFor(c, async (scope) => {
        await refusePastDate(scope, date, clock)
        const marked = await markNotified(scope, date, clock.now())
        const result: NotifyResult = { periods: marked.periods, substitutes: marked.people.length }
        if (marked.periods) {
          await audit(scope, auditContextOf(c), 'substitution.notified', { type: 'substitutions', key: date }, null, {
            date,
            ...result,
          })
        }
        await completeIdempotentIn(c, scope.tx, 200, result)
        return { result, people: marked.people, schoolName: await schoolNameOf(scope) }
      })
      // After the commit: the gateway decides what is delivered or suppressed and logs every message. A failure here
      // never undoes the marks (they say the office sent it); it is logged and reported.
      const messages = coverMessages(sent.people, date, sent.schoolName)
      if (messages.length) {
        try {
          await messaging.gateway.dispatch(messages, { scope: { schools: [signedInSchool(c)] } })
        } catch (error) {
          c.var.log.error({ err: error }, 'substitution notices could not be handed to the message gateway')
          c.var.deps.reporter.capture(error, { request_id: c.var.requestId })
        }
      }
      return c.json(sent.result)
    },
  )

  r.delete(
    '/timetable/substitutions/:id',
    permission('timetable.edit', { scope: 'school-only' }),
    idempotent(),
    validate('param', byId),
    async (c) => {
      const { id } = c.req.valid('param')
      const body = await withSchoolFor(c, async (scope) => {
        const before: ApiSubstitution | null = await readSubstitution(scope, id)
        const removed = await removeSubstitute(scope, id)
        await audit(
          scope,
          auditContextOf(c),
          'substitution.removed',
          { type: 'substitution', id },
          {
            date: removed.date,
            sectionId: removed.sectionId,
            period: removed.period,
            substituteId: removed.substituteId,
            absentTeacherId: before?.absentTeacherId ?? null,
          },
          null,
        )
        const result = { id }
        await completeIdempotentIn(c, scope.tx, 200, result)
        return result
      })
      return c.json(body)
    },
  )

  return r
}

/** A teacher's week: her lessons, the cover she gives or gets in the range, and the lessons she covers. */
async function teacherWeek(
  scope: SchoolScope,
  id: string,
  range: { from: string; to: string },
): Promise<TeacherTimetable> {
  const year = await requireYear(scope)
  const [me] = await readTeachers(scope, year.id, [id])
  if (!me) throw new AppError('not_found', 'No such staff member.')
  const bells = await bellsFor(scope, year.id)
  const slots = await readSlots(scope, year.id, bells, sql`t.teacher_id = ${id}`)
  const substitutions = await readSubstitutions(
    scope,
    range.from,
    range.to,
    sql`(substitute_id = ${id} OR absent_teacher_id = ${id})`,
  )
  const covering = substitutions.filter((s) => s.substituteId === id)
  const coverSlots = covering.length
    ? await readSlots(
        scope,
        year.id,
        bells,
        sql`(t.section_id, t.day, t.period) IN (${sql.join(
          covering.map((s) => sql`(${s.sectionId}::uuid, ${weekdayOf(s.date)}::smallint, ${s.period}::smallint)`),
          sql`, `,
        )})`,
      )
    : []
  return {
    teacherId: id,
    bells,
    sections: await readSections(scope, year.id, ids([...slots, ...coverSlots].map((s) => s.sectionId))),
    subjects: await readSubjects(scope),
    teachers: await readTeachers(
      scope,
      year.id,
      ids([
        id,
        ...coverSlots.map((s) => s.teacherId),
        ...substitutions.flatMap((s) => [s.substituteId, s.absentTeacherId]),
      ]),
    ),
    slots,
    coverSlots,
    substitutions,
  }
}

function signedInSchool(c: Context<AppEnv>): string {
  const session = c.var.session
  if (!session) throw new AppError('unauthorized', 'Sign in to continue.')
  return session.schoolId
}

async function schoolNameOf({ tx }: SchoolScope): Promise<string> {
  const { rows } = await tx.execute<{ name: string }>(sql`SELECT name FROM schools`)
  return rows[0]?.name ?? 'School'
}

/** One of the parent's children with an active enrolment in the section this year, or null. */
async function childIn({ tx }: SchoolScope, sectionId: string, childIds: readonly string[]): Promise<string | null> {
  if (!childIds.length) return null
  const { rows } = await tx.execute<{ student_id: string }>(sql`
    SELECT e.student_id FROM enrolments e
      JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.id = (SELECT app_year_id())
     WHERE e.section_id = ${sectionId} AND e.status = 'active' AND e.student_id = ANY(${uuidArray(childIds)})
     LIMIT 1`)
  return rows[0]?.student_id ?? null
}
