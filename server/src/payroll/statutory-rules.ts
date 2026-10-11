// The statutory rules a school's payroll is worked out with (Prompt 30; PRD HR-5). Every rate, wage ceiling and slab
// is a row: the platform's dated defaults (platform_statutory_rules, written by migrations, append-only) and the
// school's own dated rules (statutory_rules). The rule in force in a payroll month is the version with the latest
// effective month at or before it, the school's winning a tie (shared/statutory-rules.ts ruleInForce). Professional
// tax is a state's: the platform's rows for the school's state (schools.state), or the school's own slabs.
//
// A rule in force in a locked month never changes (the route refuses it with a reason; migration 0032's trigger
// refuses it for every writer), and a locked run keeps the rules it was calculated with (payroll_runs.statutory), so
// whatever is entered here afterwards changes no month that is already locked.
//
// Repositories take a SchoolScope (withSchool); the routes decide who may call them.
import { sql } from 'drizzle-orm'
import { addMonths, monthLabel, monthOf } from '@shared/payroll'
import type {
  ApiRuleVersion,
  ApiStatutoryRules,
  ApiStatutorySettings,
  RuleChangeBody,
  RuleOrigins,
  StatutorySettingsBody,
} from '@shared/statutory'
import {
  ruleInForce,
  ruleProblem,
  STATUTORY_KINDS,
  type PtRule,
  type RuleOrigin,
  type StatutoryKind,
  type StatutoryRuleByKind,
  type StatutoryRules,
} from '@shared/statutory-rules'
import type { RunStatutory } from '../db/payroll-schema'
import type { SchoolScope } from '../db/school-scope'
import type { HrActor } from '../hr/common'
import type { Clock } from '../lib/clock'
import { istDateOf } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'

/** The school's state as its profile has it (professional tax is the state's), or null. */
export async function schoolState({ tx, schoolId }: SchoolScope): Promise<string | null> {
  const { rows } = await tx.execute<{ state: string | null }>(sql`SELECT state FROM schools WHERE id = ${schoolId}`)
  return rows[0]?.state?.trim() || null
}

interface RuleRow extends Record<string, unknown> {
  origin: RuleOrigin
  kind: StatutoryKind
  effective_month: string
  rule: unknown
  note: string | null
  by_name: string | null
  at: Date | string | null
}

/**
 * Every rule version this school reads, oldest first: the platform's (all-India for EPF and ESI; the school's state's
 * for professional tax) and its own. A stored rule that isn't a rule (it can only have been written around the API)
 * stops the read: payroll is never worked out with a figure nobody can vouch for.
 */
export async function ruleVersions(scope: SchoolScope): Promise<{ state: string | null; versions: ApiRuleVersion[] }> {
  const state = await schoolState(scope)
  const { rows } = await scope.tx.execute<RuleRow>(sql`
    SELECT 'platform' AS origin, kind, effective_month, rule, source AS note, NULL::text AS by_name,
           NULL::timestamptz AS at
      FROM platform_statutory_rules
     WHERE kind <> 'pt' OR state = ${state}
    UNION ALL
    SELECT 'school' AS origin, kind, effective_month, rule, note, created_by_name AS by_name, created_at AS at
      FROM statutory_rules
     ORDER BY effective_month, origin`)
  const versions = rows.map((r): ApiRuleVersion => {
    const rule = r.rule as StatutoryRuleByKind[StatutoryKind]
    const problem = ruleProblem(r.kind, rule)
    if (problem) {
      throw new AppError(
        'conflict',
        `The ${r.kind.toUpperCase()} rule from ${r.effective_month} can’t be read: ${problem}`,
        {
          details: { reason: 'statutory_rule_invalid', kind: r.kind, effectiveMonth: r.effective_month },
        },
      )
    }
    return {
      kind: r.kind,
      origin: r.origin,
      effectiveMonth: r.effective_month,
      rule,
      note: r.note,
      byName: r.by_name,
      on: r.at === null ? null : istDateOf(new Date(r.at)),
    }
  })
  // Professional tax is the state's: slabs the school entered for another state (its profile's state has changed
  // since) are not this state's rule. They stay on record and are not applied; a structure that carries professional
  // tax then has no rule, and the run can't be locked until the school enters this state's slabs.
  return {
    state,
    versions: versions.filter((v) => !(v.kind === 'pt' && v.origin === 'school' && (v.rule as PtRule).state !== state)),
  }
}

/** The rules in force in a payroll month, and where each came from. Pure: `versions` is ruleVersions' list. */
export function rulesFor(versions: readonly ApiRuleVersion[], month: string): RunStatutory {
  const rules: StatutoryRules = { epf: null, esi: null, pt: null }
  const origins: RuleOrigins = { epf: null, esi: null, pt: null }
  for (const kind of STATUTORY_KINDS) {
    const found = ruleInForce(
      versions.filter((v) => v.kind === kind),
      month,
    )
    if (!found) continue
    // One assignment per kind keeps each rule with its own type.
    if (kind === 'epf') rules.epf = found.rule as StatutoryRuleByKind['epf']
    else if (kind === 'esi') rules.esi = found.rule as StatutoryRuleByKind['esi']
    else rules.pt = found.rule as StatutoryRuleByKind['pt']
    origins[kind] = { origin: found.origin, effectiveMonth: found.effectiveMonth }
  }
  return { rules, origins }
}

export async function rulesInForce(
  scope: SchoolScope,
  month: string,
): Promise<RunStatutory & { state: string | null }> {
  const { state, versions } = await ruleVersions(scope)
  return { ...rulesFor(versions, month), state }
}

/** GET /payroll/statutory/rules */
export async function statutoryRules(
  scope: SchoolScope,
  today: string,
  lastLocked: string | null,
): Promise<ApiStatutoryRules> {
  const month = monthOf(today)
  const { state, versions } = await ruleVersions(scope)
  const { rules, origins } = rulesFor(versions, month)
  return {
    month,
    state,
    earliestEffectiveMonth: lastLocked ? addMonths(lastLocked, 1) : null,
    inForce: rules,
    origins,
    versions,
  }
}

/**
 * A school's own rule of a kind from a month onward (saving the same month again replaces what was saved for it).
 * Earlier versions stay, so earlier payroll months are worked out as before. Call under the payroll lock, after the
 * effective month has been checked against the latest locked run. A professional tax rule is the school's state's: it
 * is saved under the state on the school's profile, whatever the body says.
 */
export async function saveRule<K extends StatutoryKind>(
  scope: SchoolScope,
  clock: Clock,
  kind: K,
  body: RuleChangeBody<K>,
  actor: HrActor,
): Promise<{ before: StatutoryRuleByKind[K] | null; after: StatutoryRuleByKind[K]; replaced: boolean }> {
  const { state, versions } = await ruleVersions(scope)
  let rule = body.rule
  if (kind === 'pt') {
    if (!state) {
      throw new AppError('conflict', 'Set the school’s state on its profile first: professional tax is a state’s.', {
        details: { reason: 'state_missing' },
      })
    }
    rule = { ...(body.rule as PtRule), state } as StatutoryRuleByKind[K]
  }
  const problem = ruleProblem(kind, rule)
  if (problem) throw new AppError('bad_request', problem)
  const before = ruleInForce(
    versions.filter((v) => v.kind === kind),
    body.effectiveMonth,
  )
  const now = clock.now()
  const { rows } = await scope.tx.execute<{ inserted: boolean }>(sql`
    INSERT INTO statutory_rules (id, school_id, kind, effective_month, rule, note, created_by, created_by_name, created_at)
    VALUES (${uuidv7(now.getTime())}::uuid, ${scope.schoolId}::uuid, ${kind}, ${body.effectiveMonth},
            ${JSON.stringify(rule)}::jsonb, ${body.note?.trim() || null}, ${actor.userId}::uuid, ${actor.name},
            ${now.toISOString()}::timestamptz)
    ON CONFLICT ON CONSTRAINT statutory_rules_one_per_month DO UPDATE
      SET rule = EXCLUDED.rule, note = EXCLUDED.note, created_by = EXCLUDED.created_by,
          created_by_name = EXCLUDED.created_by_name, created_at = EXCLUDED.created_at
    RETURNING (xmax = 0) AS inserted`)
  return {
    before: (before?.rule as StatutoryRuleByKind[K] | undefined) ?? null,
    after: rule,
    replaced: rows[0]?.inserted === false,
  }
}

export const ruleChangeSummary = (kind: StatutoryKind, effectiveMonth: string) =>
  `${kind.toUpperCase()} rule from ${monthLabel(effectiveMonth)}`

// ── The school's registrations ──────────────────────────────────────────────────────────────────────────────────────

interface SettingsRow extends Record<string, unknown> {
  tan: string | null
  pt_registration: string | null
  updated_by_name: string | null
  updated_at: Date | string | null
}

const SELECT_SETTINGS = sql`SELECT tan, pt_registration, updated_by_name, updated_at FROM school_statutory_settings`

function toSettings(state: string | null, r: SettingsRow | undefined): ApiStatutorySettings {
  return {
    state,
    tan: r?.tan ?? null,
    ptRegistration: r?.pt_registration ?? null,
    updatedOn: r?.updated_at ? istDateOf(new Date(r.updated_at)) : null,
    updatedByName: r?.updated_by_name ?? null,
  }
}

export async function statutorySettings(scope: SchoolScope): Promise<ApiStatutorySettings> {
  const { rows } = await scope.tx.execute<SettingsRow>(SELECT_SETTINGS)
  return toSettings(await schoolState(scope), rows[0])
}

export async function saveStatutorySettings(
  scope: SchoolScope,
  body: StatutorySettingsBody,
  actor: HrActor,
): Promise<{ before: ApiStatutorySettings; after: ApiStatutorySettings }> {
  const state = await schoolState(scope)
  const { rows: old } = await scope.tx.execute<SettingsRow>(sql`${SELECT_SETTINGS} FOR UPDATE`)
  const { rows } = await scope.tx.execute<SettingsRow>(sql`
    INSERT INTO school_statutory_settings (school_id, tan, pt_registration, updated_by, updated_by_name)
    VALUES (${scope.schoolId}::uuid, ${body.tan}, ${body.ptRegistration}, ${actor.userId}::uuid, ${actor.name})
    ON CONFLICT (school_id) DO UPDATE
      SET tan = EXCLUDED.tan, pt_registration = EXCLUDED.pt_registration, updated_by = EXCLUDED.updated_by,
          updated_by_name = EXCLUDED.updated_by_name
    RETURNING tan, pt_registration, updated_by_name, updated_at`)
  return { before: toSettings(state, old[0]), after: toSettings(state, rows[0]) }
}

/** The registrations as the audit log records them (they are not secrets; the school's own numbers). */
export const settingsForAudit = (s: ApiStatutorySettings) => ({ tan: s.tan, ptRegistration: s.ptRegistration })
