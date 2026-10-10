// Fee reminders (Prompt 20; PRD FEE-9): telling the families of chosen students that fees are overdue. Everything that
// reaches a person goes through the one message gateway (src/messaging/gateway.ts), so the school's channels, its test
// mode (the UAT whitelist), the monthly cap and message_log all apply; nothing here can reach a provider.
//
// Who is reminded, decided from each account's ledger as it reads now (./readings.ts):
//   - never an account whose balance is zero or in credit, and only about something past its due date
//     (shared/fee-reports.ts reminderDues);
//   - never twice for the same instalment on the same day: each due reminded about is a fee_reminders row, unique on
//     (account, due, day). An account is reminded only if this run was the first to write at least one of its overdue
//     dues today; two requests racing each get the rows they inserted, so no account is reminded by both.
//
// What a family gets:
//   - in the app: a bell item (notice.feeReminder, the child's first name and the amount overdue) for every guardian
//     of the student who has an account, pushed to their devices (free, never capped);
//   - when the sender asked for paid channels: ONE WhatsApp or SMS per family phone (the student's first guardian),
//     naming every child of theirs this run reminds and the total overdue, as the platform's fee_reminder template in
//     the guardian's language. WhatsApp when the school has it on and the guardian uses it, else SMS if the school has
//     it (shared/circulars.ts paidChannelFor, as circulars choose).
//
// Two steps, like a circular, so nothing waits on a provider inside the request's transaction:
//   1. sendReminders (the request's transaction): writes the run, its fee_reminders rows and the bell items, and
//      enqueues the fee-reminder-send job.
//   2. dispatchReminders (the job; or the request after its commit when the queue isn't running): claims the run once
//      (dispatched_at), reads the accounts' ledgers AGAIN and drops any that paid in between, then hands the paid
//      pushes and then the paid messages to the gateway. A crash between the claim and the gateway loses that run's
//      paid messages and pushes (the bell items stay): chosen over the risk of sending twice, as for circulars.
//
// The estimate (estimateReminders) runs the same plan without writing, and prices the paid messages with the gateway's
// own estimate, so the cost shown before sending is what the send bills while the quotes hold.
import { sql } from 'drizzle-orm'
import { paidChannelFor } from '@shared/circulars'
import { rupeesOfPaise } from '@shared/fee-ledger'
import {
  BROUGHT_FORWARD_KEY,
  REFUND_DUE_KEY,
  reminderDues,
  type AccountDues,
  type ApiReminderEstimate,
  type ApiReminderRun,
  type DueKey,
  type ReminderChannel,
  type ReminderSkips,
} from '@shared/fee-reports'
import { feeReminderLink, pushLanguageOf } from '@shared/notifications'
import { parentAccountsByPhone } from '../auth/push-recipients'
import { schoolOf, type CircularDeps } from '../circulars/send'
import { withSchool, type SchoolScope } from '../db/school-scope'
import { JobQueueNotRunningError, type SchoolEnqueue } from '../jobs/enqueue'
import { uuidv7 } from '../lib/uuid'
import type { OutboundMessage } from '../messaging'
import { pushNotifications, PushRetryError } from '../notifications/push'
import { accountStudents, readDues, yearAccounts, yearPlans, type AccountRef } from './readings'
import { feeYear, type FeeActor, type FeeYear } from './setup'

/** What the dispatch needs (the circulars' deps: the gateway, the clock and the app's address for the message). */
export type ReminderDeps = Pick<CircularDeps, 'db' | 'clock' | 'log' | 'gateway' | 'config'>

/** Paid messages per gateway dispatch (each dispatch reserves its billed estimate under the cap, then sends). */
export const PAID_BATCH = 500
/** How often a batch the gateway refused before sending, and a failed round of pushes, are tried. */
const BATCH_ATTEMPTS = 3
const PUSH_ATTEMPTS = 3
const RETRY_MS = 300

interface Target {
  account: AccountRef
  studentName: string
  firstName: string
  dues: AccountDues
  /** The overdue dues this run would be the first to remind about today. */
  fresh: DueKey[]
}

interface Guardian {
  studentId: string
  id: string
  name: string
  phone: string
  email: string | null
  language: string
  hasWhatsapp: boolean
}

const noSkips = (): ReminderSkips => ({ nothing_due: 0, not_overdue: 0, already_today: 0, no_account: 0 })

/**
 * The accounts of these students that may be reminded now, and why the others may not (see the header). Reads only.
 */
async function planTargets(
  scope: SchoolScope,
  year: FeeYear,
  today: string,
  studentIds: readonly string[],
): Promise<{ targets: Target[]; skipped: ReminderSkips }> {
  const ids = [...new Set(studentIds)]
  const skipped = noSkips()
  const accounts = await yearAccounts(scope, year.id, { studentIds: ids })
  const { rows, unreadable } = await readDues(scope, accounts, await yearPlans(scope, year.id), today)
  // A student with no account this year (or one that can't be read, or not of this school) is not reminded.
  skipped.no_account = ids.length - accounts.length + unreadable
  const eligible = rows.flatMap((r) => {
    const allowed = reminderDues(r.dues)
    if (!allowed.ok) {
      skipped[allowed.why]++
      return []
    }
    return [{ ...r, keys: allowed.keys }]
  })
  if (!eligible.length) return { targets: [], skipped }
  const { rows: sent } = await scope.tx.execute<{ account_id: string; due_key: string }>(sql`
    SELECT account_id, due_key FROM fee_reminders
     WHERE sent_on = ${today}::date AND account_id = ANY(${sql.param(eligible.map((r) => r.account.id))}::uuid[])`)
  const already = new Set(sent.map((r) => `${r.account_id}:${r.due_key}`))
  const students = await accountStudents(scope, year.id)
  const targets = eligible.flatMap((r): Target[] => {
    const fresh = r.keys.filter((k) => !already.has(`${r.account.id}:${k}`))
    if (!fresh.length) {
      skipped.already_today++
      return []
    }
    const student = students.get(r.account.studentId)
    return [
      {
        account: r.account,
        studentName: student?.name ?? 'Student',
        firstName: student?.firstName ?? 'your child',
        dues: r.dues,
        fresh,
      },
    ]
  })
  return { targets, skipped }
}

/** The students' guardians, the first (primary) one first for each student. */
async function guardiansOf({ tx }: SchoolScope, studentIds: readonly string[]): Promise<Guardian[]> {
  if (!studentIds.length) return []
  const { rows } = await tx.execute<{
    student_id: string
    id: string
    name: string
    phone: string
    email: string | null
    language: string
    has_whatsapp: boolean
  }>(sql`
    SELECT sg.student_id, g.id, g.name, g.phone, g.email, g.language, g.has_whatsapp
      FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
     WHERE sg.student_id = ANY(${sql.param([...new Set(studentIds)])}::uuid[])
     ORDER BY sg.student_id, sg.is_primary DESC, g.name, g.id`)
  return rows.map((r) => ({
    studentId: r.student_id,
    id: r.id,
    name: r.name,
    phone: r.phone,
    email: r.email,
    language: r.language,
    hasWhatsapp: r.has_whatsapp,
  }))
}

/** The paid channels the school has switched on. */
async function schoolPaidChannels({ tx, schoolId }: SchoolScope): Promise<('whatsapp' | 'sms')[]> {
  const { rows } = await tx.execute<{ messaging_channels: string[] | null }>(
    sql`SELECT messaging_channels FROM schools WHERE id = ${schoolId}`,
  )
  const on = rows[0]?.messaging_channels ?? []
  return (['whatsapp', 'sms'] as const).filter((c) => on.includes(c))
}

interface Family {
  phone: string
  email: string | null
  language: string
  channel: 'whatsapp' | 'sms'
  /** The accounts this family's one message is about. */
  targets: { accountId: string; firstName: string; overduePaise: number }[]
}

/**
 * One paid message per family phone: each account goes with its student's first guardian, on the channel that
 * guardian would get (`channelOf`: planned now, or as the run recorded it).
 */
function families(
  targets: readonly { accountId: string; studentId: string; firstName: string; overduePaise: number }[],
  guardians: readonly Guardian[],
  channelOf: (accountId: string, guardian: Guardian) => 'whatsapp' | 'sms' | null,
): { families: Family[]; channelOfAccount: Map<string, ReminderChannel> } {
  const first = new Map<string, Guardian>()
  for (const g of guardians) if (!first.has(g.studentId)) first.set(g.studentId, g)
  const byPhone = new Map<string, Family>()
  const channelOfAccount = new Map<string, ReminderChannel>()
  for (const t of targets) {
    const g = first.get(t.studentId)
    const channel = g ? channelOf(t.accountId, g) : null
    channelOfAccount.set(t.accountId, channel ?? 'app')
    if (!g || !channel) continue
    const family = byPhone.get(g.phone) ?? {
      phone: g.phone,
      email: g.email,
      language: g.language,
      channel,
      targets: [],
    }
    family.targets.push({ accountId: t.accountId, firstName: t.firstName, overduePaise: t.overduePaise })
    byPhone.set(g.phone, family)
  }
  // A family's children in a stable order (the message names them).
  for (const family of byPhone.values()) {
    family.targets.sort((a, b) => a.firstName.localeCompare(b.firstName) || a.accountId.localeCompare(b.accountId))
  }
  return { families: [...byPhone.values()], channelOfAccount }
}

/** "Rs 18,400": the amount in a paid message, without the ₹ sign (which would make an English SMS a Unicode one). */
const plainRupees = (paise: number) => rupeesOfPaise(paise).replace('₹', 'Rs ')

/** A family's paid message: the platform's fee_reminder template, in the guardian's language. */
function paidMessage(family: Family, school: { name: string; url: string }): OutboundMessage {
  const students = family.targets.map((t) => t.firstName).join(', ')
  const amount = plainRupees(family.targets.reduce((s, t) => s + t.overduePaise, 0))
  return {
    channel: family.channel,
    to: family.phone,
    recipient: { phone: family.phone, email: family.email },
    purpose: 'fee_reminder',
    text: `${school.name}: school fees of ${amount} for ${students} are overdue.`,
    link: school.url,
    schoolName: school.name,
    template: { key: 'fee_reminder', vars: { school: school.name, amount, students, link: school.url } },
    language: family.language,
  }
}

/** The number a price is quoted for when nobody would get a paid message (never sent to). */
const SAMPLE_PHONE = '+919000000000'

/** POST /fees/reminders/estimate: what a send of the same body would do now (see the header). Writes nothing. */
export async function estimateReminders(
  deps: ReminderDeps,
  schoolId: string,
  today: string,
  input: { studentIds: readonly string[]; paid: boolean },
): Promise<ApiReminderEstimate> {
  const plan = await withSchool(deps.db, schoolId, async (scope) => {
    const year = await feeYear(scope)
    if (!year) return null
    const { targets, skipped } = await planTargets(scope, year, today, input.studentIds)
    const guardians = await guardiansOf(
      scope,
      targets.map((t) => t.account.studentId),
    )
    const accounts = await parentAccountsByPhone(scope, [...new Set(guardians.map((g) => g.phone))])
    const channels = input.paid ? await schoolPaidChannels(scope) : []
    return { targets, skipped, guardians, inApp: accounts.length, channels, school: await schoolOf(scope, deps.config) }
  })
  const selected = new Set(input.studentIds).size
  if (!plan) {
    return {
      selected,
      accounts: 0,
      skipped: { ...noSkips(), no_account: selected },
      inApp: 0,
      whatsapp: 0,
      sms: 0,
      notReached: 0,
      estimatedPaise: 0,
      estimatedByChannel: { whatsapp: 0, sms: 0 },
      perMessagePaise: { whatsapp: null, sms: null },
      overduePaise: 0,
    }
  }
  const grouped = families(
    plan.targets.map((t) => ({
      accountId: t.account.id,
      studentId: t.account.studentId,
      firstName: t.firstName,
      overduePaise: t.dues.overduePaise,
    })),
    plan.guardians,
    (_account, g) => paidChannelFor(plan.channels, g.hasWhatsapp),
  )
  const messages = grouped.families.map((f) => paidMessage(f, plan.school))
  const sample = paidMessage(
    {
      phone: SAMPLE_PHONE,
      email: null,
      language: 'en',
      channel: 'sms',
      targets: [{ accountId: '', firstName: 'Student', overduePaise: 1_000_000 }],
    },
    plan.school,
  )
  const estimate = await deps.gateway.estimate(messages, schoolId, sample)
  return {
    selected,
    accounts: plan.targets.length,
    skipped: plan.skipped,
    inApp: plan.inApp,
    whatsapp: estimate.sending.whatsapp,
    sms: estimate.sending.sms,
    notReached: Object.values(estimate.held).reduce((n, x) => n + (x ?? 0), 0),
    estimatedPaise: estimate.billedPaise,
    estimatedByChannel: { whatsapp: estimate.billedByChannel.whatsapp, sms: estimate.billedByChannel.sms },
    // Only the channels the sender asked for: with paid off, nothing is priced.
    perMessagePaise: input.paid ? estimate.perMessagePaise : { whatsapp: null, sms: null },
    overduePaise: plan.targets.reduce((s, t) => s + t.dues.overduePaise, 0),
  }
}

/** The bell item of an account's reminder in a run (unique per person). */
const bellKey = (runId: string, accountId: string) => `fee-reminder:${runId}:${accountId}`

export type ReminderNext = 'queued' | 'inline' | 'nothing'

/**
 * Step 1 (see the header), in the caller's transaction. Returns the run (accounts 0, id null: nobody was reminded) and
 * what happens next.
 */
export async function sendReminders(
  scope: SchoolScope,
  deps: { enqueue: SchoolEnqueue },
  input: {
    studentIds: readonly string[]
    paid: boolean
    today: string
    now: Date
    actor: FeeActor
    /** The estimate the sender was shown. */
    estimatedPaise: number
  },
): Promise<{ run: ApiReminderRun; next: ReminderNext }> {
  const { tx, schoolId } = scope
  const { today, now } = input
  const nothing = (skipped: ReminderSkips) => ({
    run: { id: null, sentOn: today, accounts: 0, skipped, inApp: 0, paidFamilies: 0, estimatedPaise: 0 },
    next: 'nothing' as const,
  })
  const year = await feeYear(scope)
  if (!year) return nothing({ ...noSkips(), no_account: new Set(input.studentIds).size })
  const { targets, skipped } = await planTargets(scope, year, today, input.studentIds)
  if (!targets.length) return nothing(skipped)

  const guardians = await guardiansOf(
    scope,
    targets.map((t) => t.account.studentId),
  )
  const channels = input.paid ? await schoolPaidChannels(scope) : []
  const planned = families(
    targets.map((t) => ({
      accountId: t.account.id,
      studentId: t.account.studentId,
      firstName: t.firstName,
      overduePaise: t.dues.overduePaise,
    })),
    guardians,
    (_account, g) => paidChannelFor(channels, g.hasWhatsapp),
  )

  const runId = uuidv7(now.getTime())
  const at = now.toISOString()
  await tx.execute(sql`
    INSERT INTO fee_reminder_runs (id, school_id, sent_on, paid, batch_id, estimated_paise, created_by,
                                   created_by_name, created_at)
    VALUES (${runId}::uuid, ${schoolId}::uuid, ${today}::date, ${input.paid}, ${uuidv7(now.getTime())}::uuid,
            ${input.estimatedPaise}, ${input.actor.userId}::uuid, ${input.actor.name}, ${at}::timestamptz)`)
  // The guard: only the dues this run is the first to write today count. A request racing this one gets the others.
  const won = new Set<string>()
  const rows = targets.flatMap((t) =>
    t.fresh.map((key) => ({
      accountId: t.account.id,
      key,
      channel: planned.channelOfAccount.get(t.account.id) ?? 'app',
    })),
  )
  for (let i = 0; i < rows.length; i += 500) {
    const values = rows.slice(i, i + 500).map((r) => {
      const instalment = r.key === BROUGHT_FORWARD_KEY || r.key === REFUND_DUE_KEY ? null : r.key
      return sql`(${uuidv7(now.getTime())}::uuid, ${schoolId}::uuid, ${runId}::uuid, ${r.accountId}::uuid, ${r.key},
                  ${instalment}::uuid, ${today}::date, ${r.channel}, ${at}::timestamptz)`
    })
    const inserted = await tx.execute<{ account_id: string }>(sql`
      INSERT INTO fee_reminders (id, school_id, run_id, account_id, due_key, instalment_id, sent_on, channel, created_at)
      VALUES ${sql.join(values, sql`, `)}
      ON CONFLICT ON CONSTRAINT fee_reminders_once_a_day DO NOTHING
      RETURNING account_id`)
    for (const r of inserted.rows) won.add(r.account_id)
  }
  const sent = targets.filter((t) => won.has(t.account.id))
  skipped.already_today += targets.length - sent.length
  if (!sent.length) {
    // Another request reminded every one of them a moment ago: this run reminded nobody, so it leaves no record.
    await tx.execute(sql`DELETE FROM fee_reminder_runs WHERE id = ${runId}::uuid`)
    return nothing(skipped)
  }

  // The bell items: every guardian of a reminded student who has an account, once per account.
  const accounts = await parentAccountsByPhone(scope, [...new Set(guardians.map((g) => g.phone))])
  const userOfPhone = new Map<string, string>()
  for (const a of accounts) if (!userOfPhone.has(a.phone)) userOfPhone.set(a.phone, a.userId)
  const items: ReturnType<typeof sql>[] = []
  const seen = new Set<string>()
  const users = new Set<string>()
  for (const t of sent) {
    for (const g of guardians) {
      if (g.studentId !== t.account.studentId) continue
      const userId = userOfPhone.get(g.phone)
      if (!userId || seen.has(`${userId}:${t.account.id}`)) continue
      seen.add(`${userId}:${t.account.id}`)
      users.add(userId)
      items.push(sql`(${uuidv7(now.getTime())}::uuid, ${schoolId}::uuid, ${userId}::uuid, 'notice.feeReminder',
                      ${JSON.stringify({ name: t.firstName, amount: rupeesOfPaise(t.dues.overduePaise) })}::jsonb,
                      ${JSON.stringify({ studentId: t.account.studentId })}::jsonb,
                      ${feeReminderLink(t.account.studentId)}, 'fin', ${pushLanguageOf(g.language)},
                      ${bellKey(runId, t.account.id)}, ${at}::timestamptz)`)
    }
  }
  for (let i = 0; i < items.length; i += 500) {
    await tx.execute(sql`
      INSERT INTO notifications (id, school_id, user_id, title_key, title_vars, params, link, module, language,
                                 dedupe_key, created_at)
      VALUES ${sql.join(items.slice(i, i + 500), sql`, `)}
      ON CONFLICT (school_id, user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`)
  }
  const paidFamilies = planned.families.filter((f) => f.targets.some((t) => won.has(t.accountId))).length
  let next: ReminderNext = 'queued'
  try {
    await deps.enqueue(scope, 'fee-reminder-send', { runId })
  } catch (error) {
    if (!(error instanceof JobQueueNotRunningError)) throw error
    next = 'inline'
  }
  return {
    run: {
      id: runId,
      sentOn: today,
      accounts: sent.length,
      skipped,
      inApp: users.size,
      paidFamilies,
      estimatedPaise: input.estimatedPaise,
    },
    next,
  }
}

export type ReminderDispatch =
  | { skipped: 'no_run' | 'already_dispatched' }
  | { accounts: number; dropped: number; messages: number; delivered: number; billedPaise: number; pushed: number }

/** Step 2 (see the header): the run's paid messages and pushes, for the accounts that still owe. */
export async function dispatchReminders(
  deps: ReminderDeps,
  schoolId: string,
  runId: string,
): Promise<ReminderDispatch> {
  const now = deps.clock.now()
  const at = now.toISOString()
  const today = deps.clock.todayIST()
  type Claimed =
    | { skipped: 'no_run' | 'already_dispatched' }
    | { batchId: string; messages: OutboundMessage[]; bellKeys: string[]; accounts: number; dropped: number }
  const claimed = await withSchool<Claimed>(deps.db, schoolId, async (scope) => {
    const { rows } = await scope.tx.execute<{ batch_id: string; paid: boolean }>(sql`
      UPDATE fee_reminder_runs SET dispatched_at = ${at}::timestamptz
       WHERE id = ${runId}::uuid AND dispatched_at IS NULL
       RETURNING batch_id, paid`)
    const run = rows[0]
    if (!run) {
      const { rows: known } = await scope.tx.execute(sql`SELECT 1 FROM fee_reminder_runs WHERE id = ${runId}::uuid`)
      return { skipped: known.length ? 'already_dispatched' : 'no_run' }
    }
    const { rows: reminded } = await scope.tx.execute<{ account_id: string; channel: ReminderChannel }>(sql`
      SELECT DISTINCT ON (account_id) account_id, channel FROM fee_reminders
       WHERE run_id = ${runId}::uuid ORDER BY account_id, (channel <> 'app') DESC`)
    const year = await feeYear(scope)
    if (!year || !reminded.length) return { batchId: run.batch_id, messages: [], bellKeys: [], accounts: 0, dropped: 0 }
    // At send time: an account that was paid since the request (its balance zero or in credit, or nothing overdue
    // any more) gets no message and no push.
    const accounts = await yearAccounts(scope, year.id, { accountIds: reminded.map((r) => r.account_id) })
    const { rows: dues } = await readDues(scope, accounts, await yearPlans(scope, year.id), today)
    const owing = dues.filter((r) => reminderDues(r.dues).ok)
    const students = await accountStudents(scope, year.id)
    const recorded = new Map(reminded.map((r) => [r.account_id, r.channel]))
    const guardians = await guardiansOf(
      scope,
      owing.map((r) => r.account.studentId),
    )
    const grouped = families(
      owing.map((r) => ({
        accountId: r.account.id,
        studentId: r.account.studentId,
        firstName: students.get(r.account.studentId)?.firstName ?? 'your child',
        overduePaise: r.dues.overduePaise,
      })),
      guardians,
      (accountId) => {
        const channel = recorded.get(accountId)
        return run.paid && (channel === 'whatsapp' || channel === 'sms') ? channel : null
      },
    )
    const school = await schoolOf(scope, deps.config)
    return {
      batchId: run.batch_id,
      messages: grouped.families.map((f) => paidMessage(f, school)),
      bellKeys: owing.map((r) => bellKey(runId, r.account.id)),
      accounts: owing.length,
      dropped: reminded.length - owing.length,
    }
  })
  if ('skipped' in claimed) return claimed

  // The pushes first (free, never capped), through Prompt 15's sender: it claims each bell item once (pushed_at) and
  // logs to message_log as fee_reminder. When some pushes fail for a passing reason it releases just those items
  // (PushRetryError), and they are tried again here; any other failure is logged and not repeated (a push that may
  // have gone is never sent again). Nothing in this phase can stop the paid messages below: what isn't pushed stays in
  // the bell.
  let pushed = 0
  try {
    for (let attempt = 1; claimed.bellKeys.length && attempt <= PUSH_ATTEMPTS; attempt++) {
      const items = await withSchool(deps.db, schoolId, async ({ tx }) => {
        const { rows } = await tx.execute<{ id: string }>(sql`
          SELECT id FROM notifications
           WHERE dedupe_key = ANY(${sql.param(claimed.bellKeys)}::text[]) AND pushed_at IS NULL`)
        return rows.map((r) => r.id)
      })
      if (!items.length) break
      try {
        pushed += (await pushNotifications(deps, schoolId, items)).delivered
        break
      } catch (error) {
        if (!(error instanceof PushRetryError) || attempt === PUSH_ATTEMPTS) throw error
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS * attempt))
      }
    }
  } catch (error) {
    deps.log.warn(
      { err: { name: (error as Error)?.name, message: (error as Error)?.message }, runId },
      'fee reminder pushes failed; the reminders stay in the bell',
    )
  }

  // The paid messages, a batch at a time. The gateway throws only BEFORE it sends anything of a batch (the school's
  // policy, its spend lock), so a batch that threw is safe to hand over again and is tried a few times. If the very
  // first batch can't be handed over, the claim is given back and the job's retry sends the run. Once any batch has
  // been handed over the claim is never given back (that batch would go twice): what is left is logged, not sent.
  let delivered = 0
  let billed = 0
  let handedOver = 0
  batches: for (let i = 0; i < claimed.messages.length; i += PAID_BATCH) {
    const batch = claimed.messages.slice(i, i + PAID_BATCH)
    for (let attempt = 1; ; attempt++) {
      try {
        const result = await deps.gateway.dispatch(batch, { scope: { schools: [schoolId] }, batchId: claimed.batchId })
        delivered += result.delivered
        billed += result.billedPaise
        handedOver += batch.length
        break
      } catch (error) {
        if (attempt < BATCH_ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, RETRY_MS * attempt))
          continue
        }
        if (handedOver === 0) {
          await withSchool(deps.db, schoolId, ({ tx }) =>
            tx.execute(sql`
              UPDATE fee_reminder_runs SET dispatched_at = NULL
               WHERE id = ${runId}::uuid AND dispatched_at = ${at}::timestamptz`),
          )
          throw error
        }
        deps.log.error(
          { err: error, runId, handedOver, notSent: claimed.messages.length - handedOver },
          'fee reminder messages could not all be handed to the gateway (the rest are not sent)',
        )
        break batches
      }
    }
  }
  await withSchool(deps.db, schoolId, ({ tx }) =>
    tx.execute(sql`
      UPDATE fee_reminder_runs SET settled_at = ${deps.clock.now().toISOString()}::timestamptz
       WHERE id = ${runId}::uuid AND settled_at IS NULL`),
  )
  return {
    accounts: claimed.accounts,
    dropped: claimed.dropped,
    messages: claimed.messages.length,
    delivered,
    billedPaise: billed,
    pushed,
  }
}
