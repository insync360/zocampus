// The school's messaging spend and the cap warning (Prompt 21; PRD COM-4), for the gateway (./gateway.ts). The rules
// themselves are pure, in shared/messaging.ts.
//
//   paidSpendThisMonth   SUM(billed_paise) of the school's message_log rows in the current IST month, plus the live
//                        spend holds of dispatches still sending. Only paid school messages ever carry a billed amount
//                        (migration 0016's CHECK), so codes and invites never count.
//   holdSpend / releaseHold  reserve a dispatch's billed estimate before it sends, release it when its rows are logged.
//   warnCapReached       the in-app warning to the school's admins (notifications, notice.messagingCap), once per IST
//                        month: its dedupe key messaging-cap-80:<YYYY-MM> makes a second attempt a no-op for each admin.
import { sql } from 'drizzle-orm'
import { formatRupeesFromPaise } from '@shared/format'
import { capUsedPct, istMonthBounds, istMonthOf } from '@shared/messaging'
import { MESSAGING_CAP_LINK } from '@shared/notifications'
import type { SchoolScope } from '../db/school-scope'
import { uuidv7 } from '../lib/uuid'
import { TRANSMIT_TIMEOUT_MS } from './outcome'

/**
 * The school's committed messaging spend in the IST month of `now`, in paise (as the school: RLS limits the rows): what
 * message_log has billed, plus the live holds of dispatches still sending (messaging_spend_holds, migration 0016).
 */
export async function paidSpendThisMonth({ tx }: SchoolScope, now: Date): Promise<number> {
  const { start, end } = istMonthBounds(now)
  const from = start.toISOString()
  const to = end.toISOString()
  const { rows } = await tx.execute<{ spent: string | number }>(sql`
    SELECT (SELECT COALESCE(sum(billed_paise), 0) FROM message_log
             WHERE created_at >= ${from}::timestamptz AND created_at < ${to}::timestamptz AND billed_paise > 0)
         + (SELECT COALESCE(sum(amount_paise), 0) FROM messaging_spend_holds
             WHERE created_at >= ${from}::timestamptz AND created_at < ${to}::timestamptz
               AND expires_at > ${now.toISOString()}::timestamptz) AS spent`)
  return Number(rows[0]?.spent ?? 0)
}

/** How long a hold outlives its dispatch's longest possible run if the dispatch never releases it (a crash). */
export const HOLD_MARGIN_MS = 60 * 60 * 1000
/** The longest a hold may last (migration 0016's CHECK). */
const HOLD_MAX_MS = 24 * 60 * 60 * 1000

/**
 * Reserves `amountPaise` of the month's cap for a dispatch about to make `sends` sequential hand-overs (each at most
 * TRANSMIT_TIMEOUT_MS), so the hold can't expire while the dispatch is still sending; deletes expired holds.
 */
export async function holdSpend(
  { tx, schoolId }: SchoolScope,
  amountPaise: number,
  now: Date,
  sends: number,
): Promise<string | null> {
  await tx.execute(sql`DELETE FROM messaging_spend_holds WHERE expires_at <= ${now.toISOString()}::timestamptz`)
  if (amountPaise <= 0) return null
  const id = uuidv7(now.getTime())
  await tx.execute(sql`
    INSERT INTO messaging_spend_holds (id, school_id, amount_paise, created_at, expires_at)
    VALUES (${id}::uuid, ${schoolId}::uuid, ${amountPaise}, ${now.toISOString()}::timestamptz,
            ${new Date(now.getTime() + Math.min(HOLD_MAX_MS, sends * TRANSMIT_TIMEOUT_MS + HOLD_MARGIN_MS)).toISOString()}::timestamptz)`)
  return id
}

/** Releases a dispatch's hold once its message_log rows (the real spend) are written in the same transaction. */
export async function releaseHold({ tx }: SchoolScope, id: string): Promise<void> {
  await tx.execute(sql`DELETE FROM messaging_spend_holds WHERE id = ${id}::uuid`)
}

/** The dedupe key of the month's warning. */
export function capWarningKey(now: Date): string {
  return `messaging-cap-80:${istMonthOf(now)}`
}

/**
 * Writes the month's cap warning to each admin of the school, once: an admin who already has this month's warning gets
 * nothing new. Returns how many new warnings were written.
 */
export async function warnCapReached(
  { tx, schoolId }: SchoolScope,
  input: { capPaise: number; spentPaise: number; now: Date },
): Promise<number> {
  const { rows: admins } = await tx.execute<{ user_id: string }>(
    sql`SELECT DISTINCT user_id FROM user_roles WHERE role = 'admin' ORDER BY user_id`,
  )
  if (!admins.length) return 0
  const at = input.now.toISOString()
  const vars = JSON.stringify({
    percent: String(capUsedPct(input.capPaise, input.spentPaise)),
    cap: formatRupeesFromPaise(input.capPaise),
  })
  const key = capWarningKey(input.now)
  // In-app only, and the console stays English (CLAUDE.md), so the admins' warning is written in English.
  const values = admins.map(
    (a) => sql`(${uuidv7(input.now.getTime())}::uuid, ${schoolId}::uuid, ${a.user_id}::uuid, 'notice.messagingCap',
                ${vars}::jsonb, '{}'::jsonb, ${MESSAGING_CAP_LINK}, 'com', 'en', ${key}, ${at}::timestamptz)`,
  )
  const inserted = await tx.execute(sql`
    INSERT INTO notifications (id, school_id, user_id, title_key, title_vars, params, link, module, language,
                               dedupe_key, created_at)
    VALUES ${sql.join(values, sql`, `)}
    ON CONFLICT (school_id, user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`)
  return inserted.rowCount ?? 0
}
