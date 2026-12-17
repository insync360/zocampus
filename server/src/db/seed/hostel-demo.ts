// Local sample data for the Hostel module (Hostel Task 13): two buildings with their floors, rooms and beds, a hostel
// fee category each, about 70 boarders from the demo school's own students (boys in Block A, girls in Block B), a
// warden for Block A, and last night's roll call. A developer's machine only (seed-cli gates it like the usage demo).
//
// Everything has a fixed id (seedId), so a re-seed updates the same rows. The stays are written as the day-one boarders
// upload writes them (source 'upload', charged = false), so the seed writes no ledger entries: money in the demo
// accounts stays as the mock has it. No notices are written (nothing here calls the notify path). The warden is one of
// the demo school's staff, with the made-up phone and email the demo seed gave them.
import { sql } from 'drizzle-orm'
import type { SchoolRole } from '@shared/auth'
import { nightOf } from '@shared/hostel-rollcall'
import { shiftDay } from '@shared/usage'
import { PasswordHasher } from '../../auth/password'
import {
  hostelAllotments,
  hostelBeds,
  hostelBuildings,
  hostelFeeCategories,
  hostelFloors,
  hostelRollcallMarks,
  hostelRollcalls,
  hostelRooms,
  hostelWardens,
} from '../hostel-schema'
import type { Database } from '../pool'
import { withSchool } from '../school-scope'
import {
  bedLabel,
  HOSTEL_DEMO_BUILDINGS,
  NOT_BOARDERS,
  ROLLCALL_ABSENT_AT,
  ROLLCALL_AWAY_AT,
  ROLLCALL_AWAY_NOTE,
  STAY_FROM,
  WARDEN,
} from './hostel-demo-data'
import { seedId } from './ids'
import { seedSchoolUsers } from './users'

export interface HostelDemoResult {
  buildings: number
  beds: number
  boarders: number
  [key: string]: number
}

/**
 * Writes the hostel sample into a school (the demo school) and turns its Hostel module on. Safe to re-run: the same ids,
 * so the same rows (an allotment or a submitted roll call is never changed once written). `staffPassword` sets the
 * warden's password (local sign-in); without it the account has none.
 */
export async function seedHostelDemo(
  app: Database,
  opts: { schoolId: string; now: Date; hasher?: PasswordHasher; staffPassword?: string },
): Promise<HostelDemoResult> {
  const { schoolId, now } = opts
  const id = (...parts: string[]) => seedId(schoolId, `hostel-demo:${parts.join(':')}`)
  const last = shiftDay(nightOf(now), -1)

  // The warden's account: role 'warden' on the demo school's staff record.
  const warden = await withSchool(app, schoolId, async ({ tx }) => {
    const { rows } = await tx.execute<{ id: string; name: string; phone: string | null; email: string | null }>(
      sql`SELECT id, name, phone, email FROM staff WHERE name = ${WARDEN.staffName}`,
    )
    if (!rows[0]) throw new Error(`hostel demo: staff ${WARDEN.staffName} is missing (load the demo school first)`)
    return rows[0]
  })
  const roles: SchoolRole[] = ['warden']
  const {
    userIds: [wardenUserId],
  } = await seedSchoolUsers(
    app,
    schoolId,
    [
      {
        name: warden.name,
        phone: warden.phone,
        email: warden.email,
        roles,
        staffId: warden.id,
        ...(opts.staffPassword ? { password: opts.staffPassword } : {}),
      },
    ],
    { hasher: opts.hasher ?? new PasswordHasher(), now },
  )

  return withSchool(app, schoolId, async ({ tx }) => {
    // The module is off by default: switch it on (merged into the school's own switches, as Settings → Modules does).
    await tx.execute(sql`
      UPDATE schools SET settings = jsonb_set(settings, '{modules}',
                                              coalesce(settings -> 'modules', '{}'::jsonb) || '{"hos": true}'::jsonb, true)
       WHERE id = ${schoolId}`)

    const year = (
      await tx.execute<{ id: string }>(
        sql`SELECT id FROM academic_years WHERE school_id = ${schoolId} ORDER BY is_current DESC, starts_on DESC LIMIT 1`,
      )
    ).rows[0]
    if (!year) throw new Error('hostel demo: the school has no academic year')

    // Layout: buildings → floors → rooms → beds, and one fee category per building named by its rooms.
    const bedsByBuilding = new Map<string, string[]>()
    let bedCount = 0
    for (const [bi, b] of HOSTEL_DEMO_BUILDINGS.entries()) {
      const buildingId = id('building', b.key)
      const categoryId = id('category', b.key)
      await tx
        .insert(hostelBuildings)
        .values({
          id: buildingId,
          schoolId,
          name: b.name,
          gender: b.gender,
          position: bi,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: hostelBuildings.id,
          set: { name: b.name, gender: b.gender, position: bi, active: true, updatedAt: now },
        })
      await tx
        .insert(hostelFeeCategories)
        .values({
          id: categoryId,
          schoolId,
          academicYearId: year.id,
          name: b.category.name,
          amountPaise: b.category.amountPaise,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: hostelFeeCategories.id,
          set: { name: b.category.name, amountPaise: b.category.amountPaise, updatedAt: now },
        })
      const beds: string[] = []
      for (const [fi, f] of b.floors.entries()) {
        const floorId = id('floor', b.key, f.key)
        await tx
          .insert(hostelFloors)
          .values({ id: floorId, schoolId, buildingId, name: f.name, position: fi })
          .onConflictDoUpdate({ target: hostelFloors.id, set: { name: f.name, position: fi, retiredAt: null } })
        for (const r of f.rooms) {
          const roomId = id('room', b.key, f.key, r.number)
          await tx
            .insert(hostelRooms)
            .values({
              id: roomId,
              schoolId,
              floorId,
              number: r.number,
              kind: 'bedroom',
              feeCategoryId: categoryId,
              status: 'in_use',
            })
            .onConflictDoUpdate({
              target: hostelRooms.id,
              set: { number: r.number, kind: 'bedroom', feeCategoryId: categoryId, status: 'in_use', retiredAt: null },
            })
          for (let i = 0; i < r.beds; i++) {
            const label = bedLabel(i)
            const bedId = id('bed', b.key, f.key, r.number, label)
            await tx
              .insert(hostelBeds)
              .values({ id: bedId, schoolId, roomId, label, status: 'in_use', position: i })
              .onConflictDoUpdate({
                target: hostelBeds.id,
                set: { label, status: 'in_use', position: i, retiredAt: null },
              })
            beds.push(bedId)
            bedCount++
          }
        }
      }
      bedsByBuilding.set(b.key, beds)
    }

    // The warden of Block A (a re-seed finds the row there).
    await tx
      .insert(hostelWardens)
      .values({ schoolId, buildingId: id('building', WARDEN.building), staffId: warden.id, createdAt: now })
      .onConflictDoNothing()

    // Boarders: the first N students of the building's gender by admission number, one bed each in layout order, as
    // the day-one upload would have placed them (source 'upload', charged = false: no ledger entry).
    const boardersOf = new Map<string, string[]>()
    let boarders = 0
    for (const b of HOSTEL_DEMO_BUILDINGS) {
      const gender = b.gender === 'boys' ? 'M' : 'F'
      const { rows: students } = await tx.execute<{ id: string }>(sql`
        SELECT id FROM students
         WHERE school_id = ${schoolId} AND status = 'active' AND gender = ${gender}
           AND admission_no <> ALL(${sql.param([...NOT_BOARDERS])}::text[])
         ORDER BY admission_no, id LIMIT ${b.boarders}`)
      const beds = bedsByBuilding.get(b.key)!
      if (students.length > beds.length) throw new Error(`hostel demo: ${b.name} has fewer beds than boarders`)
      boardersOf.set(
        b.key,
        students.map((s) => s.id),
      )
      for (const [i, s] of students.entries()) {
        await tx
          .insert(hostelAllotments)
          .values({
            id: id('allotment', s.id),
            schoolId,
            studentId: s.id,
            bedId: beds[i]!,
            fromDate: STAY_FROM,
            source: 'upload',
            charged: false,
            createdAt: now,
          })
          .onConflictDoNothing()
        boarders++
      }
    }

    // Last night's roll call at Block A: submitted by the warden, two absent, one away with permission, the rest present.
    const buildingId = id('building', WARDEN.building)
    const rollcallId = id('rollcall', WARDEN.building, last)
    const markedAt = new Date(`${last}T16:30:00Z`) // 10 pm IST
    await tx
      .insert(hostelRollcalls)
      .values({
        id: rollcallId,
        schoolId,
        buildingId,
        night: last,
        status: 'submitted',
        submittedBy: wardenUserId,
        submittedByName: warden.name,
        submittedAt: markedAt,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing()
    const students = boardersOf.get(WARDEN.building)!
    await tx
      .insert(hostelRollcallMarks)
      .values(
        students.map((studentId, i) => {
          const away = i === ROLLCALL_AWAY_AT
          const absent = ROLLCALL_ABSENT_AT.includes(i)
          return {
            schoolId,
            rollcallId,
            studentId,
            mark: away ? ('away_permitted' as const) : absent ? ('absent' as const) : ('present' as const),
            note: away ? ROLLCALL_AWAY_NOTE : null,
            markedBy: wardenUserId,
            markedAt,
          }
        }),
      )
      .onConflictDoNothing()
    return { buildings: HOSTEL_DEMO_BUILDINGS.length, beds: bedCount, boarders }
  })
}
