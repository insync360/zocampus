// The school's messaging spend and the cap warning (Prompt 21; PRD COM-4), for the gateway (./gateway.ts). The rules
// themselves are pure, in shared/messaging.ts.
//
//   paidSpendThisMonth   SUM(billed_paise) of the school's message_log rows in the current IST month. Only paid school
//                        messages ever carry a billed amount (migration 0017's CHECK), so codes and invites never count.
//   warnCapReached       the in-app warning to the school's admins (notifications, notice.messagingCap), once per IST
//                        month: its dedupe key messaging-cap-80:<YYYY-MM> makes a second attempt a no-op for each admin.
import { sql } from 'drizzle-orm'
import { formatRupeesFromPaise } from '@shared/format'
import { capUsedPct, istMonthBounds, istMonthOf } from '@shared/messaging'
import { MESSAGING_CAP_LINK } from '@shared/notifications'
import type { SchoolScope } from '../db/school-scope'
import { uuidv7 } from '../lib/uuid'

/** The school's billed messaging spend in the IST month of `now`, in paise (as the school: RLS limits the rows). */
export async function paidSpendThisMonth({ tx }: SchoolScope, now: Date): Promise<number> {
  const { start, end } = istMonthBounds(now)
  const { rows } = await tx.execute<{ spent: string | number }>(sql`
    SELECT COALESCE(sum(billed_paise), 0)::bigint AS spent
      FROM message_log
     WHERE created_at >= ${start.toISOString()}::timestamptz AND created_at < ${end.toISOString()}::timestamptz
       AND billed_paise > 0`)
  return Number(rows[0]?.spent ?? 0)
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
