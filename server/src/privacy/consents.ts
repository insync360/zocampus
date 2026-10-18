// Consent (Prompt 35; PRD CMP-1): what each guardian said about each optional use, and the checks the rest of the
// server asks before a photo is shown or a paid message goes out. Every function takes the caller's SchoolScope.
//
// consent_events is append-only: an answer is a new row, and "the consent" is the latest row per guardian, purpose and
// (for photographs and location) child. A guardian is the person behind a phone number: one person can have several
// guardian rows in a school (a sibling admitted later), so an answer about the guardian's own channels (SMS,
// WhatsApp) is written on every row with that phone, and read back as the latest across them.
import { sql } from 'drizzle-orm'
import {
  CHILD_PURPOSES,
  GUARDIAN_PURPOSES,
  NO_CONSENT,
  applicablePurposes,
  childConsentEffect,
  type ChildConsentEffect,
  type ChildConsentView,
  consentPending,
  decisionFor,
  isChildPurpose,
  type ConsentDecision,
  type ConsentMethod,
  type ConsentOverview,
  type ConsentPurpose,
  type ConsentState,
  type StudentConsentRow,
} from '@shared/privacy'
import { CURRENT_NOTICE_VERSION, currentNotice } from '@shared/privacy-notice'
import { effectiveModules, parseModuleSwitches } from '@shared/modules'
import type { SchoolScope } from '../db/school-scope'
import { istDateOf } from '../lib/clock'
import { AppError } from '../lib/errors'
import { uuidv7 } from '../lib/uuid'

/** The optional uses this school asks about (shared/privacy.ts applicablePurposes). */
export async function schoolPurposes({ tx, schoolId }: SchoolScope): Promise<ConsentPurpose[]> {
  const { rows } = await tx.execute<{ messaging_channels: string[] | null; settings: unknown; is_demo: boolean }>(
    sql`SELECT messaging_channels, settings, is_demo FROM schools WHERE id = ${schoolId}`,
  )
  const school = rows[0]
  if (!school) return []
  const saved = parseModuleSwitches((school.settings as { modules?: unknown } | null)?.modules)
  return applicablePurposes({
    messagingChannels: school.messaging_channels ?? [],
    operationsOn: effectiveModules(saved, school.is_demo).ops,
  })
}

export type GuardianRow = {
  id: string
  name: string
  phone: string
  language: string
}

/** Every guardian row of the person behind a phone (not ones an erasure left as a shell). */
export async function guardiansByPhone({ tx }: SchoolScope, phone: string): Promise<GuardianRow[]> {
  const { rows } = await tx.execute<GuardianRow>(sql`
    SELECT id, name, phone, language FROM guardians WHERE phone = ${phone} AND erased_at IS NULL ORDER BY id`)
  return rows
}

/** The guardian row and every other row of the same person (same phone). */
export async function guardianPerson({ tx }: SchoolScope, guardianId: string): Promise<GuardianRow[]> {
  const { rows } = await tx.execute<GuardianRow>(sql`
    SELECT g.id, g.name, g.phone, g.language FROM guardians g
     WHERE g.erased_at IS NULL
       AND g.phone = (SELECT phone FROM guardians WHERE id = ${guardianId}::uuid AND erased_at IS NULL)
     ORDER BY (g.id = ${guardianId}::uuid) DESC, g.id`)
  return rows
}

export interface ChildLink {
  studentId: string
  guardianId: string
  name: string
  admissionNo: string
  status: string
}

/** The children linked to these guardian rows (every status: a parent may ask about a child who has left). */
export async function childrenOfGuardians({ tx }: SchoolScope, guardianIds: readonly string[]): Promise<ChildLink[]> {
  if (!guardianIds.length) return []
  const { rows } = await tx.execute<{
    student_id: string
    guardian_id: string
    first_name: string
    last_name: string | null
    admission_no: string
    status: string
  }>(sql`
    SELECT DISTINCT ON (s.id) s.id AS student_id, sg.guardian_id, s.first_name, s.last_name, s.admission_no, s.status
      FROM student_guardians sg
      JOIN students s ON s.school_id = sg.school_id AND s.id = sg.student_id
     WHERE sg.guardian_id = ANY(${sql.param([...guardianIds])}::uuid[])
     ORDER BY s.id, sg.is_primary DESC, sg.guardian_id`)
  return rows
    .map((r) => ({
      studentId: r.student_id,
      guardianId: r.guardian_id,
      name: [r.first_name, r.last_name].filter(Boolean).join(' '),
      admissionNo: r.admission_no,
      status: r.status,
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

type LatestRow = {
  guardian_id: string
  student_id: string | null
  purpose: ConsentPurpose
  decision: ConsentDecision
  decided_at: Date | string
  method: ConsentMethod
  notice_version: string
  /** The order answers were recorded in (an identity column): the latest answer is the highest. */
  seq: string | number
  /** A paper answer: the day the form was signed. */
  signed_on: string | null
}

const iso = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString()

const stateOf = (r: LatestRow): ConsentState => ({
  decision: r.decision,
  decidedAt: iso(r.decided_at),
  method: r.method,
  noticeVersion: r.notice_version,
})

/** Each guardian row's latest answer per purpose and child. */
async function latestAnswers({ tx }: SchoolScope, guardianIds: readonly string[]): Promise<LatestRow[]> {
  if (!guardianIds.length) return []
  const { rows } = await tx.execute<LatestRow>(sql`
    SELECT DISTINCT ON (guardian_id, student_id, purpose)
           guardian_id, student_id, purpose, decision, decided_at, method, notice_version, seq,
           signed_on::text AS signed_on
      FROM consent_events
     WHERE guardian_id = ANY(${sql.param([...guardianIds])}::uuid[])
     ORDER BY guardian_id, student_id, purpose, seq DESC`)
  return rows
}

const newest = (rows: readonly LatestRow[]): LatestRow | undefined =>
  [...rows].sort((a, b) => Number(b.seq) - Number(a.seq))[0]

/** What the person behind these guardian rows has said: their own channels, and per child. */
export async function consentsOfPerson(
  scope: SchoolScope,
  guardians: readonly GuardianRow[],
  purposes: readonly ConsentPurpose[],
): Promise<{
  mine: Partial<Record<ConsentPurpose, ConsentState>>
  children: (ChildLink & {
    consents: Partial<Record<ConsentPurpose, ConsentState>>
    effect: Partial<Record<ConsentPurpose, ChildConsentView>>
  })[]
  pending: boolean
}> {
  const ids = guardians.map((g) => g.id)
  const [links, latest] = [await childrenOfGuardians(scope, ids), await latestAnswers(scope, ids)]
  const mine: Partial<Record<ConsentPurpose, ConsentState>> = {}
  for (const purpose of purposes.filter((p) => !isChildPurpose(p))) {
    const row = newest(latest.filter((r) => r.purpose === purpose && r.student_id === null))
    mine[purpose] = row ? stateOf(row) : NO_CONSENT
  }
  const children = links
    .filter((link) => link.status === 'active')
    .map((link) => {
      const consents: Partial<Record<ConsentPurpose, ConsentState>> = {}
      for (const purpose of purposes.filter(isChildPurpose)) {
        const row = newest(latest.filter((r) => r.purpose === purpose && r.student_id === link.studentId))
        consents[purpose] = row ? stateOf(row) : NO_CONSENT
      }
      return { ...link, consents }
    })
  // What is in effect for each child, from every parent's answer: this person's own answer is shown apart.
  const mine_phones = new Set(guardians.map((g) => g.phone))
  const effects = new Map<string, Partial<Record<ConsentPurpose, ChildConsentView>>>()
  for (const purpose of purposes.filter(isChildPurpose)) {
    const all = await childConsentEffects(
      scope,
      children.map((c) => c.studentId),
      purpose as (typeof CHILD_PURPOSES)[number],
    )
    for (const child of children) {
      const entry = all.get(child.studentId)
      if (!entry) continue
      const others = entry.parents.filter((p) => !mine_phones.has(p.phone))
      const view = effects.get(child.studentId) ?? {}
      view[purpose] = {
        allowed: entry.effect.allowed,
        othersAgreed: others.filter((p) => p.decision === 'granted').map((p) => p.name),
        othersRefused: others.filter((p) => p.decision === 'declined' || p.decision === 'withdrawn').map((p) => p.name),
        othersNotAnswered: others.filter((p) => p.decision === null).map((p) => p.name),
      }
      effects.set(child.studentId, view)
    }
  }
  const pending =
    Object.values(mine).some((s) => consentPending(s, CURRENT_NOTICE_VERSION)) ||
    children.some((c) => Object.values(c.consents).some((s) => consentPending(s, CURRENT_NOTICE_VERSION)))
  return { mine, children: children.map((c) => ({ ...c, effect: effects.get(c.studentId) ?? {} })), pending }
}

export interface AnswerInput {
  purpose: ConsentPurpose
  studentId?: string
  granted: boolean
}

export interface RecordContext {
  method: ConsentMethod
  noticeVersion: string
  language: string
  recordedBy: string
  recordedByName: string
  decidedAt: Date
  ipHash?: string | null
  form?: { key: string; name: string; type: string; size: number; signedOn: string }
}

export interface RecordedAnswer {
  purpose: ConsentPurpose
  studentId: string | null
  decision: ConsentDecision
  previous: ConsentDecision | null
}

/**
 * Writes the answers of one person (their guardian rows). An answer that repeats the latest one under the same notice
 * writes nothing. Refuses a purpose the school doesn't ask about and a child who isn't theirs.
 */
export async function recordAnswers(
  scope: SchoolScope,
  guardians: readonly GuardianRow[],
  answers: readonly AnswerInput[],
  ctx: RecordContext,
): Promise<RecordedAnswer[]> {
  if (!guardians.length) throw new AppError('forbidden', "You don't have permission to do that.")
  const purposes = await schoolPurposes(scope)
  const ids = guardians.map((g) => g.id)
  const links = await childrenOfGuardians(scope, ids)
  const latest = await latestAnswers(scope, ids)
  const seen = new Set<string>()
  const recorded: RecordedAnswer[] = []
  for (const answer of answers) {
    const child = isChildPurpose(answer.purpose)
    const invalid = (path: string, message: string) =>
      new AppError('validation_failed', message, { details: [{ path, message, code: 'custom' }] })
    if (!purposes.includes(answer.purpose)) throw invalid('answers', 'The school does not ask about that.')
    if (child !== Boolean(answer.studentId)) {
      throw invalid('answers', child ? 'Say which child the answer is about.' : 'That answer is not about a child.')
    }
    const key = `${answer.purpose}:${answer.studentId ?? ''}`
    if (seen.has(key)) throw invalid('answers', 'Give one answer for each choice.')
    seen.add(key)
    const link = child ? links.find((l) => l.studentId === answer.studentId) : undefined
    if (child && !link) throw new AppError('forbidden', "You don't have permission to do that.")
    const previous = newest(
      latest.filter((r) => r.purpose === answer.purpose && r.student_id === (answer.studentId ?? null)),
    )
    // A form signed BEFORE the answer already on record is older news: it can't undo what the parent said since
    // (a refusal in the app last week is not overturned by an admission form from June found in a drawer).
    // The day the answer on record was GIVEN: a paper answer's own signing day (not the day the office keyed it in,
    // so a mis-keyed form can be entered again), an in-app answer's day.
    const givenOn = previous
      ? previous.method === 'paper' && previous.signed_on
        ? previous.signed_on
        : istDateOf(new Date(previous.decided_at))
      : null
    if (ctx.method === 'paper' && ctx.form && givenOn && ctx.form.signedOn < givenOn) {
      throw new AppError(
        'conflict',
        `A newer answer about ${currentNotice().text.en.purposes[answer.purpose].label.toLowerCase()} is already recorded (given on ${givenOn}). A form signed before that day can’t replace it: leave that answer off this form.`,
      )
    }
    const decision = decisionFor(answer.granted, previous?.decision ?? null)
    const same =
      previous &&
      (previous.decision === 'granted') === answer.granted &&
      previous.notice_version === ctx.noticeVersion &&
      ctx.method === 'app'
    if (same) continue
    // A child's answer goes on the guardian row linked to that child; the guardian's own channels on every row of
    // the person, so whichever row a later lookup starts from finds it.
    const targets = child ? [link!.guardianId] : ids
    for (const guardianId of targets) {
      await scope.tx.execute(sql`
        INSERT INTO consent_events (id, school_id, guardian_id, student_id, purpose, decision, notice_version, language,
                                    method, recorded_by, recorded_by_name, ip_hash, form_key, form_name, form_type,
                                    form_size, signed_on, decided_at)
        VALUES (${uuidv7(ctx.decidedAt.getTime())}::uuid, ${scope.schoolId}::uuid, ${guardianId}::uuid,
                ${answer.studentId ?? null}::uuid, ${answer.purpose}, ${decision}, ${ctx.noticeVersion},
                ${ctx.language}, ${ctx.method}, ${ctx.recordedBy}::uuid, ${ctx.recordedByName},
                ${ctx.method === 'app' ? (ctx.ipHash ?? null) : null}, ${ctx.form?.key ?? null},
                ${ctx.form?.name ?? null}, ${ctx.form?.type ?? null}, ${ctx.form?.size ?? null},
                ${ctx.form?.signedOn ?? null}::date, ${ctx.decidedAt.toISOString()}::timestamptz)`)
    }
    recorded.push({
      purpose: answer.purpose,
      studentId: answer.studentId ?? null,
      decision,
      previous: previous?.decision ?? null,
    })
  }
  return recorded
}

// ── The checks other modules ask ────────────────────────────────────────────────────────────────────────────────────

/**
 * Each student's linked parents (a person, by phone, counted once; erased shells left out), with their latest answer
 * for the purpose (null: not answered), and the effect (shared/privacy.ts childConsentEffect).
 */
export async function childConsentEffects(
  { tx }: SchoolScope,
  studentIds: readonly string[],
  purpose: (typeof CHILD_PURPOSES)[number],
): Promise<
  Map<
    string,
    { parents: { phone: string; name: string; decision: ConsentDecision | null }[]; effect: ChildConsentEffect }
  >
> {
  const out = new Map<
    string,
    { parents: { phone: string; name: string; decision: ConsentDecision | null }[]; effect: ChildConsentEffect }
  >()
  if (!studentIds.length) return out
  const { rows } = await tx.execute<{
    student_id: string
    phone: string
    name: string
    decision: ConsentDecision | null
  }>(sql`
    SELECT DISTINCT ON (sg.student_id, g.phone) sg.student_id, g.phone, g.name,
           (SELECT e.decision FROM consent_events e
              JOIN guardians eg ON eg.school_id = e.school_id AND eg.id = e.guardian_id
             WHERE e.school_id = sg.school_id AND e.student_id = sg.student_id AND e.purpose = ${purpose}
               AND eg.phone = g.phone
             ORDER BY e.seq DESC LIMIT 1) AS decision
      FROM student_guardians sg
      JOIN guardians g ON g.school_id = sg.school_id AND g.id = sg.guardian_id
     WHERE sg.student_id = ANY(${sql.param([...studentIds])}::uuid[]) AND g.erased_at IS NULL
     ORDER BY sg.student_id, g.phone, g.name`)
  for (const id of studentIds) {
    const parents = rows
      .filter((r) => r.student_id === id)
      .map((r) => ({ phone: r.phone, name: r.name, decision: r.decision }))
    out.set(id, { parents, effect: childConsentEffect(parents) })
  }
  return out
}

/**
 * The students (of these) for whom a use about the child may go ahead: at least one linked parent agreed and none
 * said no (shared/privacy.ts childConsentEffect). No answer at all means no.
 */
export async function childPurposeAllowed(
  scope: SchoolScope,
  studentIds: readonly string[],
  purpose: (typeof CHILD_PURPOSES)[number],
): Promise<Set<string>> {
  const effects = await childConsentEffects(scope, studentIds, purpose)
  return new Set(studentIds.filter((id) => effects.get(id)?.effect.allowed === true))
}

export async function photographsAllowed(scope: SchoolScope, studentId: string): Promise<boolean> {
  return (await childPurposeAllowed(scope, [studentId], 'photographs')).has(studentId)
}

/**
 * For the message gateway: of these phones, the ones that belong to a guardian of the school who has NOT agreed to the
 * paid channel (no answer, declined or withdrawn), as "<channel>:<phone>". A phone that is no guardian's (a staff
 * member, a number typed into a circular) is not held back here: the consent asked for is the guardian's.
 */
export async function paidChannelsWithoutConsent({ tx }: SchoolScope, phones: readonly string[]): Promise<Set<string>> {
  if (!phones.length) return new Set()
  const { rows } = await tx.execute<{ phone: string; purpose: string | null; decision: ConsentDecision | null }>(sql`
    WITH people AS (
      SELECT DISTINCT phone FROM guardians WHERE phone = ANY(${sql.param([...phones])}::text[]) AND erased_at IS NULL
    ), latest AS (
      SELECT DISTINCT ON (g.phone, e.purpose) g.phone, e.purpose, e.decision
        FROM guardians g
        JOIN consent_events e ON e.school_id = g.school_id AND e.guardian_id = g.id
       WHERE g.phone = ANY(${sql.param([...phones])}::text[]) AND e.student_id IS NULL
         AND e.purpose = ANY(${sql.param([...GUARDIAN_PURPOSES])}::text[])
       ORDER BY g.phone, e.purpose, e.seq DESC
    )
    SELECT p.phone, l.purpose, l.decision FROM people p LEFT JOIN latest l ON l.phone = p.phone`)
  const granted = new Set(rows.filter((r) => r.decision === 'granted').map((r) => `${r.purpose}:${r.phone}`))
  const blocked = new Set<string>()
  for (const phone of new Set(rows.map((r) => r.phone))) {
    for (const channel of GUARDIAN_PURPOSES) if (!granted.has(`${channel}:${phone}`)) blocked.add(`${channel}:${phone}`)
  }
  return blocked
}

// ── The school's view ───────────────────────────────────────────────────────────────────────────────────────────────

export async function consentOverview(
  scope: SchoolScope,
  input: { q?: string; filter?: 'all' | 'waiting' | 'refused'; includeLeft?: boolean; page: number; pageSize: number },
): Promise<ConsentOverview> {
  const { tx } = scope
  const purposes = await schoolPurposes(scope)
  const childPurposes = purposes.filter(isChildPurpose)
  const q = input.q?.trim() ? `%${input.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null
  // A student "has an answer" once any guardian answered any question about them.
  const answered = sql`EXISTS (SELECT 1 FROM consent_events e WHERE e.school_id = s.school_id AND e.student_id = s.id)`
  const refused = sql`EXISTS (
    SELECT 1 FROM (
      SELECT DISTINCT ON (e.guardian_id, e.purpose) e.decision
        FROM consent_events e WHERE e.school_id = s.school_id AND e.student_id = s.id
       ORDER BY e.guardian_id, e.purpose, e.seq DESC
    ) l WHERE l.decision <> 'granted')`
  const where = sql`${input.includeLeft ? sql`TRUE` : sql`s.status = 'active'`} AND s.erased_at IS NULL
    ${q ? sql`AND (s.first_name || ' ' || coalesce(s.last_name, '') ILIKE ${q} OR s.admission_no ILIKE ${q})` : sql``}
    ${input.filter === 'waiting' ? sql`AND NOT ${answered}` : sql``}
    ${input.filter === 'refused' ? sql`AND ${refused}` : sql``}`
  const { rows: totals } = await tx.execute<{ students: number; answered: number; listed: number }>(sql`
    SELECT (SELECT count(*)::int FROM students s WHERE s.status = 'active' AND s.erased_at IS NULL) AS students,
           (SELECT count(*)::int FROM students s WHERE s.status = 'active' AND s.erased_at IS NULL AND ${answered})
             AS answered,
           (SELECT count(*)::int FROM students s WHERE ${where}) AS listed`)
  const { rows: withdrawn } = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM (
      SELECT DISTINCT ON (guardian_id, student_id, purpose) decision FROM consent_events
       ORDER BY guardian_id, student_id, purpose, seq DESC
    ) l WHERE l.decision = 'withdrawn'`)
  const { rows: students } = await tx.execute<{
    id: string
    first_name: string
    last_name: string | null
    admission_no: string
    section: string | null
  }>(sql`
    SELECT s.id, s.first_name, s.last_name, s.admission_no,
           (SELECT c.name || '-' || sec.name
              FROM enrolments e
              JOIN academic_years y ON y.school_id = e.school_id AND y.id = e.academic_year_id AND y.is_current
              JOIN sections sec ON sec.school_id = e.school_id AND sec.id = e.section_id
              JOIN classes c ON c.school_id = sec.school_id AND c.id = sec.class_id
             WHERE e.school_id = s.school_id AND e.student_id = s.id AND e.status = 'active'
             ORDER BY e.starts_on DESC LIMIT 1) AS section
      FROM students s
     WHERE ${where}
     ORDER BY s.first_name, s.last_name, s.id
     LIMIT ${input.pageSize} OFFSET ${(input.page - 1) * input.pageSize}`)
  const studentIds = students.map((s) => s.id)
  const { rows: links } = studentIds.length
    ? await tx.execute<{ student_id: string; guardian_id: string; name: string; relation: string }>(sql`
        SELECT sg.student_id, g.id AS guardian_id, g.name, sg.relation
          FROM student_guardians sg
          JOIN guardians g ON g.school_id = sg.school_id AND g.id = sg.guardian_id
         WHERE sg.student_id = ANY(${sql.param(studentIds)}::uuid[]) AND g.erased_at IS NULL
         ORDER BY sg.is_primary DESC, g.name, g.id`)
    : { rows: [] }
  // A guardian's own channels are read across every row of the person, so the latest by phone.
  const guardianIds = [...new Set(links.map((l) => l.guardian_id))]
  const latest = await latestAnswers(scope, guardianIds)
  const { rows: channels } = guardianIds.length
    ? await tx.execute<LatestRow & { for_guardian: string }>(sql`
        SELECT DISTINCT ON (me.id, e.purpose) me.id AS for_guardian, e.guardian_id, e.student_id, e.purpose,
               e.decision, e.decided_at, e.method, e.notice_version, e.seq
          FROM guardians me
          JOIN guardians same ON same.school_id = me.school_id AND same.phone = me.phone
          JOIN consent_events e ON e.school_id = same.school_id AND e.guardian_id = same.id AND e.student_id IS NULL
         WHERE me.id = ANY(${sql.param(guardianIds)}::uuid[])
         ORDER BY me.id, e.purpose, e.seq DESC`)
    : { rows: [] }
  const allowed = new Map<ConsentPurpose, Set<string>>()
  for (const purpose of CHILD_PURPOSES) {
    if (childPurposes.includes(purpose)) allowed.set(purpose, await childPurposeAllowed(scope, studentIds, purpose))
  }
  const rows: StudentConsentRow[] = students.map((s) => ({
    studentId: s.id,
    name: [s.first_name, s.last_name].filter(Boolean).join(' '),
    admissionNo: s.admission_no,
    section: s.section,
    guardians: links
      .filter((l) => l.student_id === s.id)
      .map((l) => {
        const consents: Partial<Record<ConsentPurpose, ConsentState>> = {}
        for (const purpose of purposes) {
          const row = isChildPurpose(purpose)
            ? latest.find((r) => r.guardian_id === l.guardian_id && r.student_id === s.id && r.purpose === purpose)
            : channels.find((r) => r.for_guardian === l.guardian_id && r.purpose === purpose)
          consents[purpose] = row ? stateOf(row) : NO_CONSENT
        }
        return { guardianId: l.guardian_id, name: l.name, relation: l.relation, consents }
      }),
    allowed: Object.fromEntries(childPurposes.map((p) => [p, allowed.get(p)?.has(s.id) ?? false])),
  }))
  const notice = currentNotice()
  return {
    purposes,
    notice: { version: notice.version, status: notice.status },
    summary: {
      students: totals[0]?.students ?? 0,
      answered: totals[0]?.answered ?? 0,
      waiting: (totals[0]?.students ?? 0) - (totals[0]?.answered ?? 0),
      withdrawn: withdrawn[0]?.n ?? 0,
    },
    rows,
    total: totals[0]?.listed ?? 0,
    page: input.page,
    pageSize: input.pageSize,
  }
}

/** A student's whole consent history, oldest first (the export, and the summary an erasure keeps). */
export async function consentHistory(
  { tx }: SchoolScope,
  filter: { studentIds: readonly string[]; guardianIds: readonly string[] },
): Promise<
  {
    purpose: string
    studentId: string | null
    guardianId: string
    decision: string
    decidedAt: string
    method: string
    noticeVersion: string
    language: string
  }[]
> {
  const { rows } = await tx.execute<{
    purpose: string
    student_id: string | null
    guardian_id: string
    decision: string
    decided_at: Date | string
    method: string
    notice_version: string
    language: string
  }>(sql`
    SELECT purpose, student_id, guardian_id, decision, decided_at, method, notice_version, language
      FROM consent_events
     WHERE student_id = ANY(${sql.param([...filter.studentIds])}::uuid[])
        OR (student_id IS NULL AND guardian_id = ANY(${sql.param([...filter.guardianIds])}::uuid[]))
     ORDER BY seq`)
  return rows.map((r) => ({
    purpose: r.purpose,
    studentId: r.student_id,
    guardianId: r.guardian_id,
    decision: r.decision,
    decidedAt: iso(r.decided_at),
    method: r.method,
    noticeVersion: r.notice_version,
    language: r.language,
  }))
}
