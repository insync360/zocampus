// The go-live checklist and the handover sign-off (Prompt 11; PRD PLAT-6). The platform team ticks each item (every
// tick audited); then the school's admin signs off in the app, which records the date and the signer, moves the school
// Handover → Live and sets the billing start date. Migration 0010 mirrors the items (a CHECK and sign_off_handover,
// which re-checks everything under the school's row lock); a test compares the two.
import type { SchoolRole } from './auth'
import type { LifecycleState } from './lifecycle'

export const HANDOVER_ITEMS = [
  'data_verified',
  'fees_reconciled',
  'staff_invited',
  'gateway_live',
  'templates_approved',
  'support_contact',
] as const
export type HandoverItem = (typeof HANDOVER_ITEMS)[number]

export function isHandoverItem(value: string): value is HandoverItem {
  return (HANDOVER_ITEMS as readonly string[]).includes(value)
}

export const HANDOVER_ITEM_LABEL: Record<HandoverItem, string> = {
  data_verified: 'Data verified',
  fees_reconciled: 'Fees reconciled',
  staff_invited: 'Staff invited',
  gateway_live: 'Payment gateway live',
  templates_approved: 'Message templates approved',
  support_contact: 'Support contact agreed',
}

export const HANDOVER_ITEM_HINT: Record<HandoverItem, string> = {
  data_verified: 'The school checked its imported students, guardians and staff.',
  fees_reconciled: 'Opening fee balances match the old system.',
  staff_invited: 'Every staff member who needs a sign-in has an invite.',
  gateway_live: 'The school’s payment gateway account is approved for live payments.',
  templates_approved: 'DLT (SMS) and WhatsApp templates are approved.',
  support_contact: 'The school knows who to call, and we know who to call at the school.',
}

export interface HandoverItemState {
  item: HandoverItem
  ticked: boolean
  tickedAt: string | null
  tickedBy: { id: string; name: string | null } | null
  /** A short note from the platform team (who the support contact is, what was reconciled). */
  note: string | null
}

/** Every item ticked. */
export function checklistComplete(items: readonly { item: string; ticked: boolean }[]): boolean {
  return HANDOVER_ITEMS.every((item) => items.some((x) => x.item === item && x.ticked))
}

/** Why the signed-in person can't sign the handover now (sentences for the app); empty when they can. */
export function signOffProblems(input: {
  state: LifecycleState
  items: readonly { item: string; ticked: boolean }[]
  role: SchoolRole | null
  signed: boolean
}): string[] {
  if (input.signed) return ['The handover is already signed.']
  const problems: string[] = []
  if (input.state !== 'handover') problems.push('The school is not in Handover.')
  if (!checklistComplete(input.items)) {
    problems.push('The platform team hasn’t ticked every item on the go-live checklist yet.')
  }
  if (input.role !== 'admin') problems.push('Only the school’s admin can sign the handover.')
  return problems
}

/** The handover as the school sees it (GET /api/v1/handover) and the platform console shows it. */
export interface HandoverView {
  state: LifecycleState
  items: HandoverItemState[]
  complete: boolean
  signedAt: string | null
  signedBy: { id: string; name: string | null } | null
  /** YYYY-MM-DD (IST): when billing starts, set by the sign-off. */
  billingStartsOn: string | null
  /** For the signed-in person (school side): why they can't sign now; empty when they can. */
  problems: string[]
}

export interface HandoverItemRequest {
  ticked: boolean
  note?: string
}

export interface SignOffRequest {
  /** The admin types the school's name to confirm. */
  confirmName: string
}

export interface SignOffResponse {
  signedAt: string
  goLiveOn: string
  billingStartsOn: string
}
