// Offboarding a school (Prompt 35; PRD CMP-3): the platform owner exports its data, records the agreed deletion date,
// dry-runs and deletes. The deletion must be complete (every table with a school_id is scanned afterwards), must keep
// exactly what the platform says it keeps, must never touch another school, and must be impossible any other way.
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  OFFBOARDING_KEPT,
  type DeletionCertificate,
  type OffboardingCounts,
  type OffboardingView,
} from '@shared/privacy'
import { withPlatform, withSchool } from '../../db/school-scope'
import { offboardingIdle } from '../../platform/offboarding'
import { SCHOOL_EXPORT_SKIPPED } from '../../privacy/export-school'
import { schoolPrefix } from '../../storage/files'
import type { LocalFileStore } from '../../storage/local'
import { readCsv, readZip } from '../zip-reader'
import { createAuthHarness, lastCode, Browser, type Harness } from './auth-harness'
import { pgCode } from './leak/leak-checks'
import { idem, platformPeople, staffSignIn, type PlatformPeople } from './platform-harness'
import { loadEverything, rowsPerTable } from './privacy-harness'

let h: Harness
let people: PlatformPeople
let beforeB: Record<string, number>
let beforeA: Record<string, number>
let adminUserId: string
let parentUserId: string
let sharedUserId: string
let ledgerRows = 0
const A = () => h.a.id
const base = () => `/api/platform/schools/${A()}/offboarding`
const KEPT = OFFBOARDING_KEPT.map((k) => k.table).filter((t) => t !== 'schools')

const one = async <T = Record<string, unknown>>(text: string, values: unknown[] = []) =>
  (await h.db.pool.query(text, values)).rows as T[]

const filesOf = async (schoolId: string) => {
  const keys: string[] = []
  for await (const object of h.runtime.deps.files.list(schoolPrefix(schoolId))) keys.push(object.key)
  return keys
}

/** Tries, as the table's owner with the purge flag set, to delete a school's ledger: the guard alone must refuse. */
const purgeLedger = async (schoolId: string) => {
  const client = await h.db.pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      `SELECT set_config('app.offboarding_purge', $1, true), set_config('app.ledger_purge', $1, true)`,
      [schoolId],
    )
    return await client.query('DELETE FROM ledger_entries WHERE school_id = $1', [schoolId]).catch((e: unknown) => e)
  } finally {
    await client.query('ROLLBACK')
    client.release()
  }
}

const parentSignIn = async (school: string, phone: string) => {
  const browser = new Browser(h.app, school)
  await browser.open()
  expect((await browser.post('/api/v1/auth/otp/request', { phone })).status).toBe(202)
  const r = await browser.post('/api/v1/auth/otp/verify', { phone, code: lastCode(h, phone) })
  return r
}

beforeAll(async () => {
  h = await createAuthHarness()
  people = await platformPeople(h)
  await loadEverything(h, A(), 'off-a')
  await loadEverything(h, h.b.id, 'off-b')
  // People who sign in: an admin and a parent of school A alone, and a parent of both A and C.
  adminUserId = (await staffSignIn(h, h.a, 'N-001', ['admin'])).userId
  expect((await parentSignIn(h.a.subdomain, h.phoneA)).status).toBe(200)
  parentUserId = (await one<{ id: string }>('SELECT id FROM users WHERE phone = $1', [h.phoneA]))[0]!.id
  // A parent of both A and C: signed in at C, and holding the parent role at A too.
  expect((await parentSignIn(h.c.subdomain, h.sharedPhone)).status).toBe(200)
  ledgerRows = (
    await one<{ n: number }>('SELECT count(*)::int AS n FROM ledger_entries WHERE school_id = $1', [A()])
  )[0]!.n
  sharedUserId = (await one<{ id: string }>('SELECT id FROM users WHERE phone = $1', [h.sharedPhone]))[0]!.id
  await h.db.pool.query(
    `INSERT INTO user_roles (id, school_id, user_id, role, scope)
     SELECT gen_random_uuid(), $1, $2, 'parent', 'own_children'
      WHERE NOT EXISTS (SELECT 1 FROM user_roles WHERE school_id = $1 AND user_id = $2)`,
    [A(), sharedUserId],
  )
  // Files in both schools' folders.
  const store = h.runtime.deps.files as LocalFileStore
  await store.ensureFile(`${schoolPrefix(A())}students/s1/d1/u1/birth.pdf`, 'application/pdf', new Uint8Array([1, 2]))
  await store.ensureFile(`${schoolPrefix(A())}circulars/u2/notice.pdf`, 'application/pdf', new Uint8Array([3]))
  await store.ensureFile(`${schoolPrefix(h.b.id)}students/s9/d9/u9/keep.pdf`, 'application/pdf', new Uint8Array([4]))
  // The school's contacts on its own row, which the deletion clears.
  await h.db.pool.query(
    `UPDATE schools SET billing_email = 'accounts@school-a.example', uat_whitelist = '{"phones": ["+919800000001"], "emails": []}',
            settings = '{"profile": {"phone": "+918022223333", "email": "office@school-a.example"}}'
      WHERE id = $1`,
    [A()],
  )
}, 240_000)

afterAll(async () => {
  await offboardingIdle()
  await h?.close()
}, 30_000)

describe('before a school is offboarded', { timeout: 60_000 }, () => {
  it('nothing can start, but the owner can see what a deletion would remove (a dry run)', async () => {
    const view = await people.owner.get<OffboardingView>(base())
    expect(view.status, JSON.stringify(view.body)).toBe(200)
    expect(view.body).toMatchObject({ status: null, canDelete: false, certificate: null })
    expect(view.body.blockers[0]).toMatch(/Offboard the school first/)
    expect(view.body.kept.map((k) => k.table)).toEqual(OFFBOARDING_KEPT.map((k) => k.table))
    expect((await people.owner.post(`${base()}/export`, {}, idem())).status).toBe(409)
    expect(
      (await people.owner.request('PUT', `${base()}/schedule`, { deleteOn: '2026-10-02', note: 'Agreed.' }, idem()))
        .status,
    ).toBe(409)
    expect((await people.owner.post(`${base()}/delete`, { confirm: h.a.subdomain }, idem())).status).toBe(409)
    const dry = await people.owner.post<OffboardingCounts>(`${base()}/dry-run`, {})
    expect(dry.status, JSON.stringify(dry.body)).toBe(200)
    expect(dry.body.tables.students).toBe(4)
    expect(dry.body.tables.ledger_entries).toBeGreaterThan(0)
    expect(dry.body.files).toBe((await filesOf(A())).length)
    // Nothing changed, and no offboarding record was made.
    expect(await one('SELECT 1 FROM school_offboardings')).toEqual([])
  })

  it('no purge flag lets anyone delete a live school’s ledger, not even the table’s owner', async () => {
    expect(pgCode(await purgeLedger(A()))).toBe('23001')
    // Nor can the app's own roles reach the deletion or the record of it.
    const direct = await h.appDb
      .execute(sql`SELECT offboard_delete_school(${A()}::uuid, ${people.ownerId}::uuid, ${h.a.subdomain}, 'r', now())`)
      .catch((e: unknown) => e)
    expect(pgCode(direct)).toBe('42501')
    const read = await withSchool(h.appDb, A(), ({ tx }) => tx.execute(sql`SELECT * FROM school_offboardings`)).catch(
      (e: unknown) => e,
    )
    expect(pgCode(read)).toBe('42501')
    // As the platform, the function still refuses a school that is not offboarded.
    const live = await withPlatform(h.platformDb, (tx) =>
      tx.execute(
        sql`SELECT offboard_delete_school(${A()}::uuid, ${people.ownerId}::uuid, ${h.a.subdomain}, 'r', now())`,
      ),
    ).catch((e: unknown) => e)
    expect(pgCode(live)).toBe('OF001')
  })
})

describe('offboarding: export, the agreed date, the dry run', { timeout: 120_000 }, () => {
  it('the owner offboards the school; nobody there signs in any more', async () => {
    const moved = await people.owner.post(
      `/api/platform/schools/${A()}/transitions`,
      { to: 'offboarded', reason: 'The school closed its account.', confirm: h.a.subdomain },
      idem(),
    )
    expect(moved.status, JSON.stringify(moved.body)).toBe(200)
    const closed = new Browser(h.app, h.a.subdomain)
    await closed.open()
    expect((await closed.post('/api/v1/auth/otp/request', { phone: h.phoneA })).status).toBe(403)
    // Offboarded, and still nothing is deletable: no export, no agreed date.
    expect(pgCode(await purgeLedger(A()))).toBe('23001')
    const early = await withPlatform(h.platformDb, (tx) =>
      tx.execute(
        sql`SELECT offboard_delete_school(${A()}::uuid, ${people.ownerId}::uuid, ${h.a.subdomain}, 'r', now())`,
      ),
    ).catch((e: unknown) => e)
    expect(pgCode(early)).toBe('OF003')
  })

  it('support can look but not act', async () => {
    expect((await people.support.get(base())).status).toBe(200)
    expect((await people.support.post(`${base()}/export`, {}, idem())).status).toBe(403)
    expect(
      (await people.support.request('PUT', `${base()}/schedule`, { deleteOn: '2026-10-02', note: 'x' }, idem())).status,
    ).toBe(403)
    expect((await people.support.post(`${base()}/delete`, { confirm: h.a.subdomain }, idem())).status).toBe(403)
    expect((await people.support.post(`${base()}/export-link`, {})).status).toBe(403)
    // A school session is not a platform session.
    const school = await staffSignIn(h, h.b, 'N-001', ['admin'])
    expect((await school.browser.get(base())).status).toBe(401)
  })

  it('the export holds the school’s rows and files, and is handed over by a short link that is audited', async () => {
    // No date before there is an export to give the school.
    expect(
      (await people.owner.request('PUT', `${base()}/schedule`, { deleteOn: '2026-10-02', note: 'Agreed.' }, idem()))
        .status,
    ).toBe(409)
    const started = await people.owner.post<OffboardingView>(`${base()}/export`, {}, idem())
    expect(started.status, JSON.stringify(started.body)).toBe(202)
    await offboardingIdle()
    const view = await people.owner.get<OffboardingView>(base())
    expect(view.body.export).toMatchObject({ status: 'ready', problem: null })
    expect(view.body.export.contents).toMatchObject({ students: 4, guardians: 8, files: 2 })
    expect(view.body.status).toBe('export_ready')
    // A full export: every table the deletion would empty is in it, row for row, bar the ones the README names
    // (sessions, codes, the platform's own records), and the audit log, which is exported and then kept.
    const dry = await people.owner.post<OffboardingCounts>(`${base()}/dry-run`, {})
    const contents = view.body.export.contents as Record<string, number>
    const short = Object.entries(dry.body.tables)
      .filter(([table, rows]) => rows > 0 && !SCHOOL_EXPORT_SKIPPED.has(table) && table !== 'support_ticket_messages')
      .filter(([table, rows]) => contents[table] !== rows)
      .map(([table, rows]) => `${table}: ${contents[table] ?? 'missing'} of ${rows}`)
    expect(short).toEqual([])
    expect(contents.audit_log).toBeGreaterThan(0)
    // The platform may not read a gateway's raw payloads (0024), so the export says so instead of leaving them out
    // unsaid. The school's own export (privacy.test) carries them.
    expect(view.body.export.contents).toMatchObject({ gateway_events: 1, gateway_accounts: 1 })
    const link = await people.owner.post<{ url: string; expiresAt: string }>(`${base()}/export-link`, { part: 0 })
    expect(link.status, JSON.stringify(link.body)).toBe(200)
    const zip = readZip(Buffer.from(await (await h.app.request(link.body.url)).arrayBuffer()))
    expect(readCsv(zip.get('data/students.csv')!)).toHaveLength(4)
    // Prompt 30's statutory identifiers: the last four digits, never the sealed number or its keyed hash.
    const idColumns = zip.get('data/staff_statutory_ids.csv')!.toString().split(/\n/)[0]!
    expect(idColumns).toContain('pan_last4')
    expect(idColumns).not.toMatch(/sealed|fingerprint/)
    expect(ledgerRows).toBeGreaterThan(0)
    expect(readCsv(zip.get('data/ledger_entries.csv')!).length).toBe(ledgerRows)
    expect([...zip.keys()]).toEqual(
      expect.arrayContaining(['files/students/s1/d1/u1/birth.pdf', 'files/circulars/u2/notice.pdf']),
    )
    const all = [...zip.values()].map((v) => v.toString('utf8')).join('\n')
    expect(all).not.toContain(h.b.id)
    // The platform's own records about the school are not the school's data.
    for (const table of ['billing_invoices', 'usage_daily', 'platform_audit', 'school_offboardings', 'sessions']) {
      expect(zip.has(`data/${table}.csv`), table).toBe(false)
    }
    const audit = await one<{ action: string }>(
      `SELECT action FROM platform_audit WHERE school_id = $1 AND action LIKE 'school.export%' ORDER BY occurred_at, id`,
      [A()],
    )
    expect(audit.map((a) => a.action)).toEqual(['school.export_started', 'school.export_link'])
  })

  it('the deletion date is the one agreed with the school: recorded with a note, never in the past', async () => {
    expect(
      (await people.owner.request('PUT', `${base()}/schedule`, { deleteOn: '2026-10-01', note: 'Agreed.' }, idem()))
        .status,
    ).toBe(400)
    expect(
      (await people.owner.request('PUT', `${base()}/schedule`, { deleteOn: '2099-01-01', note: '  ' }, idem())).status,
    ).toBe(400)
    const set = await people.owner.request<OffboardingView>(
      'PUT',
      `${base()}/schedule`,
      { deleteOn: '2099-01-01', note: 'Agreed with the principal by email on 2 October.' },
      idem(),
    )
    expect(set.status, JSON.stringify(set.body)).toBe(200)
    expect(set.body).toMatchObject({ status: 'scheduled', deleteOn: '2099-01-01', canDelete: false })
    expect(set.body.whyNotDelete.join(' ')).toMatch(/2099-01-01/)
    // Before the day: refused by the API; by the function even when it is told the day has come (it reads the
    // database's own clock too, which a caller can't set); and by the guard on the ledger itself.
    expect((await people.owner.post(`${base()}/delete`, { confirm: h.a.subdomain }, idem())).status).toBe(409)
    const lied = await withPlatform(h.platformDb, (tx) =>
      tx.execute(sql`SELECT offboard_delete_school(${A()}::uuid, ${people.ownerId}::uuid, ${h.a.subdomain}, 'r',
                                                   '2099-06-01T00:00:00Z'::timestamptz)`),
    ).catch((e: unknown) => e)
    expect(pgCode(lied)).toBe('OF003')
    expect(pgCode(await purgeLedger(A()))).toBe('23001')
    expect(await rowsPerTable(h, A())).toMatchObject({ students: 4 })
    // The school and the platform then agree on today (the tests' fixed day, 2 October 2026, which the database's
    // own clock is past).
    const today = await people.owner.request<OffboardingView>(
      'PUT',
      `${base()}/schedule`,
      { deleteOn: '2026-10-02', note: 'Brought forward: agreed with the principal by phone.' },
      idem(),
    )
    expect(today.body).toMatchObject({ deleteOn: '2026-10-02', canDelete: true, whyNotDelete: [] })
    // The date has come, and the ledger is still not deletable: the school's files have not been removed yet, and
    // only the deletion itself removes them.
    expect(pgCode(await purgeLedger(A()))).toBe('23001')
    const noFiles = await withPlatform(h.platformDb, (tx) =>
      tx.execute(sql`SELECT offboard_delete_school(${A()}::uuid, ${people.ownerId}::uuid, ${h.a.subdomain}, 'r',
                                                   ${h.runtime.clock.now().toISOString()}::timestamptz)`),
    ).catch((e: unknown) => e)
    expect(pgCode(noFiles)).toBe('OF006')
  })

  it('a dry run lists what would be deleted and kept, and deletes nothing', async () => {
    beforeA = await rowsPerTable(h, A())
    const dry = await people.owner.post<OffboardingCounts & { at: string }>(`${base()}/dry-run`, {})
    expect(dry.status, JSON.stringify(dry.body)).toBe(200)
    for (const [table, n] of Object.entries(beforeA)) {
      if (KEPT.includes(table as never)) expect(dry.body.kept[table], table).toBe(n)
      else expect(dry.body.tables[table] ?? 0, table).toBe(n)
    }
    expect(dry.body.rows).toBe(Object.values(dry.body.tables).reduce((a, b) => a + b, 0))
    // The admin and the parent belong to this school alone; the parent of two schools does not count.
    expect(dry.body.accounts).toBeGreaterThanOrEqual(2)
    expect(dry.body.files).toBe((await filesOf(A())).length)
    expect(await rowsPerTable(h, A())).toEqual(beforeA)
    expect((await people.owner.get<OffboardingView>(base())).body.dryRun).toMatchObject({ rows: dry.body.rows })
  })
})

describe('the deletion', { timeout: 120_000 }, () => {
  let certificate: DeletionCertificate

  it('runs for the owner, with the subdomain typed', async () => {
    // A school that has closed a year (Prompt 34): the archived year is read-only to everything else, and still goes.
    const [run] = await one<{ id: string; from_year_id: string }>(
      `SELECT id, from_year_id FROM rollover_runs WHERE school_id = $1 LIMIT 1`,
      [A()],
    )
    await h.db.pool.query(
      `UPDATE rollover_runs SET status = 'committed', committed_at = now(), committed_by = $2, committed_by_name = 'Admin',
              plan_hash = repeat('a', 64), summary = '{}'::jsonb
        WHERE id = $1`,
      [run!.id, adminUserId],
    )
    await h.db.pool.query(`UPDATE academic_years SET is_current = false, archived_at = now() WHERE id = $1`, [
      run!.from_year_id,
    ])
    const archivedWrite = await h.db.pool
      .query(`DELETE FROM enrolments WHERE school_id = $1 AND academic_year_id = $2`, [A(), run!.from_year_id])
      .catch((e: unknown) => e)
    expect(pgCode(archivedWrite)).toBe('YA001')
    beforeB = await rowsPerTable(h, h.b.id)
    const wrong = await people.owner.post(`${base()}/delete`, { confirm: 'not-the-school' }, idem())
    expect(wrong.status).toBe(400)
    expect(await rowsPerTable(h, A())).toEqual(beforeA)
    // A deletion that stops part-way (the file store refuses a delete) says so, removes no record, and blocks a new
    // export and a new date; running it again carries on.
    const store = h.runtime.deps.files as LocalFileStore
    const realDelete = store.delete.bind(store)
    // First, a deletion that stops before anything has gone (the file store won't delete at all): the school is back
    // at 'scheduled' with the reason shown, its export still downloadable and its date still changeable.
    store.delete = async () => {
      throw new Error('the file store refuses')
    }
    expect((await people.owner.post(`${base()}/delete`, { confirm: h.a.subdomain }, idem())).status).toBe(202)
    await offboardingIdle()
    store.delete = realDelete
    const untouched = await people.owner.get<OffboardingView>(base())
    expect(untouched.body).toMatchObject({ status: 'scheduled', canDelete: true, certificate: null })
    expect(untouched.body.deletion).toMatchObject({
      status: 'failed',
      problem: expect.stringContaining('Run it again'),
    })
    expect(untouched.body.export.status).toBe('ready')
    expect((await people.owner.post(`${base()}/export-link`, { part: 0 })).status).toBe(200)
    expect(await rowsPerTable(h, A())).toMatchObject({
      students: beforeA.students,
      ledger_entries: beforeA.ledger_entries,
    })
    let refused = 0
    store.delete = async (key: string) => {
      if (refused++ === 1) throw new Error('the file store is down')
      return realDelete(key)
    }
    const stopped = await people.owner.post<OffboardingView>(`${base()}/delete`, { confirm: h.a.subdomain }, idem())
    expect(stopped.status, JSON.stringify(stopped.body)).toBe(202)
    expect(stopped.body.deletion.status).toBe('running')
    await offboardingIdle()
    store.delete = realDelete
    const failed = await people.owner.get<OffboardingView>(base())
    expect(failed.body).toMatchObject({ status: 'deleting', certificate: null })
    expect(failed.body.deletion).toMatchObject({ status: 'failed', problem: expect.stringContaining('Run it again') })
    const mid = await rowsPerTable(h, A())
    for (const [table, n] of Object.entries(beforeA)) {
      if (!KEPT.includes(table as never)) expect(mid[table], table).toBe(n)
    }
    expect((await people.owner.post(`${base()}/export`, {}, idem())).status).toBe(409)
    expect(
      (await people.owner.request('PUT', `${base()}/schedule`, { deleteOn: '2026-10-09', note: 'Later.' }, idem()))
        .status,
    ).toBe(409)
    expect((await people.owner.post(`${base()}/export-link`, { part: 0 })).status).toBe(404)

    const started = await people.owner.post<OffboardingView>(`${base()}/delete`, { confirm: h.a.subdomain }, idem())
    expect(started.status, JSON.stringify(started.body)).toBe(202)
    await offboardingIdle()
    const done = await people.owner.get<OffboardingView>(base())
    expect(done.body.deletion).toMatchObject({ status: 'done', problem: null })
    expect(done.body.status).toBe('deleted')
    certificate = done.body.certificate!
    expect(certificate.number).toMatch(/^DEL-20261002-[0-9A-F]{8}$/)
    expect(certificate).toMatchObject({
      school: { id: A(), name: h.a.name, subdomain: h.a.subdomain },
      agreedDeleteOn: '2026-10-02',
      deletedBy: 'Platform Owner',
    })
  })

  it('is complete: every table with a school_id is empty for the school, except the ones the platform keeps', async () => {
    const after = await rowsPerTable(h, A())
    const left = Object.entries(after)
      .filter(([, n]) => n > 0)
      .map(([table]) => table)
      .sort()
    // Exactly the documented set (billing_invoices and usage_daily are kept too, and empty for this school).
    expect(left).toEqual(['audit_log', 'platform_audit', 'school_offboardings'])
    for (const table of left) expect(KEPT).toContain(table)
    // What the certificate says was deleted is what the dry run counted, table by table.
    for (const [table, n] of Object.entries(beforeA)) {
      if (!KEPT.includes(table as never) && n > 0) expect(certificate.counts.tables[table], table).toBe(n)
    }
    expect(certificate.counts.tables.ledger_entries).toBeGreaterThan(0)
    expect(certificate.counts.tables.payslips).toBeGreaterThan(0)
    // Statutory and tax records (Prompt 30) are kept for as long as the school is here, and go with it.
    for (const table of [
      'staff_statutory_ids',
      'staff_tds_entries',
      'payslip_statutory',
      'school_statutory_settings',
    ]) {
      expect(certificate.counts.tables[table], table).toBeGreaterThan(0)
    }
    expect(certificate.counts.tables.report_cards).toBeGreaterThan(0)
    expect(certificate.counts.kept.audit_log).toBe(beforeA.audit_log)
    expect(certificate.kept.map((k) => k.table)).toEqual(OFFBOARDING_KEPT.map((k) => k.table))
    // The audit trails only grew.
    expect(after.audit_log).toBe(beforeA.audit_log)
    expect(after.platform_audit).toBeGreaterThan(beforeA.platform_audit!)
  })

  it('removes the files, the sign-in accounts that were this school’s alone, and the contacts on the school’s row', async () => {
    expect(await filesOf(A())).toEqual([])
    expect(certificate.counts.files).toBeGreaterThanOrEqual(3) // two files and the export
    expect(await one('SELECT 1 FROM users WHERE id = ANY($1::uuid[])', [[adminUserId, parentUserId]])).toEqual([])
    expect(await one('SELECT 1 FROM user_credentials WHERE user_id = $1', [adminUserId])).toEqual([])
    // A parent who is also at school C keeps the account, and the role there.
    expect(await one('SELECT 1 FROM users WHERE id = $1', [sharedUserId])).toHaveLength(1)
    expect(
      await one('SELECT 1 FROM user_roles WHERE user_id = $1 AND school_id = $2', [sharedUserId, h.c.id]),
    ).toHaveLength(1)
    expect(certificate.counts.accounts).toBeGreaterThanOrEqual(2)
    // The schools row stays for the tax invoices that name it; its contacts and settings are cleared.
    const [school] = await one<Record<string, unknown>>(
      'SELECT name, subdomain, lifecycle_state, settings, uat_whitelist, billing_email, handover_signed_by FROM schools WHERE id = $1',
      [A()],
    )
    expect(school).toEqual({
      name: h.a.name,
      subdomain: h.a.subdomain,
      lifecycle_state: 'offboarded',
      settings: {},
      uat_whitelist: { phones: [], emails: [] },
      billing_email: null,
      handover_signed_by: null,
    })
  })

  it('touches no other school: its rows, files and people are exactly as they were', async () => {
    expect(await rowsPerTable(h, h.b.id)).toEqual(beforeB)
    expect(await filesOf(h.b.id)).toEqual([`${schoolPrefix(h.b.id)}students/s9/d9/u9/keep.pdf`])
    expect((await rowsPerTable(h, h.c.id)).students).toBe(4)
    // And school B's ledger is as undeletable as ever.
    expect(pgCode(await purgeLedger(h.b.id))).toBe('23001')
  })

  it('writes a certificate that can be checked, once, and never changed', async () => {
    const view = await people.owner.get<OffboardingView>(base())
    expect(view.body).toMatchObject({ status: 'deleted', canDelete: false })
    expect(view.body.certificate).toEqual(certificate)
    expect(certificate.backups).toMatch(/backups/)
    // The digest is of the certificate as stored: anyone with the record can recompute it.
    const [check] = await one<{ digest: string; stored: string }>(
      `SELECT encode(sha256(convert_to((certificate - 'digest')::text, 'UTF8')), 'hex') AS digest, certificate ->> 'digest' AS stored
         FROM school_offboardings WHERE school_id = $1`,
      [A()],
    )
    expect(check!.digest).toBe(check!.stored)
    expect(certificate.digest).toBe(check!.stored)
    const [audit] = await one<{ after: Record<string, unknown> }>(
      `SELECT after FROM platform_audit WHERE school_id = $1 AND action = 'school.data_deleted'`,
      [A()],
    )
    expect(audit!.after).toMatchObject({ certificate: certificate.number, digest: certificate.digest })
    // Once only; and the record can't be edited or removed, by the platform or by the table's owner.
    expect((await people.owner.post(`${base()}/delete`, { confirm: h.a.subdomain }, idem())).status).toBe(409)
    expect((await people.owner.post(`${base()}/export`, {}, idem())).status).toBe(409)
    for (const statement of [
      `UPDATE school_offboardings SET agreed_note = 'changed' WHERE school_id = '${A()}'`,
      `DELETE FROM school_offboardings WHERE school_id = '${A()}'`,
    ]) {
      expect(pgCode(await h.db.pool.query(statement).catch((e: unknown) => e)), statement).toBe('23001')
    }
    const forged = await withPlatform(h.platformDb, (tx) =>
      tx.execute(sql`UPDATE school_offboardings SET deleted_at = now() WHERE school_id = ${h.b.id}::uuid`),
    ).catch((e: unknown) => e)
    expect(pgCode(forged)).toBe('42501')
  })
})

describe('what can never be offboarded this way', { timeout: 60_000 }, () => {
  it('the demo school: refused by the console and by the function', async () => {
    await h.db.pool.query(`UPDATE schools SET is_demo = true WHERE id = $1`, [h.c.id])
    const view = await people.owner.get<OffboardingView>(`/api/platform/schools/${h.c.id}/offboarding`)
    expect(view.body.blockers[0]).toMatch(/demo school is permanent/)
    expect((await people.owner.post(`/api/platform/schools/${h.c.id}/offboarding/export`, {}, idem())).status).toBe(409)
    expect((await people.owner.post(`/api/platform/schools/${h.c.id}/offboarding/dry-run`, {})).status).toBe(409)
    const refused = await withPlatform(h.platformDb, (tx) =>
      tx.execute(
        sql`SELECT offboard_delete_school(${h.c.id}::uuid, ${people.ownerId}::uuid, ${h.c.subdomain}, 'r', now())`,
      ),
    ).catch((e: unknown) => e)
    expect(pgCode(refused)).toBe('OF002')
    await h.db.pool.query(`UPDATE schools SET is_demo = false WHERE id = $1`, [h.c.id])
  })

  it('a school by anyone but an enabled owner', async () => {
    const [support] = await one<{ id: string }>(`SELECT id FROM platform_users WHERE role = 'support'`)
    const refused = await withPlatform(h.platformDb, (tx) =>
      tx.execute(
        sql`SELECT offboard_delete_school(${h.b.id}::uuid, ${support!.id}::uuid, ${h.b.subdomain}, 'r', now())`,
      ),
    ).catch((e: unknown) => e)
    expect(pgCode(refused)).toBe('42501')
  })
})
