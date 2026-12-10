// API records → the app's shapes (src/mock/types.ts), so the Communication screens and the parent's inbox render
// circulars, templates and the calendar from the API exactly as they rendered the mock's. Pure, for the data tests.
import type { ApiCalendarEntry, ApiCircular, ApiCircularRecipient, ApiInboxCircular, ApiMessageTemplate } from '@shared/circulars'
import { istLocal } from '@/data/notifications/normalize'
import type { CircularRecipient, CircularStatsView } from '@/mock'
import type { CalendarEvent, Holiday, MessageTemplate, ScheduledCircular } from '@/mock/types'
import type { CalendarMeta, InboxCircular, SentCircular } from '@/store/commsCache'

const unitOf = (kind: ApiCircular['audience']['kind']) => (kind === 'all_staff' ? 'staff' : kind === 'custom' ? 'numbers' : 'parents')

/** A sent circular as the console's Sent tab reads it (delivered and read on the announcement, like the mock). */
export function sentFrom(c: ApiCircular): { sent: SentCircular; stats: CircularStatsView } {
  const s = c.stats ?? { recipients: 0, delivered: 0, read: 0, failed: 0, failedAtSend: 0, resent: false, whatsapp: 0, sms: 0, billedPaise: 0, settled: false, unreachable: 0 }
  return {
    sent: {
      id: c.id,
      title: c.title,
      body: c.body,
      audience: c.audience.label,
      channels: c.channels,
      sentAt: istLocal(c.sentAt ?? new Date(0).toISOString()),
      sentBy: c.sentBy,
      delivered: s.delivered,
      read: s.read,
      unread: false,
      ...(c.attachment ? { attachmentName: c.attachment.fileName } : {}),
      ...(c.templateId ? { templateId: c.templateId, templateVars: c.templateVars } : {}),
      hasFile: c.attachment?.hasFile ?? false,
    },
    stats: {
      recipients: s.recipients,
      delivered: s.delivered,
      read: s.read,
      failed: s.failed,
      unreachable: s.unreachable,
      failedAtSend: s.failedAtSend,
      resent: s.resent,
      whatsapp: s.whatsapp,
      sms: s.sms,
      // Rupees, as the mock's figure (the API bills in paise).
      cost: s.billedPaise / 100,
      settling: !s.settled,
    },
  }
}

/** A scheduled circular as the Sent tab lists it. */
export function scheduledFrom(c: ApiCircular): ScheduledCircular {
  return {
    id: c.id,
    title: c.title,
    body: c.body,
    audience: c.audience.label,
    channels: c.channels,
    ...(c.attachment ? { attachmentName: c.attachment.fileName } : {}),
    sentBy: c.sentBy,
    scheduledFor: istLocal(c.scheduledFor ?? new Date(0).toISOString()),
    // Who the audience reaches now; paid figures are known once it goes.
    reach: { recipients: c.expectedRecipients ?? 0, whatsapp: 0, sms: 0 },
    ...(c.templateId ? { templateId: c.templateId, templateVars: c.templateVars } : {}),
  }
}

/** The unit the Sent panel counts a circular's audience in. */
export const audienceUnit = (c: ApiCircular) => unitOf(c.audience.kind)

/** A circular in the reader's inbox. Its children stay API ids (getInboxFor maps the app's child to its API id). */
export function inboxFrom(c: ApiInboxCircular): InboxCircular {
  return {
    id: c.id,
    title: c.title,
    body: c.body,
    audience: c.audienceLabel,
    channels: c.channels,
    sentAt: istLocal(c.sentAt),
    sentBy: c.sentBy,
    // The school-wide figures are the console's; a reader's inbox doesn't carry them.
    delivered: 0,
    read: 0,
    unread: c.unread,
    ...(c.attachment ? { attachmentName: c.attachment.fileName } : {}),
    ...(c.templateId ? { templateId: c.templateId, templateVars: c.templateVars } : {}),
    studentIds: c.studentIds,
    ...(c.translations ? { translations: c.translations } : {}),
    hasFile: c.attachment?.hasFile ?? false,
  }
}

export function recipientFrom(r: ApiCircularRecipient): CircularRecipient {
  return { id: r.id, name: r.name, detail: r.detail, channel: r.channel, status: r.status }
}

export function templateFrom(t: ApiMessageTemplate): MessageTemplate {
  return { id: t.id, name: t.name, use: t.use, title: t.title, variables: t.variables, bodies: { ...t.bodies, te: t.bodies.te ?? '' } }  // a server from before Telugu sends none
}

const HOLIDAY_KIND: Record<string, Holiday['kind']> = { national: 'National', state: 'State', festival: 'Festival', school: 'School' }

/**
 * The calendar's entries: events (holidays among them, from the one holiday list) and HR's holiday shape. `idOf` gives
 * an entry its app id (the demo bridge keeps the mock's ids, so the PTM booking still on the mock finds its event).
 */
export function calendarFrom(
  entries: ApiCalendarEntry[],
  idOf: (e: ApiCalendarEntry) => string = (e) => e.id,
): { events: CalendarEvent[]; meta: Record<string, CalendarMeta>; holidays: Holiday[] } {
  const events: CalendarEvent[] = []
  const meta: Record<string, CalendarMeta> = {}
  const holidays: Holiday[] = []
  for (const entry of entries) {
    const e = { ...entry, id: idOf(entry) }
    events.push({ id: e.id, title: e.title, date: e.date, ...(e.endDate ? { endDate: e.endDate } : {}), type: e.type })
    meta[e.id] = { audience: e.audience, addedHere: e.addedHere }
    if (e.source === 'holiday') {
      holidays.push({ id: e.id, date: e.date, ...(e.endDate ? { endDate: e.endDate } : {}), name: e.title, kind: HOLIDAY_KIND[e.holidayKind ?? 'school'] ?? 'School' })
    }
  }
  return { events, meta, holidays }
}

export { HOLIDAY_KIND }
