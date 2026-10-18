// The load test's data (Prompt 37): `npm run load:seed -- <command> [options]`.
//
//   seed             loads N synthetic schools at launch size (./school.ts) through the app's own seed loader, gives
//                    their staff and some parents accounts, opens a session for each, and writes the manifest the k6
//                    scripts read (docs/runbooks/load-test.md). Safe to run again: the loader upserts.
//   sessions         opens fresh sessions for the people already loaded and rewrites the manifest (staff sessions
//                    last 12 hours).
//   reset-registers  deletes one date's attendance registers in the synthetic schools, so the morning peak can be
//                    run again for the same day.
//   cleanup          deletes every row of the synthetic schools (as each school, through row-level security, so no
//                    other school's row can go) and ends their sessions. The emptied schools rows, their audit log
//                    and the role-less accounts stay (see docs/runbooks/load-test.md for why and what to do).
//   status           lists the synthetic schools and their row counts.
//
// Options: --target local|staging (default local) · --schools N (1 to 20, default 10) ·
//          --parents N (per school, default 237: with the 63 staff, 300 people a school) ·
//          --today YYYY-MM-DD (default: today in IST) · --date YYYY-MM-DD (reset-registers; default --today) ·
//          --manifest <file> (seed, sessions) · --no-fees (always for staging: fee records cannot be deleted)
//
// Where it may run is decided by ./guards.ts before a row is written: a local database named school_os_..._load, or
// staging through the operator's tunnel with LOAD_TEST_CONFIRM=staging. Production is refused; there is no flag.
// The manifest holds live session tokens and the synthetic staff's password: keep it out of the repository.
import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { and, eq, inArray, isNull, like, sql } from 'drizzle-orm'
import { PasswordHasher } from '../../auth/password'
import { createSession } from '../../auth/sessions'
import { sessions, users } from '../../db/auth-schema'
import { dbConnection, describeDb } from '../../db/connection'
import { attendanceCorrections, attendanceMarks, attendanceRegisters } from '../../db/attendance-schema'
import { schools } from '../../db/core-schema'
import { createDatabase, createPool, MIGRATE_CONNECT_TIMEOUT_MS, type Database } from '../../db/pool'
import { createPlatformDatabase, withPlatform, withSchool, type PlatformDatabase } from '../../db/school-scope'
import { seedId } from '../../db/seed/ids'
import { loadSchool, resetSchool, schoolIdFor } from '../../db/seed/load'
import { seedSettings } from '../../db/seed/seed-settings'
import { seedSchoolUsers, type SeedUser } from '../../db/seed/users'
import { systemClock } from '../../lib/clock'
import { pgCodeOf } from '../../lib/errors'
import { createLogger } from '../../lib/logger'
import {
  assertMayDelete,
  assertMayLoad,
  assertTargetAllowed,
  LoadGuardError,
  MAX_SYNTHETIC_SCHOOLS,
  parseSchoolCount,
  SYNTHETIC_EMAIL_DOMAIN,
  SYNTHETIC_SETTING,
  type LoadTarget,
  type SchoolFacts,
} from './guards'
import { academicYearOf, loadParents, loadTestSchool, schoolKeyOf, type LoadPerson } from './school'

const COMMANDS = ['seed', 'sessions', 'reset-registers', 'cleanup', 'status'] as const
type Command = (typeof COMMANDS)[number]

export interface LoadSeedOptions {
  command: Command
  target: LoadTarget
  schools: number
  parents: number
  today: string
  date: string
  manifest: string | undefined
  withFees: boolean
  /** Tests only: smaller schools of the same shape. */
  size?: Parameters<typeof loadTestSchool>[0]['size']
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export function parseArgs(argv: string[], todayIST: string): LoadSeedOptions {
  const [command, ...rest] = argv
  if (!COMMANDS.includes(command as Command)) {
    throw new LoadGuardError(`Usage: load:seed -- <${COMMANDS.join('|')}> [options] (see server/src/ops/load/seed.ts)`)
  }
  const values = new Map<string, string>()
  const flags = new Set<string>()
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!
    if (arg === '--no-fees') flags.add(arg)
    else if (['--target', '--schools', '--parents', '--today', '--date', '--manifest'].includes(arg)) {
      const value = rest[++i]
      if (value === undefined) throw new LoadGuardError(`${arg} needs a value`)
      values.set(arg, value)
    } else throw new LoadGuardError(`Unknown option ${arg}`)
  }
  const target = values.get('--target') ?? 'local'
  if (target !== 'local' && target !== 'staging') {
    throw new LoadGuardError('--target must be local or staging. Production is never a target.')
  }
  const today = values.get('--today') ?? todayIST
  const date = values.get('--date') ?? today
  for (const [name, value] of [
    ['--today', today],
    ['--date', date],
  ] as const) {
    if (!ISO_DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
      throw new LoadGuardError(`${name} must be a date, YYYY-MM-DD`)
    }
  }
  const parents = Number(values.get('--parents') ?? 237)
  if (!Number.isInteger(parents) || parents < 0 || parents > 1200) {
    throw new LoadGuardError('--parents must be a whole number from 0 to 1200 (one per student at most)')
  }
  return {
    command: command as Command,
    target,
    schools: parseSchoolCount(values.get('--schools'), 10),
    parents,
    today,
    date,
    manifest: values.get('--manifest'),
    // Fee records are financial records: once written for a school in setup they can never be deleted, so a
    // school that must be cleaned up afterwards (staging) gets none.
    withFees: target === 'local' && !flags.has('--no-fees'),
  }
}

export interface ManifestUser {
  school: string
  role: LoadPerson['role']
  token: string
  /** Staff: what they sign in with (the sign-in burst scenario). */
  email?: string
  /** Class teachers: the section whose morning register they mark. Parents: their child's section. */
  sectionId?: string
  /** Parents: their child. */
  studentId?: string
}

export interface Manifest {
  target: LoadTarget
  generatedAt: string
  today: string
  /** The synthetic staff's password (for the sign-in burst). Random per seed; synthetic accounts only. */
  staffPassword: string | null
  schools: { subdomain: string; id: string; name: string }[]
  users: ManifestUser[]
}

export interface Io {
  out: (line: string) => void
  env: Record<string, string | undefined>
}

async function schoolFacts(
  platform: PlatformDatabase,
  subdomain: string,
): Promise<(SchoolFacts & { id: string }) | undefined> {
  const [row] = await withPlatform(platform, (tx) =>
    tx
      .select({
        id: schools.id,
        name: schools.name,
        subdomain: schools.subdomain,
        isDemo: schools.isDemo,
        isTraining: schools.isTraining,
        lifecycleState: schools.lifecycleState,
        settings: schools.settings,
      })
      .from(schools)
      .where(eq(schools.subdomain, subdomain)),
  )
  // The tooling acts on the id the seed derives from the address: the row found must be that one.
  if (row && row.id !== schoolIdFor(subdomain)) {
    throw new LoadGuardError(`Refusing: the school at ${subdomain} is not the one this tool made (another id).`)
  }
  return row
}

function usersOf(school: ReturnType<typeof loadTestSchool>, parents: LoadPerson[], password?: string): SeedUser[] {
  const key = school.data.school.key
  return [
    ...school.people.map((p) => ({
      name: p.name,
      email: p.email ?? null,
      phone: p.phone,
      roles: [p.role],
      staffId: seedId(key, `staff:${p.staffKey}`),
      ...(password ? { password } : {}),
    })),
    ...parents.map((p) => ({ name: p.name, phone: p.phone, roles: ['parent' as const] })),
  ]
}

async function openSessions(
  app: Database,
  schoolKey: string,
  yearLabel: string,
  people: LoadPerson[],
  userIds: string[],
  now: Date,
): Promise<ManifestUser[]> {
  const schoolId = schoolIdFor(schoolKey)
  const out: ManifestUser[] = []
  for (const [i, person] of people.entries()) {
    const parent = person.role === 'parent'
    const { token } = await createSession(app, {
      userId: userIds[i]!,
      schoolId,
      method: parent ? 'otp' : 'password',
      activeRole: person.role,
      state: 'active',
      device: parent ? 'phone' : 'desktop',
      remember: false,
      now,
    })
    out.push({
      school: schoolKey,
      role: person.role,
      token,
      ...(person.email ? { email: person.email } : {}),
      ...(person.sectionKey ? { sectionId: seedId(schoolKey, `section:${yearLabel}:${person.sectionKey}`) } : {}),
      ...(person.studentKey ? { studentId: seedId(schoolKey, `student:${person.studentKey}`) } : {}),
    })
  }
  return out
}

function writeManifest(path: string, manifest: Manifest): string {
  const file = resolve(path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, `${JSON.stringify(manifest)}\n`, { mode: 0o600 })
  return file
}

/** The accounts of one synthetic school, in the order of `people` (found by their unique synthetic phone). */
async function existingUserIds(app: Database, people: LoadPerson[]): Promise<string[]> {
  const phones = people.map((p) => p.phone)
  const found = new Map<string, string>()
  for (let i = 0; i < phones.length; i += 500) {
    const rows = await app
      .select({ id: users.id, phone: users.phone })
      .from(users)
      .where(inArray(users.phone, phones.slice(i, i + 500)))
    for (const row of rows) if (row.phone) found.set(row.phone, row.id)
  }
  const missing = phones.filter((p) => !found.has(p))
  if (missing.length) throw new LoadGuardError(`${missing.length} people have no account yet: run "seed" first.`)
  return phones.map((p) => found.get(p)!)
}

export async function runLoadSeed({
  argv,
  env,
  out,
}: {
  argv: string[]
  env: Record<string, string | undefined>
  out: (line: string) => void
}): Promise<number> {
  const io: Io = { out, env }
  let options: LoadSeedOptions
  try {
    options = parseArgs(argv, systemClock.todayIST())
  } catch (error) {
    out(error instanceof Error ? error.message : String(error))
    return 2
  }
  const log = createLogger({ level: 'warn', release: env.RELEASE_SHA || 'dev' })
  const settings = seedSettings(env)
  const pool = (connection: ReturnType<typeof dbConnection>) =>
    createPool({
      connection,
      log,
      max: 2,
      applicationName: 'school-os-load-seed',
      statementTimeoutMs: 0,
      ...(settings.remote ? { connectionTimeoutMs: MIGRATE_CONNECT_TIMEOUT_MS } : {}),
    })
  const appPool = pool(dbConnection(settings.app))
  const platformPool = pool(dbConnection(settings.platform))
  const app = createDatabase(appPool)
  const platform = createPlatformDatabase(platformPool)
  try {
    const { rows } = await appPool.query(`SELECT 1 FROM pg_roles WHERE rolname = 'rds_iam'`)
    assertTargetAllowed({
      target: options.target,
      app: settings.app,
      platform: settings.platform,
      remote: settings.remote,
      onRds: rows.length > 0,
      env,
    })
    io.out(`Target: ${options.target} (${JSON.stringify(describeDb(settings.app))})`)
    if (options.command === 'seed') return await seed(app, platform, options, io)
    if (options.command === 'sessions') return await reopenSessions(app, platform, options, io)
    if (options.command === 'reset-registers') return await resetRegisters(app, platform, options, io)
    if (options.command === 'cleanup') return await cleanup(app, platform, options, io)
    return await status(app, platform, io)
  } catch (error) {
    if (error instanceof LoadGuardError) {
      out(error.message)
      return 2
    }
    throw error
  } finally {
    await Promise.all([appPool.end(), platformPool.end()])
  }
}

export async function seed(
  app: Database,
  platform: PlatformDatabase,
  options: LoadSeedOptions,
  io: Io,
): Promise<number> {
  if (!options.manifest) throw new LoadGuardError('seed needs --manifest <file> (outside the repository)')
  const hasher = new PasswordHasher()
  const staffPassword = randomBytes(18).toString('base64url')
  const year = academicYearOf(options.today)
  const manifest: Manifest = {
    target: options.target,
    generatedAt: new Date().toISOString(),
    today: options.today,
    staffPassword,
    schools: [],
    users: [],
  }
  // Every address is checked before the first school is written: one real school in the way stops the whole run.
  for (let n = 1; n <= options.schools; n++) {
    assertMayLoad(schoolKeyOf(n), await schoolFacts(platform, schoolKeyOf(n)))
  }
  for (let n = 1; n <= options.schools; n++) {
    const started = Date.now()
    const school = loadTestSchool({ number: n, today: options.today, withFees: options.withFees, size: options.size })
    const key = school.data.school.key
    // The school's row is written flagged synthetic before anything else of it, so a run that stops half-way leaves
    // a school this tool still recognises (and can finish or clean up); the loader then keeps the settings it finds.
    await withPlatform(platform, (tx) =>
      tx
        .insert(schools)
        .values({
          id: schoolIdFor(key),
          name: school.data.school.name,
          subdomain: key,
          lifecycleState: school.data.school.lifecycleState,
          board: school.data.school.board,
          settings: { synthetic: SYNTHETIC_SETTING },
        })
        .onConflictDoNothing({ target: schools.id }),
    )
    const result = await loadSchool(app, platform, school.data)
    const parents = loadParents(school, options.parents)
    const people = [...school.people, ...parents]
    const { userIds } = await seedSchoolUsers(app, result.schoolId, usersOf(school, parents, staffPassword), { hasher })
    manifest.schools.push({ subdomain: key, id: result.schoolId, name: school.data.school.name })
    manifest.users.push(...(await openSessions(app, key, year.label, people, userIds, new Date())))
    io.out(
      `${key}: ${result.counts.students} students, ${result.counts.sections} sections, ` +
        `${result.counts.attendance_registers} registers, ${people.length} people signed in ` +
        `(${Math.round((Date.now() - started) / 1000)} s)`,
    )
  }
  const file = writeManifest(options.manifest, manifest)
  io.out(`Manifest (session tokens: keep it out of the repository): ${file}`)
  return 0
}

async function reopenSessions(
  app: Database,
  platform: PlatformDatabase,
  options: LoadSeedOptions,
  io: Io,
): Promise<number> {
  if (!options.manifest) throw new LoadGuardError('sessions needs --manifest <file> (outside the repository)')
  const year = academicYearOf(options.today)
  const manifest: Manifest = {
    target: options.target,
    generatedAt: new Date().toISOString(),
    today: options.today,
    // The password was random at seed time and is not kept anywhere else: the sign-in burst needs a fresh "seed".
    staffPassword: null,
    schools: [],
    users: [],
  }
  for (let n = 1; n <= options.schools; n++) {
    const key = schoolKeyOf(n)
    assertMayDelete(await schoolFacts(platform, key), key)
    const school = loadTestSchool({ number: n, today: options.today, withFees: false, size: options.size })
    const people = [...school.people, ...loadParents(school, options.parents)]
    const userIds = await existingUserIds(app, people)
    manifest.schools.push({ subdomain: key, id: schoolIdFor(key), name: school.data.school.name })
    manifest.users.push(...(await openSessions(app, key, year.label, people, userIds, new Date())))
  }
  const file = writeManifest(options.manifest, manifest)
  io.out(`${manifest.users.length} sessions opened. Manifest: ${file}`)
  return 0
}

/** The synthetic schools that exist, each checked: a school at a load-test address without the flag stops the run. */
async function syntheticSchools(platform: PlatformDatabase): Promise<{ key: string; id: string }[]> {
  const found: { key: string; id: string }[] = []
  for (let n = 1; n <= MAX_SYNTHETIC_SCHOOLS; n++) {
    const key = schoolKeyOf(n)
    const facts = await schoolFacts(platform, key)
    if (!facts) continue
    assertMayDelete(facts, key)
    found.push({ key, id: facts.id })
  }
  return found
}

export async function resetRegisters(
  app: Database,
  platform: PlatformDatabase,
  options: LoadSeedOptions,
  io: Io,
): Promise<number> {
  let total = 0
  for (const school of await syntheticSchools(platform)) {
    // As the school itself: row-level security limits each delete to this school's rows.
    total += await withSchool(app, school.id, async ({ tx }) => {
      const ids = tx
        .select({ id: attendanceRegisters.id })
        .from(attendanceRegisters)
        .where(eq(attendanceRegisters.registerDate, options.date))
      await tx.delete(attendanceCorrections).where(inArray(attendanceCorrections.registerId, ids))
      await tx.delete(attendanceMarks).where(inArray(attendanceMarks.registerId, ids))
      const gone = await tx.delete(attendanceRegisters).where(eq(attendanceRegisters.registerDate, options.date))
      return gone.rowCount ?? 0
    })
  }
  io.out(`Deleted ${total} registers dated ${options.date} from the synthetic schools.`)
  return 0
}

export async function cleanup(
  app: Database,
  platform: PlatformDatabase,
  options: LoadSeedOptions,
  io: Io,
): Promise<number> {
  const found = await syntheticSchools(platform)
  if (!found.length) {
    io.out('No synthetic schools: nothing to clean up.')
    return 0
  }
  for (const school of found) {
    let deleted: Record<string, number>
    try {
      deleted = await resetSchool(app, school.id)
    } catch (error) {
      // 23001 restrict_violation: a fee record, which can never be deleted from a school in setup (the ledger's
      // guard, migration 0017). Only a local run loads fees; the local database can simply be dropped.
      if (pgCodeOf(error) === '23001') {
        throw new LoadGuardError(
          `${school.key} has fee records, which can never be deleted from a school in setup. Locally, drop the ` +
            'load database instead (DROP DATABASE ..._load); staging is always seeded with --no-fees.',
        )
      }
      throw error
    }
    const rows = Object.values(deleted).reduce((sum, n) => sum + n, 0)
    // Sessions are platform-level rows that name the school: end them, so no token of the run works afterwards.
    const ended = await app
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(and(eq(sessions.schoolId, school.id), isNull(sessions.revokedAt)))
    io.out(`${school.key}: ${rows} rows deleted, ${ended.rowCount ?? 0} sessions ended`)
  }
  // The accounts stay (app_user cannot delete a person), without a role anywhere and disabled, so none can sign in.
  // Found exactly: the staff by their reserved email domain, the parents by the phones the generator gave them.
  const staffOff = await app
    .update(users)
    .set({ disabledAt: new Date() })
    .where(and(like(users.email, `%@${SYNTHETIC_EMAIL_DOMAIN}`), isNull(users.disabledAt)))
  let parentsOff = 0
  for (const school of found) {
    const number = Number(school.key.slice(-2))
    const phones = loadTestSchool({
      number,
      today: options.today,
      withFees: false,
      size: options.size,
    }).data.guardians.map((g) => g.phone)
    for (let i = 0; i < phones.length; i += 500) {
      const result = await app
        .update(users)
        .set({ disabledAt: new Date() })
        .where(and(inArray(users.phone, phones.slice(i, i + 500)), isNull(users.email), isNull(users.disabledAt)))
      parentsOff += result.rowCount ?? 0
    }
  }
  io.out(`${staffOff.rowCount ?? 0} synthetic staff accounts and ${parentsOff} synthetic parent accounts disabled.`)
  io.out(
    'Left behind: the emptied LOADTEST school rows, their audit log, and the accounts (no roles). See the runbook.',
  )
  return 0
}

export async function status(app: Database, platform: PlatformDatabase, io: Io): Promise<number> {
  const found = await syntheticSchools(platform)
  if (!found.length) io.out('No synthetic schools.')
  for (const school of found) {
    const counts = await withSchool(app, school.id, async ({ tx }) => {
      const result = await tx.execute<{ students: string; registers: string; marks: string }>(
        sql`SELECT (SELECT count(*) FROM students) AS students, (SELECT count(*) FROM attendance_registers) AS registers,
                   (SELECT count(*) FROM attendance_marks) AS marks`,
      )
      return result.rows[0]!
    })
    io.out(`${school.key}: ${counts.students} students, ${counts.registers} registers, ${counts.marks} marks`)
  }
  return 0
}
