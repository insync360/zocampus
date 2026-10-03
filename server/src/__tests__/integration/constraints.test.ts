// Constraint behaviour of the core schema, the append-only audit log, object ownership, foreign-key indexes, role
// attributes, and the Drizzle definitions against the real tables.
import { getTableColumns, getTableName } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase } from '../../db/pool'
import { schema } from '../../db/schema'
import { createPlatformDatabase } from '../../db/school-scope'
import { loadSchool } from '../../db/seed/load'
import { seedId } from '../../db/seed/ids'
import { syntheticSchool } from '../../db/seed/synthetic'
import { uuidv7 } from '../../lib/uuid'
import { pgCode } from './leak/leak-checks'
import { createTestSchema, type TestDatabase } from './test-db'

let db: TestDatabase
let schoolA: string
const idA = (kind: string, key: string) => seedId('con-a', `${kind}:${key}`)
const idB = (kind: string, key: string) => seedId('con-b', `${kind}:${key}`)

/** Runs SQL as the superuser (RLS bypassed): the constraints must hold even then. Resolves to the SQLSTATE or 'ok'. */
async function outcome(text: string, values: readonly unknown[] = []): Promise<string> {
  try {
    await db.pool.query(text, [...values])
    return 'ok'
  } catch (error) {
    return pgCode(error)
  }
}

/** Runs SQL as app_user with app.school_id = school A. */
async function asSchoolA(text: string, values: unknown[] = []): Promise<string> {
  const client = await db.appPool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`SELECT set_config('app.school_id', $1, true)`, [schoolA])
    await client.query(text, values)
    await client.query('COMMIT')
    return 'ok'
  } catch (error) {
    await client.query('ROLLBACK')
    return pgCode(error)
  } finally {
    client.release()
  }
}

beforeAll(async () => {
  db = await createTestSchema()
  const app = createDatabase(db.appPool)
  const platform = createPlatformDatabase(db.platformPool)
  schoolA = (await loadSchool(app, platform, syntheticSchool({ key: 'con-a', name: 'Constraint A', students: 4 })))
    .schoolId
  await loadSchool(app, platform, syntheticSchool({ key: 'con-b', name: 'Constraint B', students: 4 }))
}, 60_000)

afterAll(async () => {
  await db?.drop()
}, 30_000)

const enrol = (id: string, school: string, student: string, year: string, section: string, roll: number | null) =>
  [
    `INSERT INTO enrolments (id, school_id, student_id, academic_year_id, section_id, roll_no, starts_on)
   VALUES ($1, $2, $3, $4, $5, $6, '2026-04-01')`,
    [id, school, student, year, section, roll],
  ] as const

describe('composite foreign keys', () => {
  it("stop a row from pointing at another school's row, even for a superuser", async () => {
    const student = await outcome(
      ...enrol(
        uuidv7(),
        schoolA,
        idB('student', 'stu-1'),
        idA('year', '2026-27'),
        idA('section', '2026-27:sec-1a'),
        30,
      ),
    )
    // A closed (history) row, so the one-active-enrolment rule isn't what stops it.
    const section = await outcome(
      `INSERT INTO enrolments (id, school_id, student_id, academic_year_id, section_id, status, starts_on, ends_on)
       VALUES ($1, $2, $3, $4, $5, 'completed', '2026-04-01', '2026-04-30')`,
      [uuidv7(), schoolA, idA('student', 'stu-1'), idA('year', '2026-27'), idB('section', '2026-27:sec-1a')],
    )
    const teacher = await outcome(`UPDATE sections SET class_teacher_id = $1 WHERE id = $2`, [
      idB('staff', 'stf-t1'),
      idA('section', '2026-27:sec-1a'),
    ])
    const link = await outcome(
      `INSERT INTO student_guardians (school_id, student_id, guardian_id, relation) VALUES ($1, $2, $3, 'father')`,
      [schoolA, idA('student', 'stu-1'), idB('guardian', 'gdn-1-f')],
    )
    expect({ student, section, teacher, link }).toEqual({
      student: '23503',
      section: '23503',
      teacher: '23503',
      link: '23503',
    })
  })

  it("and as app_user, school A can't link to school B's guardian by id", async () => {
    expect(
      await asSchoolA(
        `INSERT INTO student_guardians (school_id, student_id, guardian_id, relation) VALUES ($1, $2, $3, 'father')`,
        [schoolA, idA('student', 'stu-1'), idB('guardian', 'gdn-1-f')],
      ),
    ).toBe('23503')
  })
})

describe('enrolments', () => {
  it('allow one active enrolment per student per year, keep history, and keep rolls unique in a section', async () => {
    const year = idA('year', '2026-27')
    const student = idA('student', 'stu-1') // already enrolled in sec-1a by the seed
    const current = idA('enrolment', 'stu-1:2026-27')
    expect(await outcome(...enrol(uuidv7(), schoolA, student, year, idA('section', '2026-27:sec-2a'), 50))).toBe(
      '23505',
    )

    // A move: close the current row, then open a new one. Both rows stay.
    expect(
      await outcome(`UPDATE enrolments SET status = 'transferred', ends_on = '2026-09-30' WHERE id = $1`, [current]),
    ).toBe('ok')
    expect(await outcome(...enrol(uuidv7(), schoolA, student, year, idA('section', '2026-27:sec-2a'), 50))).toBe('ok')
    const { rows } = await db.pool.query(`SELECT status FROM enrolments WHERE student_id = $1 ORDER BY status`, [
      student,
    ])
    expect(rows.map((r) => r.status)).toEqual(['active', 'transferred'])

    // Roll 50 in 2-A is taken now; stu-3 (also in sec-1a) can't have it.
    const other = idA('student', 'stu-3')
    await db.pool.query(`UPDATE enrolments SET status = 'transferred', ends_on = '2026-09-30' WHERE student_id = $1`, [
      other,
    ])
    expect(await outcome(...enrol(uuidv7(), schoolA, other, year, idA('section', '2026-27:sec-2a'), 50))).toBe('23505')
    // An active enrolment can't have an end date.
    expect(
      await outcome(`UPDATE enrolments SET ends_on = '2027-03-31' WHERE student_id = $1 AND status = 'active'`, [
        student,
      ]),
    ).toBe('23514')
  })
})

describe('check constraints', () => {
  it.each([
    ['a guardian phone that is not E.164', `UPDATE guardians SET phone = '98450 22187' WHERE school_id = $1`],
    [
      'an academic year label that does not match its dates',
      `UPDATE academic_years SET label = '2025-26' WHERE school_id = $1`,
    ],
    ['staff on notice without a last working day', `UPDATE staff SET status = 'notice_period' WHERE school_id = $1`],
    ['a student gender outside M/F/O', `UPDATE students SET gender = 'X' WHERE school_id = $1`],
    ['a malformed APAAR id', `UPDATE students SET apaar_id = '12AB' WHERE school_id = $1`],
    ['staff reporting to themselves', `UPDATE staff SET reporting_to_id = id WHERE school_id = $1`],
    ['negative basic pay', `UPDATE staff SET basic_pay_paise = -1 WHERE school_id = $1`],
    ['a document marked uploaded without a file', `UPDATE staff_documents SET file_key = NULL WHERE school_id = $1`],
    ['a bell period that ends before it starts', `UPDATE bell_periods SET ends_at = '08:00' WHERE school_id = $1`],
    ['a reserved subdomain', `UPDATE schools SET subdomain = 'www' WHERE id = $1`],
    ['a malformed GSTIN', `UPDATE schools SET gstin = '29ABCDE' WHERE id = $1`],
    ['settings that are not an object', `UPDATE schools SET settings = '[]' WHERE id = $1`],
  ])('reject %s', async (_label, text) => {
    expect(await outcome(text, [schoolA])).toBe('23514')
  })

  it.each([
    ['an unknown lifecycle state', `UPDATE schools SET lifecycle_state = 'archived' WHERE id = $1`],
    [
      'settings of 64 KB or more',
      `UPDATE schools SET settings = jsonb_build_object('x', (SELECT string_agg(md5(g::text), '') FROM generate_series(1, 4096) g)) WHERE id = $1`,
    ],
    [
      'a year that does not start on 1 April',
      `UPDATE academic_years SET starts_on = '2026-06-01' WHERE school_id = $1`,
    ],
    ['a year that does not end on 31 March', `UPDATE academic_years SET ends_on = '2027-05-31' WHERE school_id = $1`],
    ['a closed enrolment without an end date', `UPDATE enrolments SET status = 'withdrawn' WHERE school_id = $1`],
  ])('reject %s', async (_label, text) => {
    expect(await outcome(text, [schoolA])).toBe('23514')
  })

  it('reject a second year starting on the same day (years cannot overlap)', async () => {
    expect(
      await outcome(
        `INSERT INTO academic_years (id, school_id, label, starts_on, ends_on) VALUES ($1, $2, '2026-27', '2026-04-01', '2027-03-31')`,
        [uuidv7(), schoolA],
      ),
    ).toBe('23505')
  })

  it('accept a valid GSTIN and keep updated_at current', async () => {
    const before = await db.pool.query('SELECT updated_at FROM schools WHERE id = $1', [schoolA])
    expect(await outcome(`UPDATE schools SET gstin = '29ABCDE1234F1Z5' WHERE id = $1`, [schoolA])).toBe('ok')
    const after = await db.pool.query('SELECT updated_at FROM schools WHERE id = $1', [schoolA])
    expect(after.rows[0].updated_at.getTime()).toBeGreaterThan(before.rows[0].updated_at.getTime())
  })
})

describe('sections belong to an academic year', () => {
  it("an enrolment can't use a section from another year", async () => {
    const next = uuidv7()
    const nextSection = uuidv7()
    await db.pool.query(
      `INSERT INTO academic_years (id, school_id, label, starts_on, ends_on) VALUES ($1, $2, '2027-28', '2027-04-01', '2028-03-31')`,
      [next, schoolA],
    )
    await db.pool.query(
      `INSERT INTO sections (id, school_id, academic_year_id, class_id, name) VALUES ($1, $2, $3, $4, 'A')`,
      [nextSection, schoolA, next, idA('class', '1')],
    )
    const wrongYear = await outcome(
      `INSERT INTO enrolments (id, school_id, student_id, academic_year_id, section_id, status, starts_on, ends_on)
       VALUES ($1, $2, $3, $4, $5, 'completed', '2026-04-01', '2026-04-30')`,
      [uuidv7(), schoolA, idA('student', 'stu-1'), idA('year', '2026-27'), nextSection],
    )
    expect(wrongYear).toBe('23503')
    const rightYear = await outcome(
      `INSERT INTO enrolments (id, school_id, student_id, academic_year_id, section_id, starts_on)
       VALUES ($1, $2, $3, $4, $5, '2027-04-01')`,
      [uuidv7(), schoolA, idA('student', 'stu-1'), next, nextSection],
    )
    expect(rightYear).toBe('ok')
    // The same class and name twice in one year is not allowed.
    const duplicate = await outcome(
      `INSERT INTO sections (id, school_id, academic_year_id, class_id, name) VALUES ($1, $2, $3, $4, 'A')`,
      [uuidv7(), schoolA, next, idA('class', '1')],
    )
    expect(duplicate).toBe('23505')
  })
})

describe('audit_log is append-only', () => {
  it.each([
    ['UPDATE', `UPDATE audit_log SET action = 'tampered'`],
    ['DELETE', `DELETE FROM audit_log`],
    ['DELETE of no rows', `DELETE FROM audit_log WHERE false`],
    ['TRUNCATE', `TRUNCATE audit_log`],
  ])('rejects %s even for a superuser', async (_label, text) => {
    await expect(db.pool.query(text)).rejects.toThrow(/audit_log is append-only/)
  })

  it('rejects UPDATE and DELETE for its owner, migrator', async () => {
    const client = await db.pool.connect()
    try {
      await client.query('SET ROLE migrator')
      await expect(client.query(`UPDATE audit_log SET action = 'tampered'`)).rejects.toThrow(/append-only: UPDATE/)
      await expect(client.query(`DELETE FROM audit_log`)).rejects.toThrow(/append-only: DELETE/)
    } finally {
      await client.query('RESET ROLE')
      client.release()
    }
  })

  it('stamps occurred_at with the database clock, whatever the caller sends', async () => {
    const id = uuidv7()
    const entry = `INSERT INTO audit_log (id, school_id, occurred_at, actor_type, action, entity_type)
                   VALUES ($1, $2, '2001-01-01', 'system', 'x.y', 'x')`
    expect(await asSchoolA(entry, [id, schoolA])).toBe('ok')
    const { rows } = await db.pool.query(
      `SELECT occurred_at > now() - interval '1 minute' AS fresh FROM audit_log WHERE id = $1`,
      [id],
    )
    expect(rows[0].fresh).toBe(true)
  })

  it('keeps the original time when replicated or restored (session_replication_role = replica)', async () => {
    const id = uuidv7()
    const client = await db.pool.connect()
    try {
      await client.query('SET session_replication_role = replica')
      await client.query(
        `INSERT INTO audit_log (id, school_id, occurred_at, actor_type, action, entity_type)
         VALUES ($1, $2, '2026-04-01T10:00:00+05:30', 'system', 'x.y', 'x')`,
        [id, schoolA],
      )
    } finally {
      await client.query('RESET session_replication_role')
      client.release()
    }
    const { rows } = await db.pool.query(`SELECT occurred_at FROM audit_log WHERE id = $1`, [id])
    expect(rows[0].occurred_at.toISOString()).toBe('2026-04-01T04:30:00.000Z')
  })

  it('a school cannot write entries posing as the platform', async () => {
    const entry = `INSERT INTO audit_log (id, school_id, actor_type, actor_id, action, entity_type)
                   VALUES ($1, $2, 'platform', $3, 'school.suspend', 'school')`
    expect(await asSchoolA(entry, [uuidv7(), schoolA, uuidv7()])).toBe('42501')
  })

  it('still refuses UPDATE, DELETE and TRUNCATE with session_replication_role = replica (ENABLE ALWAYS)', async () => {
    const client = await db.pool.connect()
    try {
      await client.query('SET session_replication_role = replica')
      await expect(client.query(`UPDATE audit_log SET action = 'tampered'`)).rejects.toThrow(/append-only: UPDATE/)
      await expect(client.query(`DELETE FROM audit_log`)).rejects.toThrow(/append-only: DELETE/)
      await expect(client.query(`TRUNCATE audit_log`)).rejects.toThrow(/append-only: TRUNCATE/)
    } finally {
      await client.query('RESET session_replication_role')
      client.release()
    }
  })

  it('lets app_user add and read entries for its school, never change them', async () => {
    const entry = `INSERT INTO audit_log (id, school_id, actor_type, action, entity_type) VALUES ($1, $2, 'system', 'student.update', 'student')`
    expect(await asSchoolA(entry, [uuidv7(), schoolA])).toBe('ok')
    expect(await asSchoolA(`UPDATE audit_log SET action = 'x'`)).toBe('42501')
    expect(await asSchoolA(`DELETE FROM audit_log`)).toBe('42501')
    const { rows } = await db.pool.query(`SELECT count(*)::int AS n FROM audit_log WHERE school_id = $1`, [schoolA])
    expect(rows[0].n).toBe(4) // the seed's entry, the two above, and this one
  })
})

describe('roles and ownership', () => {
  it('migrator owns every table, view, sequence, function and type in the schema', async () => {
    const { rows } = await db.pool.query(
      `SELECT kind, name, owner FROM (
         SELECT 'relation' AS kind, c.relname AS name, pg_get_userbyid(c.relowner) AS owner
           FROM pg_class c WHERE c.relnamespace = $1::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
         UNION ALL
         SELECT 'function', p.proname, pg_get_userbyid(p.proowner) FROM pg_proc p WHERE p.pronamespace = $1::regnamespace
         UNION ALL
         SELECT 'type', t.typname, pg_get_userbyid(t.typowner) FROM pg_type t
          WHERE t.typnamespace = $1::regnamespace AND t.typtype = 'e'
       ) o WHERE owner <> 'migrator' ORDER BY 1, 2`,
      [db.schema],
    )
    expect(rows).toEqual([])
  })

  it('the app roles cannot bypass RLS, create roles or databases, or own anything', async () => {
    const { rows } = await db.pool.query(
      `SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin
         FROM pg_roles WHERE rolname IN ('app_user', 'platform_app', 'migrator') ORDER BY rolname`,
    )
    expect(rows).toEqual(
      ['app_user', 'migrator', 'platform_app'].map((rolname) => ({
        rolname,
        rolsuper: false,
        rolbypassrls: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolcanlogin: true,
      })),
    )
  })

  it('app_user and platform_app cannot create objects in public or in the app schema', async () => {
    const { rows } = await db.pool.query(
      `SELECT r AS role, has_schema_privilege(r, 'public', 'CREATE') AS public_create,
              has_schema_privilege(r, $1, 'CREATE') AS schema_create
         FROM unnest(ARRAY['app_user', 'platform_app']) AS r`,
      [db.schema],
    )
    expect(rows).toEqual([
      { role: 'app_user', public_create: false, schema_create: false },
      { role: 'platform_app', public_create: false, schema_create: false },
    ])
  })

  it('no role or database sets a default app.school_id (it must only ever come from withSchool)', async () => {
    const { rows } = await db.pool.query(
      `SELECT 1 FROM pg_db_role_setting s, unnest(s.setconfig) AS c WHERE c ILIKE 'app.school_id=%'`,
    )
    expect(rows).toEqual([])
  })

  it('app_user and platform_app cannot create temporary tables (they could shadow school tables)', async () => {
    expect(await asSchoolA('CREATE TEMP TABLE students (id int)')).toBe('42501')
    const { rows } = await db.pool.query(
      `SELECT has_database_privilege('app_user', current_database(), 'TEMP') AS app,
              has_database_privilege('platform_app', current_database(), 'TEMP') AS platform`,
    )
    expect(rows[0]).toEqual({ app: false, platform: false })
  })

  it('app_user has no DDL rights and only reads the migration record', async () => {
    expect(await asSchoolA('CREATE TABLE sneaky (id int)')).toBe('42501')
    expect(await asSchoolA('ALTER TABLE students DISABLE ROW LEVEL SECURITY')).toBe('42501')
    expect(await asSchoolA('DROP POLICY students_school_select ON students')).toBe('42501')
    expect(await asSchoolA(`INSERT INTO schema_migrations (name, checksum) VALUES ('9999_x', 'x')`)).toBe('42501')
    expect(await asSchoolA(`CREATE TABLE ${db.jobsSchema}.sneaky (id int)`)).toBe('42501')
    expect(await asSchoolA('SELECT count(*) FROM schema_migrations')).toBe('ok')
  })
})

describe('migrator and the platform', () => {
  it('migrator (the owner, bound by FORCE RLS) sees every school, so data migrations and dumps are not silently empty', async () => {
    const client = await db.pool.connect()
    try {
      await client.query('SET ROLE migrator')
      const { rows } = await client.query('SELECT count(DISTINCT school_id)::int AS n FROM students')
      expect(rows[0].n).toBe(2)
      const updated = await client.query(`UPDATE students SET house = house`)
      expect(updated.rowCount).toBe(8)
    } finally {
      await client.query('RESET ROLE')
      client.release()
    }
  })

  it('platform_app records platform actions in the audit log, and only those', async () => {
    const run = async (text: string, values: unknown[]) => {
      try {
        await db.platformPool.query(text, values)
        return 'ok'
      } catch (error) {
        return pgCode(error)
      }
    }
    const entry = `INSERT INTO audit_log (id, school_id, actor_type, actor_id, action, entity_type) VALUES ($1, $2, $3, $4, 'school.suspend', 'school')`
    expect(await run(entry, [uuidv7(), schoolA, 'platform', uuidv7()])).toBe('ok')
    expect(await run(entry, [uuidv7(), schoolA, 'user', uuidv7()])).toBe('42501')
    expect(await run(`UPDATE schools SET id = gen_random_uuid() WHERE id = $1`, [schoolA])).toBe('42501')
    expect(await run(`UPDATE schools SET created_at = now() WHERE id = $1`, [schoolA])).toBe('42501')
    // The lifecycle moves only through transition_school (migration 0006; lifecycle.test.ts).
    expect(await run(`UPDATE schools SET lifecycle_state = 'live' WHERE id = $1`, [schoolA])).toBe('42501')
    expect(await run(`UPDATE schools SET plan = 'annual', monthly_price_paise = 900000 WHERE id = $1`, [schoolA])).toBe(
      'ok',
    )
    expect(await run(`UPDATE schools SET is_demo = true WHERE id = $1`, [schoolA])).toBe('42501')
  })

  it('enable_school_isolation refuses a command it does not know', async () => {
    await expect(db.pool.query(`SELECT enable_school_isolation('students', ARRAY['all'])`)).rejects.toThrow(
      /commands must be select, insert, update or delete/,
    )
  })
})

describe('idempotency_keys (migration 0003)', () => {
  const row = (scope: string, body: string | null) =>
    outcome(
      `INSERT INTO idempotency_keys (scope, key, method, path, request_hash, status, claim_id, response_status,
         response_body, created_at, expires_at)
       VALUES ($1, gen_random_uuid(), 'POST', '/x', 'h', 'completed', gen_random_uuid(), 201, $2, now(), now())`,
      [scope, body],
    )

  it('never holds a response body for an anonymous (ip:) scope', async () => {
    expect(await row('ip:abc', '{"secret":1}')).toBe('23514')
    expect(await row('ip:abc', null)).toBe('ok')
    expect(await row('user:u1', '{"ok":1}')).toBe('ok')
  })

  it('only holds user: and ip: scopes', async () => {
    expect(await row('weird', null)).toBe('23514')
  })

  it('has a nullable school_id for Prompt 5', async () => {
    const { rows } = await db.pool.query(
      `SELECT is_nullable FROM information_schema.columns
        WHERE table_schema = $1 AND table_name = 'idempotency_keys' AND column_name = 'school_id'`,
      [db.schema],
    )
    expect(rows).toEqual([{ is_nullable: 'YES' }])
  })
})

describe('indexes', () => {
  it('every foreign key has an index that starts with its columns', async () => {
    const { rows } = await db.pool.query(
      `SELECT c.conrelid::regclass::text AS tbl, c.conname
         FROM pg_constraint c
        WHERE c.contype = 'f' AND c.connamespace = $1::regnamespace
          AND NOT EXISTS (
            SELECT 1 FROM pg_index i
             WHERE i.indrelid = c.conrelid
               AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] @> c.conkey
               AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] <@ c.conkey)
        ORDER BY 1, 2`,
      [db.schema],
    )
    expect(rows).toEqual([])
  })
})

describe('Drizzle definitions', () => {
  it('match the columns the migrations created', async () => {
    const mismatches: string[] = []
    for (const table of Object.values(schema) as PgTable[]) {
      if (!('getSQL' in table)) continue // enums
      const name = getTableName(table)
      const { rows } = await db.pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2`,
        [db.schema, name],
      )
      const actual = rows.map((r) => r.column_name).sort()
      const declared = Object.values(getTableColumns(table))
        .map((c) => c.name)
        .sort()
      if (actual.join() !== declared.join()) mismatches.push(`${name}: db [${actual}] vs drizzle [${declared}]`)
    }
    expect(mismatches).toEqual([])
  })
})
