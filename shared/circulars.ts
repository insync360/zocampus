// Circulars, templates and the school calendar (Prompt 22; PRD COM-1, COM-7). The contract between the API
// (server/src/routes/circulars.ts, server/src/circulars/*) and the app (src/data/comms/*), plus the pure rules both
// sides need: audience labels, Indian mobile numbers, which paid channel a recipient gets, and a recipient's status.
//
// A circular goes to an audience: all parents, all staff, a class, a section, a range of classes (the seed's "Classes
// 6–10"), a transport route (only where the school has route data: none on the API yet), or a custom list of mobile
// numbers. It is resolved to people when it is sent (a scheduled one at its time): one copy per guardian, however many
// of their children the audience covers (a parent of 10-A and 6-B gets one "All parents" circular, for both children),
// or per staff member, or per number. Each recipient gets it in the app (an inbox item and the bell, with a push to
// their devices) when they have an account, and on WhatsApp or by SMS when the circular uses those channels (a paid
// message, capped and billed through the messaging gateway, Prompt 21).
//
// Stats: read = the person opened it in the app; delivered = in the app (they have an account, so it is in their
// inbox) or a paid message the provider took (message_log, Prompt 21); failed = neither. "Resend to failed" sends
// the failed ones an SMS.

export const CIRCULAR_CHANNELS = ['push', 'whatsapp', 'sms'] as const
export type CircularChannel = (typeof CIRCULAR_CHANNELS)[number]

export const AUDIENCE_KINDS = [
  'all_parents',
  'all_staff',
  'class',
  'section',
  'class_range',
  'route',
  'custom',
] as const
export type AudienceKind = (typeof AUDIENCE_KINDS)[number]

/** Who a circular is for, as the console composes it. Sections are named by class and section, never by id. */
export type CircularAudience =
  | { kind: 'all_parents' }
  | { kind: 'all_staff' }
  | { kind: 'class'; className: string }
  | { kind: 'section'; className: string; sectionName: string }
  | { kind: 'class_range'; from: string; to: string }
  | { kind: 'route'; routeId: string }
  | { kind: 'custom'; phones: string[] }

/** The most numbers a custom list may hold. */
export const MAX_CUSTOM_PHONES = 500
export const MAX_CIRCULAR_TITLE = 120
export const MAX_CIRCULAR_BODY = 4000
/** How far ahead a circular may be scheduled. */
export const MAX_SCHEDULE_DAYS = 90

/**
 * The audience as people read it, and as the app's inbox matched it before the API ("All parents", "Class 10 parents",
 * "Class 10-A parents", "Classes 6–10 parents", "Custom list · 3 numbers"). A route's label needs its name.
 */
export function audienceLabel(audience: CircularAudience, routeName?: string): string {
  switch (audience.kind) {
    case 'all_parents':
      return 'All parents'
    case 'all_staff':
      return 'All staff'
    case 'class':
      return `Class ${audience.className} parents`
    case 'section':
      return `Class ${audience.className}-${audience.sectionName} parents`
    case 'class_range':
      return `Classes ${audience.from}–${audience.to} parents`
    case 'route':
      return `${routeName ?? 'Route'} parents`
    case 'custom': {
      const n = audience.phones.length
      return `Custom list · ${n} ${n === 1 ? 'number' : 'numbers'}`
    }
  }
}

/** Whether staff notices: never shown to parents. */
export const isStaffAudience = (kind: AudienceKind) => kind === 'all_staff'

/**
 * An Indian mobile number as typed ("98450 12345", "+91 9845012345", "09845012345") in E.164 (+919845012345), or null
 * when it isn't one.
 */
export function indianMobile(raw: string): string | null {
  const digits = raw.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, '')
  return /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : null
}

/** What reaches a recipient beyond the app: WhatsApp when the circular uses it and they have it, else SMS if chosen. */
export function paidChannelFor(channels: readonly CircularChannel[], hasWhatsapp: boolean): 'whatsapp' | 'sms' | null {
  if (channels.includes('whatsapp') && hasWhatsapp) return 'whatsapp'
  if (channels.includes('sms')) return 'sms'
  return null
}

export type ReachUnit = 'parents' | 'staff' | 'numbers'

export const unitOf = (kind: AudienceKind): ReachUnit =>
  kind === 'all_staff' ? 'staff' : kind === 'custom' ? 'numbers' : 'parents'

/** POST /circulars/estimate: who the audience reaches now and what the paid messages would cost the school. */
export interface CircularReach {
  label: string
  unit: ReachUnit
  recipients: number
  /** Recipients with an account (they get it in the app and the bell). */
  inApp: number
  /** Paid messages that would go, by channel, after the school's channels, test mode and cap (the gateway's plan). */
  whatsapp: number
  sms: number
  /** Recipients the chosen paid channels would not reach (switched off for the school, no number, the cap). */
  notReached: number
  /** The billed estimate in paise: the provider's quote plus the school's markup, per message (Prompt 21). */
  estimatedPaise: number
  /** The same, by channel (they add up to estimatedPaise). */
  estimatedByChannel: { whatsapp: number; sms: number }
  /** What one message bills on each paid channel now (paise), or null when the school has the channel off. */
  perMessagePaise: { whatsapp: number | null; sms: number | null }
}

/** GET /circulars/channels: the paid channels the school has switched on (the platform sets them). */
export interface SchoolChannels {
  whatsapp: boolean
  sms: boolean
  /** "Write with AI": the AI provider, the demo school's sample writer, or not here (shared/circular-draft.ts). */
  writer: 'ai' | 'sample' | null
  /** The languages it writes in. */
  writerLanguages: ('en' | 'hi' | 'kn' | 'te')[]
}

export type CircularStatus = 'scheduled' | 'sent' | 'cancelled'

export interface CircularAttachment {
  fileName: string
  contentType: string | null
  sizeBytes: number | null
  /** A file is stored for it (seeded circulars name a file but have none). */
  hasFile: boolean
}

export interface CircularStats {
  recipients: number
  delivered: number
  read: number
  /** A paid message that didn't reach them (and no app): real delivery failures, which a resend can retry. */
  failed: number
  /** Nothing could reach them: no app account, and no WhatsApp or SMS for them (switched off, or no number). */
  unreachable: number
  /** Not reached when it first went out (before any resend). */
  failedAtSend: number
  resent: boolean
  /** Paid messages that went out, by channel. */
  whatsapp: number
  sms: number
  /** What the paid messages billed the school (paise), from message_log. */
  billedPaise: number
  /**
   * Every message (and the latest resend's) has been handed to the gateway. Until then the figures are still moving,
   * and "Resend to failed" waits (it would otherwise text people whose message is on its way).
   */
  settled: boolean
}

/** A circular in the console (Sent, the dashboard). */
export interface ApiCircular {
  id: string
  title: string
  body: string
  audience: { kind: AudienceKind; label: string }
  channels: CircularChannel[]
  status: CircularStatus
  scheduledFor: string | null
  sentAt: string | null
  sentBy: string
  attachment: CircularAttachment | null
  /** The message template it was written from (its key, e.g. "tpl-ptm-invite"), for "Translate". */
  templateId: string | null
  templateVars: Record<string, string>
  stats: CircularStats | null
  /** A scheduled circular: how many the audience reaches now (it is resolved again when it goes). */
  expectedRecipients: number | null
}

/**
 * unreachable: no app account and no paid channel the circular could use (the school has WhatsApp and SMS off, or the
 * person has no number): nothing could reach them, so they are neither "failed" nor resent to.
 */
export type RecipientStatus = 'read' | 'delivered' | 'failed' | 'resent' | 'unreachable'

/** One person a circular went to, as the console's Sent panel lists them. */
export interface ApiCircularRecipient {
  id: string
  name: string
  detail: string
  channel: 'WhatsApp' | 'SMS' | 'App'
  status: RecipientStatus
}

/**
 * A recipient's status: read once they opened it in the app; delivered when it is in their app or a paid message went;
 * otherwise failed, or resent once "Resend to failed" sent it again (and that went).
 */
export function recipientStatus(r: {
  read: boolean
  inApp: boolean
  paidDelivered: boolean
  resent: boolean
  /** It had a paid channel to go on (WhatsApp or SMS). */
  paidChannel: boolean
}): RecipientStatus {
  if (r.read) return 'read'
  if (r.inApp || r.paidDelivered) return r.resent ? 'resent' : 'delivered'
  return r.paidChannel ? 'failed' : 'unreachable'
}

/** A circular in a person's inbox (a parent's Circulars tab, or a staff member's notices). */
export interface ApiInboxCircular {
  id: string
  title: string
  body: string
  audienceLabel: string
  channels: CircularChannel[]
  sentAt: string
  sentBy: string
  attachment: CircularAttachment | null
  unread: boolean
  /** The person's children it is addressed to (API student ids); empty for staff notices. */
  studentIds: string[]
  templateId: string | null
  templateVars: Record<string, string>
  /**
   * The template's Hindi, Kannada and Telugu text (unfilled), so "Translate" can fill it for the family. `te` is
   * optional: a server from before Telugu (Dec 2026) sends only hi and kn.
   */
  translations: { hi: string; kn: string; te?: string } | null
}

/** What a translated circular fills in for one family (formatted for the translation's language). */
export interface TranslationFamily {
  studentName: string
  /** "10-A" */
  classLabel: string
  /** The next fee due, formatted ("₹20,000"); empty when nothing is due. */
  dueAmount: string
  dueDate: string
}

/**
 * A circular's Hindi, Kannada or Telugu template text filled for one family ("Translate" in the parent's Inbox, web and app):
 * {student_name}, {class}, {due_amount} and {due_date} from the family, then the circular's own values (which win);
 * a value that is a date (YYYY-MM-DD) goes through formatDay. An unknown name stays as written.
 */
export function fillCircularTranslation(
  text: string,
  family: TranslationFamily,
  templateVars: Record<string, string>,
  formatDay: (iso: string) => string,
): string {
  const vars: Record<string, string> = {
    student_name: family.studentName,
    class: family.classLabel,
    due_amount: family.dueAmount,
    due_date: family.dueDate,
    ...Object.fromEntries(
      Object.entries(templateVars).map(([k, v]) => [k, /^\d{4}-\d{2}-\d{2}$/.test(v) ? formatDay(v) : v]),
    ),
  }
  return text.replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m)
}

export interface InboxPage {
  entries: ApiInboxCircular[]
  unread: number
}

export interface CircularAttachmentInput {
  uploadId: string
  fileName: string
  contentType: CircularAttachmentType
  sizeBytes: number
}

export const CIRCULAR_ATTACHMENT_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const
export type CircularAttachmentType = (typeof CIRCULAR_ATTACHMENT_TYPES)[number]
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

/** POST /circulars: send now, or at scheduledFor (an ISO instant). */
export interface CircularCreateBody {
  title: string
  body: string
  audience: CircularAudience
  channels: CircularChannel[]
  attachment?: CircularAttachmentInput
  /** The template's key, when written from one (parents then get "Translate"). */
  templateId?: string
  templateVars?: Record<string, string>
  scheduledFor?: string
}

/** POST /circulars/attachments: a signed link to upload the file to, then name `uploadId` in the circular. */
export interface AttachmentUploadTicket {
  uploadId: string
  method: 'PUT'
  url: string
  headers: Record<string, string>
  expiresAt: string
}

// ── Templates ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type TemplateLang = 'en' | 'hi' | 'kn' | 'te'
export const TEMPLATE_LANGS: readonly TemplateLang[] = ['en', 'hi', 'kn', 'te']

/** A school's message template (Communication → Templates). `id` is its key ("tpl-ptm-invite"). */
export interface ApiMessageTemplate {
  id: string
  name: string
  use: string
  title: string
  variables: string[]
  bodies: Record<TemplateLang, string>
}

export interface TemplateUpdateBody {
  title: string
  /** `te` may be left out (a client from before Telugu): the template keeps the Telugu it has. */
  bodies: { en: string; hi: string; kn: string; te?: string }
}

const varsOf = (text: string) => new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))

/**
 * Why a template edit can't be saved, or null: every language has text, and each keeps the English variables (a
 * translation that dropped {student_name} would send a family a gap).
 */
export function templateProblem(body: TemplateUpdateBody): string | null {
  if (!body.title.trim()) return 'Add a title.'
  const en = varsOf(body.bodies.en)
  for (const lang of TEMPLATE_LANGS) {
    const text = body.bodies[lang]
    // A language left out of the edit is not changed, so there is nothing of it to check.
    if (text === undefined) continue
    if (!text.trim()) return `Write the ${lang} message.`
    const missing = [...en].filter((v) => !varsOf(text).has(v))
    if (missing.length) return `The ${lang} message is missing ${missing.map((v) => `{${v}}`).join(', ')}.`
  }
  return null
}

// ── The calendar ────────────────────────────────────────────────────────────────────────────────────────────────────

export const CALENDAR_EVENT_TYPES = ['holiday', 'exam', 'ptm', 'event', 'fee_due'] as const
export type CalendarEventType = (typeof CALENDAR_EVENT_TYPES)[number]

/**
 * The colour each event type takes (the web's EVENT_STYLE in src/lib/design.ts and the app's calendar): holiday
 * grey, exam Academics violet, PTM Communication rose, event Operations green, fee due Finance green.
 */
export const CALENDAR_EVENT_TONE: Record<
  CalendarEventType,
  'neutral' | 'academics' | 'communication' | 'operations' | 'finance'
> = {
  holiday: 'neutral',
  exam: 'academics',
  ptm: 'communication',
  event: 'operations',
  fee_due: 'finance',
}

/**
 * One entry on the school calendar. Holidays come from the school's one holiday list (the holidays table HR edits and
 * attendance skips); everything else from the calendar's own events.
 */
export interface ApiCalendarEntry {
  id: string
  title: string
  date: string
  endDate: string | null
  type: CalendarEventType
  audience: string
  source: 'holiday' | 'event'
  /** Added in Communication → Calendar (not seeded). */
  addedHere: boolean
  /** A holiday's kind on the holiday list; null for an event. */
  holidayKind: 'national' | 'state' | 'festival' | 'school' | null
}

export const CALENDAR_AUDIENCES = ['Whole school', 'All parents', 'All staff'] as const

/** POST /calendar/events. A holiday goes on the school's holiday list; parents are told when `notify`. */
export interface CalendarEventBody {
  title: string
  type: CalendarEventType
  date: string
  endDate?: string
  /** "Whole school", "All parents", "All staff" or "Class N parents". */
  audience: string
  notify: boolean
}

/** The circular audience that hears about a calendar event (null: nobody, e.g. a staff event). */
export function eventNoticeAudience(audience: string): CircularAudience | null {
  if (audience === 'Whole school' || audience === 'All parents') return { kind: 'all_parents' }
  const cls = /^Class ([A-Za-z0-9]{1,10}) parents$/.exec(audience)
  if (cls) return { kind: 'class', className: cls[1]! }
  return null
}

/** Whether a calendar audience is one the console offers. */
export function isCalendarAudience(audience: string): boolean {
  return (
    (CALENDAR_AUDIENCES as readonly string[]).includes(audience) || /^Class [A-Za-z0-9]{1,10} parents$/.test(audience)
  )
}
