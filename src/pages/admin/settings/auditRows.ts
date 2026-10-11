// The API's audit entries (shared/permissions.ts AuditEntryDto) as the Audit log table's rows (AuditEntry from the
// mock), so the section keeps its columns, filters and wording. The console is English only.
import { FIELD_FLAGS, MATRIX_ROLES, type AuditEntryDto, type FieldKey, type MatrixRole, type PermissionLevel } from '@shared/permissions'
import { MODULES, type ModuleKey } from '@/lib/design'
import { FIELD_PERMISSION_LABEL, PERMISSION_ROLE_LABEL, type AuditEntry } from '@/mock'

const FIELD_LABEL: Record<FieldKey, string> = {
  salaries: 'Salaries',
  fee_dues: 'Fee status and dues',
  guardian_phones: 'Guardian phone numbers',
  health_notes: 'Health notes',
}

const AUTH_ACTION: Record<string, string> = {
  'auth.sign_in': 'Signed in',
  'auth.sign_in_failed': 'Sign-in failed',
  'auth.lockout': 'Locked out',
  'auth.password_reset': 'Password reset',
  'auth.password_reset_failed': 'Password reset failed',
  'auth.role_switch': 'Switched role',
  'auth.sign_out': 'Signed out',
  'auth.totp_enabled': 'Authenticator set up',
  'auth.invite_created': 'User invited',
  'auth.invite_accepted': 'Invite accepted',
}

/** Prompt 33: what a support view did, and how its access came about, in the school's words. */
const SUPPORT_ACTION: Record<string, string> = {
  'support.access_requested': 'Access requested',
  'support.access_granted': 'Access granted',
  'support.access_declined': 'Access declined',
  'support.access_revoked': 'Access revoked',
  'support.break_glass': 'Access opened without consent',
  'support.request_withdrawn': 'Request withdrawn',
  'support.access_ended': 'Access ended by support',
  'support.view_started': 'Support view started',
  'support.view_left': 'Support view left',
  'support.view': 'Viewed',
  'support.view_refused': 'View refused',
  'support.write_refused': 'Change refused',
}

const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined)

/** A support entry: who (marked as School OS support), what, which page, and with whose leave. */
function supportRow(e: AuditEntryDto, base: { id: string; at: string; user: string }): AuditEntry {
  const detail = e.after ?? {}
  const platform = e.actor.type === 'platform'
  const name = e.actor.name ?? text(detail.supportUser)
  const user = platform ? (name ? `School OS support (${name})` : 'School OS support') : base.user
  const leave = detail.breakGlass === true ? 'without consent' : text(detail.onBehalfOf) ? `on behalf of ${text(detail.onBehalfOf)}` : undefined
  const viewed = e.action === 'support.view' || e.action === 'support.view_refused' || e.action === 'support.write_refused'
  const after = viewed
    ? leave
    : [
        // A school person's own act names the team member it was about.
        !platform && text(detail.supportUser) ? `for ${text(detail.supportUser)}` : undefined,
        typeof detail.minutes === 'number' ? `${detail.minutes} minutes` : undefined,
        leave,
        text(detail.reason) ? `reason: ${text(detail.reason)}` : undefined,
      ]
        .filter(Boolean)
        .join(' · ') || undefined
  return {
    ...base,
    user,
    area: 'Support access',
    action: SUPPORT_ACTION[e.action] ?? e.action,
    entity: viewed ? (text(detail.request) ?? 'A page') : 'Support access',
    after,
  }
}

const isMatrixRole = (r: string): r is MatrixRole => (MATRIX_ROLES as readonly string[]).includes(r)
const roleLabel = (r: string) => (isMatrixRole(r) ? PERMISSION_ROLE_LABEL[r] : r.replace(/_/g, ' '))
const levels = (v: unknown) => {
  const list = Array.isArray(v) ? (v as PermissionLevel[]) : []
  return list.length ? list.map((x) => x[0]!.toUpperCase() + x.slice(1)).join(' + ') : 'No access'
}
const onOff = (v: unknown) => (v === true ? 'On' : v === false ? 'Off' : undefined)

/** "2026-09-10T07:40:00.000Z" → "2026-09-10T13:10" (IST, as the table shows times). */
function istMinute(iso: string): string {
  return new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(0, 16)
}

function short(value: Record<string, unknown> | null): string | undefined {
  if (!value) return undefined
  const text = Object.entries(value)
    .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(', ')
  return text.length > 80 ? `${text.slice(0, 77)}...` : text
}

/** Privacy (Prompt 35): consent, requests, exports, erasure and retention, in the office's words. */
const PRIVACY_ACTION: Record<string, string> = {
  'consent.recorded': 'Consent answered by a parent',
  'consent.paper_recorded': 'Paper consent recorded',
  'privacy.request_raised': 'Privacy request raised',
  'privacy.request_updated': 'Privacy request updated',
  'privacy.request_withdrawn': 'Privacy request withdrawn',
  'privacy.export_requested': 'Data export prepared',
  'privacy.export_link': 'Data export download link issued',
  'privacy.erasure_reviewed': 'Erasure reviewed',
  'privacy.student_erased': 'Student record erased',
  'privacy.retention_changed': 'Retention schedule changed',
  'privacy.retention_confirmed': 'Retention period confirmed by a second approver',
  'privacy.retention_run': 'Retention job ran',
  'privacy.settings_changed': 'Privacy contact changed',
}

export function toAuditRow(e: AuditEntryDto): AuditEntry {
  const user = e.actor.name ?? (e.actor.type === 'system' ? 'System' : e.actor.type === 'platform' ? 'School OS support' : 'Unknown person')
  const base = { id: e.id, at: istMinute(e.occurredAt), user }
  const [first = '', second = ''] = (e.entityKey ?? '').split('.')

  if (e.action === 'permissions.module_changed') {
    const module = MODULES[second as ModuleKey]?.name ?? second
    return { ...base, area: 'Roles & permissions', action: 'Permission changed', entity: `${roleLabel(first)} · ${module}`, before: levels(e.before?.levels), after: levels(e.after?.levels) }
  }
  if (e.action === 'permissions.field_changed') {
    const flag = (Object.keys(FIELD_FLAGS) as (keyof typeof FIELD_FLAGS)[]).find(
      (k) => FIELD_FLAGS[k].field === first && (FIELD_FLAGS[k].roles as readonly string[]).includes(second),
    )
    const entity = flag ? `${FIELD_PERMISSION_LABEL[flag]}${FIELD_FLAGS[flag].roles.length > 1 ? ` (${roleLabel(second)})` : ''}` : `${FIELD_LABEL[first as FieldKey] ?? first} · ${roleLabel(second)}`
    return { ...base, area: 'Roles & permissions', action: 'Field permission changed', entity, before: onOff(e.before?.allowed), after: onOff(e.after?.allowed) }
  }
  if (e.action.startsWith('auth.')) {
    const detail = e.after ?? {}
    const switched = e.action === 'auth.role_switch'
    return {
      ...base,
      area: 'Sign-in',
      action: AUTH_ACTION[e.action] ?? e.action,
      entity: user,
      before: switched && typeof detail.from === 'string' ? roleLabel(detail.from) : undefined,
      after: switched && typeof detail.to === 'string' ? roleLabel(detail.to) : undefined,
    }
  }
  if (e.action.startsWith('support.')) return supportRow(e, base)
  if (PRIVACY_ACTION[e.action])
    return { ...base, area: 'Privacy', action: PRIVACY_ACTION[e.action]!, entity: e.entityKey ?? e.entityType, before: short(e.before), after: short(e.after) }
  if (e.action === 'seed.load') return { ...base, area: 'Data', action: 'Demo data loaded', entity: 'School' }
  const area = e.action.split('.')[0] ?? e.action
  return { ...base, area: area[0]!.toUpperCase() + area.slice(1), action: e.action, entity: e.entityKey ?? e.entityType, before: short(e.before), after: short(e.after) }
}
