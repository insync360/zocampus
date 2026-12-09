// Local demo data for Platform → Usage & cost (Prompt 31). Development only: never on RDS, never through a tunnel, so
// a real environment's margin is never mixed with made-up messages (usageDemoAllowed).
//
// The local seed's two schools earn nothing (Aarambh is the demo school, Test School B is a draft), so this adds a
// third, "Pilot School One", and takes it live the way a real school goes live: UAT → Handover (transition_school, the
// platform owner), the go-live checklist (set_handover_item), then the school admin's sign-off (sign_off_handover),
// dated the first of last month so last month is billed in full. Nothing writes billing_starts_on directly.
//
// Then, for last month and this month: message_log rows for Aarambh and the pilot school (written as app_user inside
// withSchool, like the gateway's; fixed ids, so a re-seed adds nothing twice), last month's shared costs as the owner
// entered them (this month's are left to be carried forward), and usage recorded as the nightly job would have: once
// "on the last night of last month" and once now. Every figure on the page is then derived by the real code.
import { sql } from 'drizzle-orm'
import { HANDOVER_ITEMS } from '@shared/handover'
import { billedPaise } from '@shared/messaging'
import { istDayOf, istDayStart, monthFirstDay, monthLastDay, shiftDay, shiftMonth } from '@shared/usage'
import type { PasswordHasher } from '../../auth/password'
import { recordUsage, setInfraCost } from '../../platform/usage'
import type { Database } from '../pool'
import { withPlatform, withSchool, type PlatformDatabase } from '../school-scope'
import { seedId } from './ids'
import { loadSchool, schoolIdFor } from './load'
import { syntheticSchool } from './synthetic'
import { withAdmissionsStaff } from './admissions-demo'
import type { SeedData } from './data'
import { seedSchoolUsers } from './users'

export const PILOT_SCHOOL_KEY = 'pilot-one'

/**
 * Pilot School One as loaded: a synthetic school in UAT on the ₹10,000 plan, with the people Admissions field visits
 * need (./admissions-demo: a front office executive, a counsellor and Kiran, the sales executive).
 */
export function pilotSchool(): SeedData {
  const pilot = withAdmissionsStaff(
    syntheticSchool({ key: PILOT_SCHOOL_KEY, name: 'Pilot School One', students: 60, lifecycleState: 'uat' }),
  )
  // The address is made up (Prompt 32: an invoice needs the recipient's address).
  return {
    ...pilot,
    school: { ...pilot.school, plan: 'monthly', monthlyPricePaise: 1_000_000, address: '000 Placeholder Road' },
  }
}

/** Only a developer's own machine: development or test, a local database, no tunnel. */
export function usageDemoAllowed(input: { nodeEnv: string | undefined; onRds: boolean; remote: boolean }): boolean {
  return (input.nodeEnv === 'development' || input.nodeEnv === 'test') && !input.onRds && !input.remote
}

/** Provider prices used for the made-up messages, in paise (an SMS segment; a WhatsApp utility template). */
const SMS_PAISE = 20
const WHATSAPP_PAISE = 13
const MARKUP_PCT = 20

interface DemoMessage {
  key: string
  at: Date
  channel: 'sms' | 'whatsapp' | 'email' | 'push'
  purpose: 'circular' | 'absent_alert' | 'sign_in_code'
  costPaise: number
  billedPaise: number
}

/** A small repeatable generator, so every seed run makes the same messages. */
function sequence(seed: number): () => number {
  let state = seed
  return () => (state = (state * 1_103_515_245 + 12_345) % 2_147_483_648)
}

/** A school's messages from `from` to `to` (IST days): `scale` sets how busy it is. */
export function demoMessages(schoolKey: string, from: string, to: string, scale: number, end: Date): DemoMessage[] {
  const next = sequence(Array.from(schoolKey).reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 100_000, 17))
  const out: DemoMessage[] = []
  for (let day = from; day <= to; day = shiftDay(day, 1)) {
    const sunday = new Date(`${day}T00:00:00.000Z`).getUTCDay() === 0
    const counts = {
      sms: sunday ? 0 : (next() % 6) * scale,
      whatsapp: sunday ? 0 : (next() % 9) * scale,
      codes: 1 + (next() % 3),
      push: sunday ? scale : 6 * scale + (next() % 5),
    }
    let n = 0
    const add = (channel: DemoMessage['channel'], purpose: DemoMessage['purpose'], cost: number, billed: number) => {
      // Spread through the school day, from 08:00 IST, a few seconds apart.
      const at = new Date(istDayStart(day).getTime() + (8 * 3600 + n * 37) * 1000)
      n++
      if (at.getTime() <= end.getTime())
        out.push({ key: `${day}:${n}`, at, channel, purpose, costPaise: cost, billedPaise: billed })
    }
    for (let i = 0; i < counts.sms; i++) add('sms', 'absent_alert', SMS_PAISE, billedPaise(SMS_PAISE, MARKUP_PCT))
    for (let i = 0; i < counts.whatsapp; i++)
      add('whatsapp', 'circular', WHATSAPP_PAISE, billedPaise(WHATSAPP_PAISE, MARKUP_PCT))
    // Sign-in codes: the platform's cost, never billed to the school.
    for (let i = 0; i < counts.codes; i++) add('sms', 'sign_in_code', SMS_PAISE, 0)
    for (let i = 0; i < counts.push; i++) add('push', 'circular', 0, 0)
  }
  return out
}

async function writeMessages(
  app: Database,
  schoolKey: string,
  schoolId: string,
  messages: DemoMessage[],
): Promise<number> {
  let written = 0
  for (let i = 0; i < messages.length; i += 200) {
    const batch = messages.slice(i, i + 200)
    const values = batch.map(
      (
        m,
      ) => sql`(${seedId(schoolKey, `usage-demo:${m.key}`)}::uuid, ${schoolId}::uuid, ${m.at.toISOString()}::timestamptz,
                  ${m.channel}, ${m.purpose}, '••••0000', 'delivered', 'demo-seed', ${m.costPaise},
                  ${m.billedPaise > 0 ? MARKUP_PCT : null}::smallint, ${m.billedPaise})`,
    )
    const result = await withSchool(app, schoolId, ({ tx }) =>
      tx.execute(sql`
        INSERT INTO message_log (id, school_id, created_at, channel, purpose, recipient_masked, status, provider,
                                 provider_cost_paise, markup_pct, billed_paise)
        VALUES ${sql.join(values, sql`, `)}
        ON CONFLICT (id) DO NOTHING`),
    )
    written += result.rowCount ?? 0
  }
  return written
}

/** Takes the pilot school from UAT to Live through the real doors, once. */
async function goLive(
  app: Database,
  platform: PlatformDatabase,
  input: { schoolId: string; ownerId: string; adminUserId: string; signedAt: Date },
): Promise<boolean> {
  const { schoolId, ownerId, adminUserId, signedAt } = input
  const at = signedAt.toISOString()
  const state = await withPlatform(platform, async (tx) => {
    const { rows } = await tx.execute<{ lifecycle_state: string }>(
      sql`SELECT lifecycle_state FROM schools WHERE id = ${schoolId}`,
    )
    return rows[0]?.lifecycle_state
  })
  if (state !== 'uat' && state !== 'handover') return false
  await withPlatform(platform, async (tx) => {
    if (state === 'uat') {
      await tx.execute(sql`SELECT * FROM transition_school(${schoolId}, 'uat', 'handover', ${ownerId}, NULL,
                                                           'seed:usage-demo', ${at}::timestamptz)`)
    }
    for (const item of HANDOVER_ITEMS) {
      await tx.execute(sql`SELECT set_handover_item(${schoolId}, ${item}, true, NULL, ${ownerId}, 'seed:usage-demo',
                                                    ${at}::timestamptz)`)
    }
  })
  // As the admin themselves: sign_off_handover signs only as the transaction's actor (migration 0036).
  await withSchool(
    app,
    schoolId,
    ({ tx }) =>
      tx.execute(
        sql`SELECT * FROM sign_off_handover(${schoolId}, ${adminUserId}, 'seed:usage-demo', ${at}::timestamptz)`,
      ),
    { userId: adminUserId, role: 'admin' },
  )
  return true
}

export async function seedUsageDemo(
  app: Database,
  platform: PlatformDatabase,
  input: { now: Date; ownerId: string; hasher: PasswordHasher; staffPassword?: string },
): Promise<Record<string, number | string>> {
  const { now, ownerId } = input
  const today = istDayOf(now)
  const month = today.slice(0, 7)
  const lastMonth = shiftMonth(month, -1)
  const lastMonthStart = istDayStart(monthFirstDay(lastMonth))

  // 1. The paying school.
  const { schoolId: pilotId } = await loadSchool(app, platform, pilotSchool(), { now })
  // Its office administrator, as loaded (the loader normalises the phone), becomes the admin who signs the handover.
  const { rows: staffRows } = await withPlatform(platform, (tx) =>
    tx.execute<{ id: string; name: string; phone: string | null; email: string | null }>(
      sql`SELECT id, name, phone, email FROM staff WHERE school_id = ${pilotId} AND employee_id = 'N-001'`,
    ),
  )
  const office = staffRows[0]
  if (!office) throw new Error('usage demo: the pilot school has no office administrator')
  const { userIds } = await seedSchoolUsers(
    app,
    pilotId,
    [
      {
        name: office.name,
        email: office.email,
        phone: office.phone,
        roles: ['admin'],
        staffId: office.id,
        password: input.staffPassword,
      },
    ],
    { hasher: input.hasher, now },
  )
  const wentLive = await goLive(app, platform, {
    schoolId: pilotId,
    ownerId,
    adminUserId: userIds[0]!,
    signedAt: lastMonthStart,
  })

  // 2. Messages: last month and this month so far. Test School B, a draft, has sent nothing.
  const from = monthFirstDay(lastMonth)
  const aarambhId = schoolIdFor('aarambh')
  const messages =
    (await writeMessages(app, 'aarambh', aarambhId, demoMessages('aarambh', from, today, 3, now))) +
    (await writeMessages(app, PILOT_SCHOOL_KEY, pilotId, demoMessages(PILOT_SCHOOL_KEY, from, today, 1, now)))

  // 3. Last month's bills, as the owner would type them (audited like any entry). Only where nothing is entered yet,
  // so a re-seed never overwrites an amount typed in the console.
  const closed = await withPlatform(platform, async (tx) => {
    const { rows } = await tx.execute(sql`SELECT 1 FROM usage_months WHERE month = ${monthFirstDay(lastMonth)}::date`)
    return rows.length > 0
  })
  const entered = await withPlatform(platform, async (tx) => {
    const { rows } = await tx.execute(sql`SELECT 1 FROM platform_costs WHERE month = ${monthFirstDay(lastMonth)}::date`)
    return rows.length > 0
  })
  if (!closed && !entered) {
    const ctx = { platformUserId: ownerId, requestId: 'seed:usage-demo', now }
    await withPlatform(platform, async (tx) => {
      await setInfraCost(tx, {
        ...ctx,
        request: { month: lastMonth, category: 'aws', amountPaise: 980_000, note: 'Demo: last month’s AWS invoice' },
      })
      await setInfraCost(tx, {
        ...ctx,
        request: { month: lastMonth, category: 'other', amountPaise: 30_000, note: 'Demo: domain and email' },
      })
    })
  }

  // 4. Usage, as the nightly job records it: on the last night of last month (its facts), and now.
  const lastNight = new Date(istDayStart(monthLastDay(lastMonth)).getTime() + (23 * 60 + 55) * 60_000)
  const recorded = await withPlatform(platform, async (tx) => {
    const before = closed ? { rows: 0 } : await recordUsage(tx, { from, to: monthLastDay(lastMonth), now: lastNight })
    const current = await recordUsage(tx, { from: monthFirstDay(month), to: today, now })
    return before.rows + current.rows
  })
  return { pilotSchoolId: pilotId, wentLive: wentLive ? 1 : 0, messages, usageRows: recorded }
}
