// Support access, tickets, the status page and maintenance notices (Prompt 33; PRD BILL-5, BILL-6). The contracts of
// /api/platform/support/*, /api/v1/support/*, /api/status and the pure rules behind them, shared by the API and the app.
//
// SUPPORT ACCESS ("view as school", BILL-5)
// A member of the platform team may look at ONE school's data, read-only, for at most 60 minutes, for a stated reason:
//   - by consent: the team member asks; the school's admin (or principal) grants it for 15, 30 or 60 minutes, or
//     declines. A request nobody answers lapses after 24 hours.
//   - break-glass: the platform OWNER alone may start access without consent (the school's admin can't sign in, say),
//     with a longer written reason. The school's admins and principal are told at once (bell, push and email) and it
//     is marked as such in the school's audit log.
// Access ends on the server's clock when its time is up, the moment the school revokes it, or when the team member
// leaves. Every request made under it is written to the school's own audit log, before the data is read.
// A support session is its own kind of sign-in (its own cookie and table; never a school session): it can only read
// the routes on the server's allowlist, never write, never send a message, never take money, never export.
//
// TICKETS (BILL-6)
// Staff raise a ticket from Help; the platform team answers. Internal notes never leave the platform console.
//
// STATUS AND MAINTENANCE (BILL-6)
// The platform owner records incidents and planned maintenance. The public status page shows only notices meant for
// every school (never a school's name or a count); a notice for some schools shows as a banner in those schools only.

// ── Support access ──────────────────────────────────────────────────────────────────────────────────────────────────

/** BILL-5: at most 60 minutes. The database refuses a longer grant (migration 0031). */
export const SUPPORT_ACCESS_MAX_MINUTES = 60
/** What the school's admin can grant, and what a break-glass can ask for. */
export const SUPPORT_ACCESS_MINUTES = [15, 30, 60] as const
export type SupportAccessMinutes = (typeof SUPPORT_ACCESS_MINUTES)[number]

export function isSupportAccessMinutes(value: unknown): value is SupportAccessMinutes {
  return (SUPPORT_ACCESS_MINUTES as readonly unknown[]).includes(value)
}

export const SUPPORT_REASON_MIN = 10
export const SUPPORT_REASON_MAX = 500
/** Access without consent needs a fuller explanation: it is what the school reads afterwards. */
export const BREAK_GLASS_REASON_MIN = 30
/** A request for consent that nobody answers lapses. */
export const SUPPORT_REQUEST_TTL_HOURS = 24
/** The one-time code that carries a team member from the platform console to the school's address. */
export const SUPPORT_HANDOFF_SECONDS = 60

export const SUPPORT_GRANT_KINDS = ['consent', 'break_glass'] as const
export type SupportGrantKind = (typeof SUPPORT_GRANT_KINDS)[number]

/**
 * pending   asked, waiting for the school          active    granted (or break-glass) and inside its time
 * declined  the school said no                     expired   its time ran out
 * lapsed    nobody answered within 24 hours        revoked   the school ended it early
 * withdrawn the team member took the request back  ended     the team member ended it early
 */
export const SUPPORT_GRANT_STATUSES = [
  'pending',
  'active',
  'declined',
  'lapsed',
  'withdrawn',
  'expired',
  'revoked',
  'ended',
] as const
export type SupportGrantStatus = (typeof SUPPORT_GRANT_STATUSES)[number]

export const SUPPORT_GRANT_STATUS_LABEL: Record<SupportGrantStatus, string> = {
  pending: 'Waiting for the school',
  active: 'Active',
  declined: 'Declined',
  lapsed: 'Not answered',
  withdrawn: 'Withdrawn',
  expired: 'Ended (time up)',
  revoked: 'Revoked by the school',
  ended: 'Ended by support',
}

/** The facts a grant's status is read from (ISO instants). */
export interface SupportGrantFacts {
  decision: 'granted' | 'declined' | null
  requestExpiresAt: string
  expiresAt: string | null
  revokedAt: string | null
  endedAt: string | null
}

/** A grant's status at `now`. Time-based states are never stored: the clock decides, on every request. */
export function supportGrantStatus(g: SupportGrantFacts, now: Date): SupportGrantStatus {
  if (g.revokedAt) return 'revoked'
  if (g.decision === 'declined') return 'declined'
  if (g.decision === null) {
    if (g.endedAt) return 'withdrawn'
    return now.getTime() >= Date.parse(g.requestExpiresAt) ? 'lapsed' : 'pending'
  }
  // Granted. Ended early by the team member, unless its time had already run out by then.
  const expires = g.expiresAt ? Date.parse(g.expiresAt) : Number.NEGATIVE_INFINITY
  if (g.endedAt) return Date.parse(g.endedAt) < expires ? 'ended' : 'expired'
  return now.getTime() >= expires ? 'expired' : 'active'
}

/** Only an active grant lets anything be read. */
export function supportGrantIsLive(g: SupportGrantFacts, now: Date): boolean {
  return supportGrantStatus(g, now) === 'active'
}

/** A grant, as both sides see it. `school` is filled in for the platform console only. */
export interface SupportGrantDto {
  id: string
  kind: SupportGrantKind
  status: SupportGrantStatus
  reason: string
  requestedMinutes: number
  requestedBy: { id: string; name: string; role: 'owner' | 'support' }
  requestedAt: string
  /** When an unanswered request lapses. */
  requestExpiresAt: string
  decidedAt: string | null
  /** Who at the school granted or declined (null: break-glass, or not decided). */
  decidedBy: string | null
  grantedMinutes: number | null
  /** When access ends (null until granted). */
  expiresAt: string | null
  revokedAt: string | null
  revokedBy: string | null
  endedAt: string | null
  school?: { id: string; name: string; subdomain: string }
}

/** GET /api/v1/support/access (the school's admin and principal) and GET /api/platform/support/grants. */
export interface SupportGrantList {
  grants: SupportGrantDto[]
  /** The server's clock, so countdowns don't trust the device's. */
  now: string
}

/** POST /api/platform/support/grants */
export interface SupportAccessRequest {
  schoolId: string
  reason: string
  minutes: SupportAccessMinutes
}

/** POST /api/platform/support/grants/break-glass (the owner only): `confirm` is the school's subdomain, typed out. */
export interface BreakGlassRequest extends SupportAccessRequest {
  confirm: string
}

/** POST /api/platform/support/grants/:id/enter → where to go: the school's address, with a one-time code. */
export interface SupportEnterTicket {
  url: string
  expiresAt: string
}

/** The support view the app is in, in GET /api/v1/me. Absent for every ordinary sign-in. */
export interface SupportViewInfo {
  grantId: string
  kind: SupportGrantKind
  /** The platform team member looking. */
  name: string
  reason: string
  /** Who at the school granted it (null: break-glass). */
  grantedBy: string | null
  expiresAt: string
}

/**
 * Codes the API answers a support session with:
 *   support_read_only    403: a support view never changes anything (any POST, PUT, PATCH or DELETE)
 *   support_not_allowed  403: this page isn't part of the support view (not on the allowlist)
 *   support_ended        401: the access was revoked, ran out of time or was ended
 */
export const SUPPORT_ERROR_CODES = ['support_read_only', 'support_not_allowed', 'support_ended'] as const
export type SupportErrorCode = (typeof SUPPORT_ERROR_CODES)[number]

// ── Tickets ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const TICKET_CATEGORIES = [
  'sign_in',
  'students',
  'attendance',
  'fees',
  'exams',
  'messages',
  'hr',
  'other',
] as const
export type TicketCategory = (typeof TICKET_CATEGORIES)[number]

export const TICKET_CATEGORY_LABEL: Record<TicketCategory, string> = {
  sign_in: 'Signing in',
  students: 'Students and staff records',
  attendance: 'Attendance and timetable',
  fees: 'Fees and payments',
  exams: 'Exams and report cards',
  messages: 'Circulars and messages',
  hr: 'Leave, claims and payroll',
  other: 'Something else',
}

/**
 * open           raised, nobody on the platform team has answered yet
 * in_progress    the platform team is on it
 * waiting_school the platform team asked the school something
 * resolved       the platform team says it is fixed (the school can reopen it by replying)
 * closed         finished: the school closed it, or it stayed resolved
 */
export const TICKET_STATUSES = ['open', 'in_progress', 'waiting_school', 'resolved', 'closed'] as const
export type TicketStatus = (typeof TICKET_STATUSES)[number]

export const TICKET_STATUS_LABEL: Record<TicketStatus, string> = {
  open: 'Open',
  in_progress: 'In progress',
  waiting_school: 'Waiting for the school',
  resolved: 'Resolved',
  closed: 'Closed',
}

export const TICKET_PRIORITIES = ['normal', 'urgent'] as const
export type TicketPriority = (typeof TICKET_PRIORITIES)[number]

/**
 * Response targets (hours on the clock, not a contract: the SLA document is Phase 9's). An urgent ticket ("the school
 * can't work") is answered within 2 hours and resolved within 8; any other within 8 and 72.
 */
export const TICKET_TARGET_HOURS: Record<TicketPriority, { firstResponse: number; resolve: number }> = {
  urgent: { firstResponse: 2, resolve: 8 },
  normal: { firstResponse: 8, resolve: 72 },
}

export function ticketDueTimes(
  createdAt: Date,
  priority: TicketPriority,
): { firstResponseDueAt: Date; resolveDueAt: Date } {
  const t = TICKET_TARGET_HOURS[priority]
  return {
    firstResponseDueAt: new Date(createdAt.getTime() + t.firstResponse * 3_600_000),
    resolveDueAt: new Date(createdAt.getTime() + t.resolve * 3_600_000),
  }
}

export type TicketTimer = 'met' | 'running' | 'overdue' | 'none'

/** Where a ticket's two targets stand at `now`. A finished ticket has no running timer. */
export function ticketTimers(
  t: {
    status: TicketStatus
    firstResponseDueAt: string
    resolveDueAt: string
    firstRespondedAt: string | null
    resolvedAt: string | null
  },
  now: Date,
): { firstResponse: TicketTimer; resolve: TicketTimer } {
  const at = now.getTime()
  const one = (due: string, done: string | null): TicketTimer => {
    if (done) return Date.parse(done) <= Date.parse(due) ? 'met' : 'overdue'
    if (t.status === 'closed') return 'none'
    return at > Date.parse(due) ? 'overdue' : 'running'
  }
  // A ticket the school reopened by replying is not resolved, whatever time its earlier resolution left behind.
  const resolvedAt = t.status === 'resolved' || t.status === 'closed' ? t.resolvedAt : null
  return { firstResponse: one(t.firstResponseDueAt, t.firstRespondedAt), resolve: one(t.resolveDueAt, resolvedAt) }
}

/** What the platform team may move a ticket to, and what the school may (close it, or reopen it by replying). */
export function ticketStatusAllowed(from: TicketStatus, to: TicketStatus, by: 'platform' | 'school'): boolean {
  if (from === to) return false
  if (by === 'school') return to === 'closed' && from !== 'closed'
  // The platform team: anything but reopening a closed ticket into "open" (open means nobody has answered).
  return to !== 'open'
}

export const TICKET_SUBJECT_MAX = 150
export const TICKET_BODY_MAX = 5000
export const TICKET_ATTACHMENT_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const
export type TicketAttachmentType = (typeof TICKET_ATTACHMENT_TYPES)[number]
export const TICKET_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024
export const TICKET_ATTACHMENT_NAME_MAX = 120

export function ticketAttachmentProblem(file: { contentType: string; sizeBytes: number }): string | null {
  if (!(TICKET_ATTACHMENT_TYPES as readonly string[]).includes(file.contentType)) return 'Attach a PDF, JPEG or PNG.'
  if (file.sizeBytes < 1 || file.sizeBytes > TICKET_ATTACHMENT_MAX_BYTES) return 'The file must be 10 MB or smaller.'
  return null
}

/** "T-1042": one series across the platform, so the team and the school quote the same number. */
export function ticketNumber(no: number): string {
  return `T-${no}`
}

/** The page and browser a ticket was raised from: attached by the app, shown to the platform team only. */
export interface TicketContext {
  /** The app path (no query string: it can carry a search term or a name). */
  page: string | null
  userAgent: string | null
  viewport: string | null
  language: string | null
  /** The app build. */
  release: string | null
}

export interface TicketAttachmentInput {
  uploadId: string
  fileName: string
  contentType: TicketAttachmentType
  sizeBytes: number
}

/** POST /api/v1/support/tickets/attachments → where to PUT the file. */
export interface TicketAttachmentTicket {
  uploadId: string
  method: 'PUT'
  url: string
  headers: Record<string, string>
  expiresAt: string
}

/** POST /api/v1/support/tickets */
export interface RaiseTicketRequest {
  category: TicketCategory
  subject: string
  body: string
  urgent?: boolean
  context?: Partial<TicketContext>
  attachment?: TicketAttachmentInput | null
}

export interface TicketMessageDto {
  id: string
  author: { type: 'school' | 'platform'; name: string }
  body: string
  /** A platform-only note. Never present in anything a school receives. */
  internal: boolean
  attachment: { fileName: string; contentType: string; sizeBytes: number } | null
  createdAt: string
}

export interface TicketSummaryDto {
  id: string
  number: string
  category: TicketCategory
  subject: string
  status: TicketStatus
  priority: TicketPriority
  raisedBy: { name: string; role: string }
  createdAt: string
  lastMessageAt: string
  /** The newest message is from the other side (for the school: from the platform team). */
  awaitingMe: boolean
}

/** A ticket with its conversation, as the school sees it. */
export interface TicketDto extends TicketSummaryDto {
  messages: TicketMessageDto[]
}

/** GET /api/v1/support/tickets */
export interface TicketList {
  tickets: TicketSummaryDto[]
}

/** The platform console's row: the school, the assignee and the timers too. */
export interface PlatformTicketSummaryDto extends TicketSummaryDto {
  school: { id: string; name: string; subdomain: string }
  assignee: { id: string; name: string } | null
  firstResponseDueAt: string
  resolveDueAt: string
  firstRespondedAt: string | null
  resolvedAt: string | null
  timers: { firstResponse: TicketTimer; resolve: TicketTimer }
}

export interface PlatformTicketDto extends PlatformTicketSummaryDto {
  messages: TicketMessageDto[]
  context: TicketContext
}

/** GET /api/platform/support/tickets */
export interface PlatformTicketList {
  tickets: PlatformTicketSummaryDto[]
  /** The team, for the assignee picker. */
  team: { id: string; name: string; role: 'owner' | 'support' }[]
  now: string
}

// ── Status page and maintenance ─────────────────────────────────────────────────────────────────────────────────────

export const NOTICE_KINDS = ['incident', 'maintenance'] as const
export type NoticeKind = (typeof NOTICE_KINDS)[number]

export const INCIDENT_STATUSES = ['investigating', 'identified', 'monitoring', 'resolved'] as const
export const MAINTENANCE_STATUSES = ['scheduled', 'in_progress', 'completed', 'cancelled'] as const
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number]
export type MaintenanceStatus = (typeof MAINTENANCE_STATUSES)[number]
export type NoticeStatus = IncidentStatus | MaintenanceStatus

export const NOTICE_STATUS_LABEL: Record<NoticeStatus, string> = {
  investigating: 'Investigating',
  identified: 'Identified',
  monitoring: 'Monitoring',
  resolved: 'Resolved',
  scheduled: 'Scheduled',
  in_progress: 'In progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
}

export function noticeStatusesOf(kind: NoticeKind): readonly NoticeStatus[] {
  return kind === 'incident' ? INCIDENT_STATUSES : MAINTENANCE_STATUSES
}

export function isNoticeStatusOf(kind: NoticeKind, status: string): status is NoticeStatus {
  return (noticeStatusesOf(kind) as readonly string[]).includes(status)
}

/** Statuses after which a notice is history. */
export const NOTICE_FINISHED: readonly NoticeStatus[] = ['resolved', 'completed', 'cancelled']

export const INCIDENT_IMPACTS = ['degraded', 'outage'] as const
export type IncidentImpact = (typeof INCIDENT_IMPACTS)[number]

export const NOTICE_TITLE_MAX = 120
export const NOTICE_BODY_MAX = 1000
/** How far back the public page shows finished notices. */
export const STATUS_HISTORY_DAYS = 30
/** A planned maintenance shows as a banner in the app from this long before it starts. */
export const MAINTENANCE_BANNER_LEAD_HOURS = 48
/** Maintenance still marked "in progress" this long after its planned end is taken as over (nobody closed it). */
export const MAINTENANCE_OVERRUN_HOURS = 6

/** Maintenance left "in progress" long past its planned end: not current, no banner, until someone updates it. */
export function maintenanceOverran(n: Pick<PublicNotice, 'kind' | 'status' | 'endsAt'>, now: Date): boolean {
  return (
    n.kind === 'maintenance' &&
    n.status === 'in_progress' &&
    n.endsAt !== null &&
    now.getTime() > Date.parse(n.endsAt) + MAINTENANCE_OVERRUN_HOURS * 3_600_000
  )
}

/** A notice as anyone may see it: no author, no school. */
export interface PublicNotice {
  id: string
  kind: NoticeKind
  title: string
  status: NoticeStatus
  /** Incidents only. */
  impact: IncidentImpact | null
  /** An incident's start; a maintenance window's planned start. */
  startsAt: string
  /** A maintenance window's planned end; an incident's end once resolved. */
  endsAt: string | null
  updates: { status: NoticeStatus; body: string; at: string }[]
}

export type OverallStatus = 'operational' | 'degraded' | 'outage' | 'maintenance'

/** GET /api/status (public). Only notices for every school; nothing about any one school. */
export interface PublicStatus {
  overall: OverallStatus
  /** Open incidents and maintenance in progress. */
  current: PublicNotice[]
  /** Maintenance still ahead. */
  upcoming: PublicNotice[]
  /** Finished in the last 30 days, newest first. */
  history: PublicNotice[]
  updatedAt: string
}

/** The one line the status page leads with. */
export function overallStatus(current: readonly Pick<PublicNotice, 'kind' | 'status' | 'impact'>[]): OverallStatus {
  const open = current.filter((n) => !NOTICE_FINISHED.includes(n.status))
  if (open.some((n) => n.kind === 'incident' && n.impact === 'outage')) return 'outage'
  if (open.some((n) => n.kind === 'incident')) return 'degraded'
  if (open.some((n) => n.kind === 'maintenance' && n.status === 'in_progress')) return 'maintenance'
  return 'operational'
}

/**
 * Whether a notice shows as a banner in the app at `now`: an open incident; maintenance in progress; maintenance
 * scheduled to start within the next 48 hours (and not yet past its planned end).
 */
export function noticeShowsBanner(
  n: Pick<PublicNotice, 'kind' | 'status' | 'startsAt' | 'endsAt'>,
  now: Date,
): boolean {
  if (NOTICE_FINISHED.includes(n.status)) return false
  if (n.kind === 'incident') return true
  if (n.status === 'in_progress') return !maintenanceOverran(n, now)
  const at = now.getTime()
  if (n.endsAt && at > Date.parse(n.endsAt)) return false
  return Date.parse(n.startsAt) - at <= MAINTENANCE_BANNER_LEAD_HOURS * 3_600_000
}

/** GET /api/v1/notices: the banners for the signed-in person's school. */
export interface SchoolNotices {
  notices: PublicNotice[]
  now: string
}

/** A notice in the platform console: who it is for, and who wrote it. */
export interface PlatformNoticeDto extends PublicNotice {
  audience: 'all' | 'schools'
  schools: { id: string; name: string }[]
  createdBy: string
  createdAt: string
}

/** GET /api/platform/support/notices */
export interface PlatformNoticeList {
  notices: PlatformNoticeDto[]
  now: string
}

/** POST /api/platform/support/notices (the owner only). */
export interface CreateNoticeRequest {
  kind: NoticeKind
  title: string
  /** The first public update. */
  body: string
  impact?: IncidentImpact
  /** Maintenance: the planned window. An incident starts now. */
  startsAt?: string
  endsAt?: string
  audience: 'all' | 'schools'
  schoolIds?: string[]
}

/** POST /api/platform/support/notices/:id/updates (the owner only): a new status, with what to tell people. */
export interface NoticeUpdateRequest {
  status: NoticeStatus
  body: string
}

// ── Notification links ──────────────────────────────────────────────────────────────────────────────────────────────

/** Where a support-access bell item opens: Settings → Support access for the admin, Today for the principal. */
export function supportAccessLink(role: string): string {
  return role === 'principal' ? '/staff' : '/admin/settings?section=support'
}

/** Where Help is for a role: the console's for the office, the staff portal's for everyone else on the staff. */
export function helpPath(role: string): string {
  return ['admin', 'accountant', 'front_office', 'counsellor'].includes(role) ? '/admin/help' : '/staff/help'
}

/** Where a ticket's bell item opens for the person who raised it. */
export function ticketLink(role: string, ticketId: string): string {
  return `${helpPath(role)}?ticket=${ticketId}`
}
