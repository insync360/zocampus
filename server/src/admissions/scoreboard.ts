// The admissions scoreboard (native app Phase 4, lane A2; GET /admissions/scoreboard, admissions.scoreboard.view): one
// row per person who can own leads, or who did anything in the range, for an IST date range (inclusive).
//   visits           visits they recorded, captured in the range
//   leadsCreated     leads their account created in the range (field or office)
//   leadsAssigned    leads the office assigned to them in the range (the audit log's admission_lead.assign entries;
//                    not a field person taking an unassigned family by visiting it, reason field_visit)
//   followUpsOverdue their open leads (not Admitted, not Lost) whose follow-up is before today: today's state, not
//                    the range's
//   admitted         leads credited to them (admitted_owner_id) that became Admitted in the range (the audit log)
//   flaggedVisits    of their visits in the range, those with any flag
// The audit log's time is the database's own (it can't be back-dated), so the two audit-based counts follow real time.
import { sql } from 'drizzle-orm'
import type { ScoreRow } from '@shared/admissions-field'
import type { SchoolScope } from '../db/school-scope'
import { assignees } from './leads'
import { istRange } from './visit-reads'

export async function scoreboard(
  scope: SchoolScope,
  range: { from: string; to: string },
  today: string,
): Promise<ScoreRow[]> {
  // The raw column against the range's IST bounds, so the (school_id, …, time) indexes can be used.
  const { start, end } = istRange(range.from, range.to)
  const inRange = (col: ReturnType<typeof sql>) => sql`${col} >= ${start} AND ${col} < ${end}`
  const { rows } = await scope.tx.execute<{
    staff_id: string
    name: string
    visits: number
    flagged: number
    created: number
    assigned: number
    overdue: number
    admitted: number
  }>(sql`
    WITH v AS (
      SELECT visited_by AS staff_id, count(*)::int AS visits,
             count(*) FILTER (WHERE cardinality(flags) > 0)::int AS flagged
        FROM admission_visits WHERE ${inRange(sql`captured_at`)} GROUP BY visited_by
    ), c AS (
      SELECT st.id AS staff_id, count(*)::int AS created
        FROM admission_leads l JOIN staff st ON st.school_id = l.school_id AND st.user_id = l.created_by
       WHERE ${inRange(sql`l.created_at`)} GROUP BY st.id
    ), a AS (
      SELECT (after ->> 'ownerId')::uuid AS staff_id, count(DISTINCT entity_id)::int AS assigned
        FROM audit_log
       WHERE action = 'admission_lead.assign' AND after ->> 'ownerId' IS NOT NULL
         AND after ->> 'reason' IS DISTINCT FROM 'field_visit' AND ${inRange(sql`occurred_at`)}
       GROUP BY 1
    ), o AS (
      SELECT owner_id AS staff_id, count(*)::int AS overdue FROM admission_leads
       WHERE owner_id IS NOT NULL AND anonymised_at IS NULL AND stage NOT IN ('admitted', 'lost')
         AND next_follow_up < ${today}::date
       GROUP BY owner_id
    ), d AS (
      SELECT l.admitted_owner_id AS staff_id, count(*)::int AS admitted
        FROM admission_leads l
       WHERE l.stage = 'admitted' AND l.admitted_owner_id IS NOT NULL
         AND EXISTS (SELECT 1 FROM audit_log g
                      WHERE g.entity_type = 'admission_lead' AND g.entity_id = l.id
                        AND g.action = 'admission_lead.stage' AND g.after ->> 'stage' = 'admitted'
                        AND ${inRange(sql`g.occurred_at`)})
       GROUP BY l.admitted_owner_id
    ), people AS (
      SELECT staff_id FROM v UNION SELECT staff_id FROM c UNION SELECT staff_id FROM a
      UNION SELECT staff_id FROM o UNION SELECT staff_id FROM d
    )
    SELECT p.staff_id, st.name, coalesce(v.visits, 0) AS visits, coalesce(v.flagged, 0) AS flagged,
           coalesce(c.created, 0) AS created, coalesce(a.assigned, 0) AS assigned,
           coalesce(o.overdue, 0) AS overdue, coalesce(d.admitted, 0) AS admitted
      FROM people p JOIN staff st ON st.id = p.staff_id
      LEFT JOIN v ON v.staff_id = p.staff_id LEFT JOIN c ON c.staff_id = p.staff_id
      LEFT JOIN a ON a.staff_id = p.staff_id LEFT JOIN o ON o.staff_id = p.staff_id
      LEFT JOIN d ON d.staff_id = p.staff_id`)
  const byId = new Map<string, ScoreRow>(
    rows.map((r) => [
      r.staff_id,
      {
        personId: r.staff_id,
        name: r.name,
        visits: r.visits,
        leadsCreated: r.created,
        leadsAssigned: r.assigned,
        followUpsOverdue: r.overdue,
        admitted: r.admitted,
        flaggedVisits: r.flagged,
      },
    ]),
  )
  // Everyone who can own leads has a row, zeros included.
  for (const a of await assignees(scope)) {
    if (!byId.has(a.id)) {
      byId.set(a.id, {
        personId: a.id,
        name: a.name,
        visits: 0,
        leadsCreated: 0,
        leadsAssigned: 0,
        followUpsOverdue: 0,
        admitted: 0,
        flaggedVisits: 0,
      })
    }
  }
  return [...byId.values()].sort((x, y) => x.name.localeCompare(y.name) || x.personId.localeCompare(y.personId))
}
