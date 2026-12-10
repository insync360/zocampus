// The client cache for Prompt 22's circulars, templates and calendar from the API (docs/backend/ui-migration-pattern.md).
// Loaders (src/data/comms/loaders.ts) write here; the '@/mock' selectors (getInbox, getInboxFor, getCircularStats,
// getCircularRecipients, getTemplates, getCalendarEvents, getHoliday …) read it in a real (API) session. A dev-switcher
// session never touches it. Records are in the app's shapes (src/mock/types.ts). Circular, event and holiday ids are the
// API's (they never meet the mock's); the children a circular is for are the API's ids (getInboxFor maps the app's
// child through the people cache).
import { create } from 'zustand'
import type { CircularRecipient, CircularStatsView } from '@/mock'
import type { Announcement, CalendarEvent, Holiday, MessageTemplate, ScheduledCircular } from '@/mock/types'

/** A circular in the caller's own inbox. */
export interface InboxCircular extends Announcement {
  /** The caller's children it is addressed to (API ids); empty for a staff notice. */
  studentIds: string[]
  /** The template's Hindi, Kannada and Telugu text (unfilled), for "Translate" (no te from a pre-Telugu server). */
  translations?: { hi: string; kn: string; te?: string }
  /** A stored file the reader may download (seeded circulars name a file without one). */
  hasFile: boolean
}

/** A sent circular in the console. */
export interface SentCircular extends Announcement {
  hasFile: boolean
}

export interface CalendarMeta {
  audience: string
  addedHere: boolean
}

export interface CommsCacheState {
  /** Bumped by reset(): a load that started before a sign-out or role switch must not write into the new session. */
  generation: number
  /** The console's sent circulars, newest first, and their figures. */
  sent: SentCircular[]
  stats: Record<string, CircularStatsView>
  scheduled: ScheduledCircular[]
  /** Who each sent circular went to (loaded when its panel opens). */
  recipients: Record<string, CircularRecipient[]>
  inbox: InboxCircular[]
  templates: MessageTemplate[]
  events: CalendarEvent[]
  eventMeta: Record<string, CalendarMeta>
  /** The school's holidays (the one list HR edits), as HR's screen shapes them. */
  holidays: Holiday[]
  loaded: { console: boolean; inbox: boolean; templates: boolean; calendar: boolean }
  ingestConsole: (sent: SentCircular[], stats: Record<string, CircularStatsView>, scheduled: ScheduledCircular[]) => void
  /** One circular's fresh state (after a send, a resend, a send-now). */
  ingestCircular: (sent: SentCircular | null, stats: CircularStatsView | null, scheduled: ScheduledCircular | null, removedId?: string) => void
  ingestRecipients: (id: string, list: CircularRecipient[]) => void
  ingestInbox: (list: InboxCircular[]) => void
  markInboxRead: (id: string) => void
  ingestTemplates: (list: MessageTemplate[]) => void
  ingestTemplate: (template: MessageTemplate) => void
  ingestCalendar: (events: CalendarEvent[], meta: Record<string, CalendarMeta>, holidays: Holiday[]) => void
  addCalendarEntry: (event: CalendarEvent, meta: CalendarMeta, holiday?: Holiday) => void
  reset: () => void
}

const empty = () => ({
  sent: [] as SentCircular[],
  stats: {} as Record<string, CircularStatsView>,
  scheduled: [] as ScheduledCircular[],
  recipients: {} as Record<string, CircularRecipient[]>,
  inbox: [] as InboxCircular[],
  templates: [] as MessageTemplate[],
  events: [] as CalendarEvent[],
  eventMeta: {} as Record<string, CalendarMeta>,
  holidays: [] as Holiday[],
  loaded: { console: false, inbox: false, templates: false, calendar: false },
})

const newestFirst = (a: Announcement, b: Announcement) => b.sentAt.localeCompare(a.sentAt)

export const useCommsCache = create<CommsCacheState>()((set) => ({
  generation: 0,
  ...empty(),
  ingestConsole: (sent, stats, scheduled) =>
    set((s) => ({ sent: [...sent].sort(newestFirst), stats, scheduled, loaded: { ...s.loaded, console: true } })),
  ingestCircular: (sent, stats, scheduled, removedId) =>
    set((s) => {
      const ids = new Set([sent?.id, scheduled?.id, removedId].filter(Boolean))
      return {
        sent: [...s.sent.filter((x) => !ids.has(x.id)), ...(sent ? [sent] : [])].sort(newestFirst),
        stats: sent && stats ? { ...s.stats, [sent.id]: stats } : s.stats,
        scheduled: [...s.scheduled.filter((x) => !ids.has(x.id)), ...(scheduled ? [scheduled] : [])],
      }
    }),
  ingestRecipients: (id, list) => set((s) => ({ recipients: { ...s.recipients, [id]: list } })),
  ingestInbox: (list) => set((s) => ({ inbox: [...list].sort(newestFirst), loaded: { ...s.loaded, inbox: true } })),
  markInboxRead: (id) => set((s) => ({ inbox: s.inbox.map((a) => (a.id === id ? { ...a, unread: false } : a)) })),
  ingestTemplates: (list) => set((s) => ({ templates: list, loaded: { ...s.loaded, templates: true } })),
  ingestTemplate: (template) => set((s) => ({ templates: s.templates.map((t) => (t.id === template.id ? template : t)) })),
  ingestCalendar: (events, meta, holidays) => set((s) => ({ events, eventMeta: meta, holidays, loaded: { ...s.loaded, calendar: true } })),
  addCalendarEntry: (event, meta, holiday) =>
    set((s) => ({
      events: [...s.events, event],
      eventMeta: { ...s.eventMeta, [event.id]: meta },
      holidays: holiday ? [...s.holidays, holiday] : s.holidays,
    })),
  reset: () => set((s) => ({ generation: s.generation + 1, ...empty() })),
}))
