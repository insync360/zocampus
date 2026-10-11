// Pure reading helpers for the year rollover wizard (Prompt 34): what the plan lets the office choose, what stands
// between the plan and the commit, and what a refused commit said. No React, no stores: unit-tested as they are.
import type { ApiPlanStudent, ApiRolloverCheck, ApiRolloverPlan, RolloverAction, RolloverDecision } from '@shared/rollover'
import { ApiError } from '@/lib/api'

/** PUT /rollover/decisions takes up to this many decisions a call. */
export const DECISIONS_PER_CALL = 500

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/** Leave is counted in half days; people read days ("7.5"). */
export function daysOfHalfDays(halfDays: number): string {
  return String(halfDays / 2)
}

export const ACTION_LABEL: Record<RolloverAction, string> = {
  promote: 'Promote',
  detain: 'Detain',
  graduate: 'Graduates',
  leave: 'Leaves',
  placed: 'Already placed',
}

/** The class part of a section label: "10-B" → "10" (class names may themselves carry a hyphen: "Pre-KG-A" → "Pre-KG"). */
export function classOfLabel(label: string): string {
  const cut = label.lastIndexOf('-')
  return cut < 0 ? label : label.slice(0, cut)
}

/**
 * The class a student would be in next year under a decision: the next class when promoted, the same class when
 * detained. Null when there is none (the last class promotes to nothing: they graduate), or it can't be told.
 */
export function targetClassName(plan: Pick<ApiRolloverPlan, 'classes'>, student: Pick<ApiPlanStudent, 'fromLabel'>, action: RolloverDecision): string | null {
  if (action === 'leave') return null
  const from = classOfLabel(student.fromLabel)
  if (action === 'detain') return from
  return plan.classes.find((c) => c.className === from)?.toClassName ?? null
}

/** The new year's sections a student may be put in under a decision: those of the class they would be in. */
export function sectionChoices(
  plan: Pick<ApiRolloverPlan, 'classes' | 'sections'>,
  student: Pick<ApiPlanStudent, 'fromLabel'>,
  action: RolloverDecision,
): { id: string; label: string }[] {
  const className = targetClassName(plan, student, action)
  if (!className) return []
  return plan.sections.filter((s) => s.className === className).map((s) => ({ id: s.id, label: s.label }))
}

/** Whether the office decides for this student at all (someone graduating by class or already placed isn't decided here). */
export function canDecide(student: Pick<ApiPlanStudent, 'action'>): boolean {
  return student.action !== 'placed'
}

/** What happens to a student, in words (the Promotions table's "To" column). */
export function outcomeText(student: Pick<ApiPlanStudent, 'action' | 'toLabel' | 'problem' | 'fromLabel'>): string {
  if (student.problem === 'no_section') return 'No section for them in the new year'
  switch (student.action) {
    case 'graduate':
      return 'Graduates: this is the last class'
    case 'leave':
      return 'Leaves the school at the end of the year'
    case 'placed':
      return `Already placed in ${student.toLabel ?? 'a class'} for the new year`
    case 'detain':
      return student.toLabel ? `Stays in class: ${student.toLabel}` : 'Stays in the same class'
    default:
      return student.toLabel ?? '—'
  }
}

/** Every warning's code, as the commit must be given them back. */
export const warningCodes = (plan: Pick<ApiRolloverPlan, 'preflight'>): string[] => plan.preflight.warnings.map((w) => w.code)

/** Why the commit can't be sent yet; null when it can. */
export function commitBlockedBy(plan: Pick<ApiRolloverPlan, 'preflight'>, acknowledged: ReadonlySet<string>): string | null {
  const { blockers, warnings } = plan.preflight
  if (blockers.length) return blockers.length === 1 ? 'One check is still in the way.' : `${blockers.length} checks are still in the way.`
  const open = warnings.filter((w) => !acknowledged.has(w.code)).length
  if (open) return open === 1 ? 'One warning has not been ticked as read.' : `${open} warnings have not been ticked as read.`
  return null
}

export type CommitRefusal =
  /** Records changed since the plan was loaded: load it again and have the person review it again. */
  | { kind: 'plan_changed'; message: string }
  /** Checks stand in the way (or a warning wasn't acknowledged). */
  | { kind: 'blocked'; message: string; blockers: ApiRolloverCheck[]; warnings: ApiRolloverCheck[]; unacknowledged: string[] }
  /** The typed year label wasn't the new year's. */
  | { kind: 'confirmation'; message: string }

const checks = (value: unknown): ApiRolloverCheck[] =>
  Array.isArray(value) ? value.filter((c): c is ApiRolloverCheck => Boolean(c) && typeof (c as ApiRolloverCheck).code === 'string' && typeof (c as ApiRolloverCheck).title === 'string') : []

/** What a refused commit said, for the three refusals the wizard handles itself; null for anything else. */
export function commitRefusal(error: unknown): CommitRefusal | null {
  if (!(error instanceof ApiError)) return null
  if (error.code === 'plan_changed') return { kind: 'plan_changed', message: error.message }
  if (error.code === 'rollover_blocked') {
    const details = (error.details ?? {}) as { blockers?: unknown; warnings?: unknown; unacknowledged?: unknown }
    return {
      kind: 'blocked',
      message: error.message,
      blockers: checks(details.blockers),
      warnings: checks(details.warnings),
      unacknowledged: Array.isArray(details.unacknowledged) ? details.unacknowledged.filter((c): c is string => typeof c === 'string') : [],
    }
  }
  if (error.status === 400) return { kind: 'confirmation', message: error.message }
  return null
}
