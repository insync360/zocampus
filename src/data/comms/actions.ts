// The Communication store actions, async, for Prompt 22 (docs/backend/ui-migration-pattern.md). The names stay the
// store's (sendCircular, scheduleCircular, sendScheduledNow, cancelScheduled, resendToFailed, saveTemplate,
// markAnnouncementRead); `addCalendarEvent` is the store's addCalendarEvents plus the optional notice to parents in one
// call, since the API adds the event and sends its circular in one transaction. In an API session each calls the API,
// puts the answer in the cache and invalidates the affected queries; in a mock session it runs the store action.
import { useMemo } from 'react'
import type { QueryClient } from '@tanstack/react-query'
import { CIRCULAR_ATTACHMENT_TYPES, type CircularAttachmentType, type CircularAudience, type CircularChannel } from '@shared/circulars'
import { newIdempotencyKey } from '@/lib/api'
import { formatDate, parseISODate } from '@/lib/format'
import { queryClient as appQueryClient } from '@/data/queryClient'
import { useDataSource, type DataSource } from '@/data/source'
import { notificationKeys } from '@/data/notifications/api'
import { getAudienceReach, getTemplates } from '@/mock'
import type { Announcement, CalendarEvent, Channel, MessageTemplate, ScheduledCircular } from '@/mock/types'
import { useDataStore } from '@/store'
import { useCommsCache } from '@/store/commsCache'
import { audienceSpecOf } from './audience'
import { commsApi, putAttachment, type CommsApi } from './api'
import { commsKeys } from './loaders'
import { calendarFrom, scheduledFrom, sentFrom, templateFrom } from './normalize'

/** What Compose, the principal's panel and the calendar's notice send. */
export interface CircularInput {
  title: string
  body: string
  /** The audience as people read it ("Class 10 parents"); `audienceSpec` says it exactly (a custom list's numbers). */
  audience: string
  audienceSpec?: CircularAudience
  channels: Channel[]
  attachmentName?: string
  /** The file to attach (API sessions upload it; the mock keeps only its name). */
  file?: File
  sentBy: string
  /** The mock's reach, for its delivery figures (the API works its own out). */
  reach: { recipients: number; whatsapp: number; sms: number }
  templateId?: string
  templateVars?: Record<string, string>
}

export interface CommsActions {
  sendCircular(input: CircularInput, options?: { idempotencyKey?: string }): Promise<Announcement>
  /** `scheduledFor`: "YYYY-MM-DDTHH:mm" in India. */
  scheduleCircular(input: CircularInput & { scheduledFor: string }, options?: { idempotencyKey?: string }): Promise<ScheduledCircular>
  sendScheduledNow(id: string): Promise<Announcement | undefined>
  cancelScheduled(id: string): Promise<void>
  resendToFailed(id: string, stats: { recipients: number; whatsapp: number; sms: number; failed: number }): Promise<number>
  saveTemplate(id: string, edit: Pick<MessageTemplate, 'title' | 'bodies'>): Promise<void>
  /** Adds an event (or a holiday, to the school's holiday list) and, with `notify`, tells the parents it is for. */
  addCalendarEvent(event: Omit<CalendarEvent, 'id'>, audience: string, notify: boolean): Promise<{ event: CalendarEvent; notified: boolean }>
  markAnnouncementRead(id: string): Promise<void>
  /** A signed download link for a circular's attachment, or null when it has no stored file. */
  attachmentLink(id: string): Promise<string | null>
}

/** "2026-09-11T08:00" in India → an ISO instant. */
export const istInstant = (local: string) => new Date(`${local}:00+05:30`).toISOString()

const contentTypeOf = (file: File): CircularAttachmentType | null => {
  const type = (CIRCULAR_ATTACHMENT_TYPES as readonly string[]).includes(file.type) ? (file.type as CircularAttachmentType) : null
  if (type) return type
  const ext = /\.(\w+)$/.exec(file.name)?.[1]?.toLowerCase()
  return ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : null
}

function mockActions(): CommsActions {
  const store = () => useDataStore.getState()
  return {
    sendCircular: async ({ file: _file, audienceSpec: _spec, ...input }) => store().sendCircular(input),
    scheduleCircular: async ({ file: _file, audienceSpec: _spec, ...input }) => store().scheduleCircular(input),
    sendScheduledNow: async (id) => store().sendScheduledNow(id),
    cancelScheduled: async (id) => store().cancelScheduled(id),
    resendToFailed: async (id, stats) => {
      store().resendToFailed(id, stats)
      return stats.failed
    },
    saveTemplate: async (id, edit) => store().saveTemplate(id, edit),
    addCalendarEvent: async (event, audience, notify) => {
      const [created] = store().addCalendarEvents([event], audience)
      const parents = audience === 'Whole school' ? 'All parents' : audience
      const willNotify = notify && audience !== 'All staff'
      if (willNotify) {
        const day = (iso: string) => formatDate(parseISODate(iso))
        const when = event.endDate ? `${day(event.date)} to ${day(event.endDate)}` : day(event.date)
        const reach = getAudienceReach(parents)
        store().sendCircular({
          title: `${event.title}: ${when}`,
          body: `${event.title} is on ${when}. You'll find it on the school calendar in the app.`,
          audience: parents,
          channels: ['push', 'whatsapp'],
          sentBy: 'Office',
          reach: { recipients: reach.recipients, whatsapp: reach.whatsapp, sms: reach.sms },
        })
      }
      return { event: created!, notified: willNotify }
    },
    markAnnouncementRead: async (id) => store().markAnnouncementRead(id),
    attachmentLink: async () => null,
  }
}

export function apiActions(api: CommsApi = commsApi, client: QueryClient = appQueryClient): CommsActions {
  const cache = () => useCommsCache.getState()
  const refresh = () => Promise.all([client.invalidateQueries({ queryKey: commsKeys.console }), client.invalidateQueries({ queryKey: commsKeys.inbox })])

  /** The request body: the audience exactly, the channels, the template link and the uploaded attachment. */
  async function bodyOf(input: CircularInput) {
    const audience = input.audienceSpec ?? audienceSpecOf(input.audience)
    if (!audience) throw new Error('Choose who it goes to.')
    let attachment
    if (input.file) {
      const contentType = contentTypeOf(input.file)
      if (!contentType) throw new Error('Attach a PDF, JPG or PNG file.')
      const description = { fileName: input.file.name, contentType, sizeBytes: input.file.size }
      const ticket = await api.requestAttachment(description)
      await putAttachment(ticket, input.file)
      attachment = { ...description, uploadId: ticket.uploadId }
    }
    // A template that isn't the school's (the mock's ids) is left out rather than refused.
    const templateId = input.templateId && getTemplates().some((t) => t.id === input.templateId) ? input.templateId : undefined
    return {
      title: input.title,
      body: input.body,
      audience,
      channels: input.channels as CircularChannel[],
      ...(attachment ? { attachment } : {}),
      ...(templateId ? { templateId, templateVars: input.templateVars ?? {} } : {}),
    }
  }

  return {
    async sendCircular(input, options = {}) {
      const generation = cache().generation
      const created = await api.create(await bodyOf(input), options.idempotencyKey ?? newIdempotencyKey())
      const { sent, stats } = sentFrom(created)
      if (cache().generation === generation) cache().ingestCircular(sent, stats, null)
      await refresh()
      return sent
    },

    async scheduleCircular(input, options = {}) {
      const generation = cache().generation
      const created = await api.create({ ...(await bodyOf(input)), scheduledFor: istInstant(input.scheduledFor) }, options.idempotencyKey ?? newIdempotencyKey())
      const scheduled = scheduledFrom(created)
      if (cache().generation === generation) cache().ingestCircular(null, null, scheduled)
      await refresh()
      return scheduled
    },

    async sendScheduledNow(id) {
      const generation = cache().generation
      const sentNow = await api.sendNow(id)
      const { sent, stats } = sentFrom(sentNow)
      if (cache().generation === generation) cache().ingestCircular(sent, stats, null, id)
      await refresh()
      return sent
    },

    async cancelScheduled(id) {
      const generation = cache().generation
      await api.cancel(id)
      if (cache().generation === generation) cache().ingestCircular(null, null, null, id)
      await refresh()
    },

    async resendToFailed(id) {
      const generation = cache().generation
      const result = await api.resend(id)
      const fresh = await api.get(id)
      const { sent, stats } = sentFrom(fresh)
      if (cache().generation === generation) cache().ingestCircular(sent, stats, null)
      await Promise.all([refresh(), client.invalidateQueries({ queryKey: commsKeys.recipients(id) })])
      return result.resent
    },

    async saveTemplate(id, edit) {
      const generation = cache().generation
      // An empty Telugu (a template with none yet) is left out, so the server keeps what it has.
      const { te, ...rest } = edit.bodies
      const saved = await api.saveTemplate(id, { title: edit.title, bodies: { ...rest, ...(te ? { te } : {}) } })
      if (cache().generation === generation) cache().ingestTemplate(templateFrom(saved))
      await client.invalidateQueries({ queryKey: commsKeys.templates })
    },

    async addCalendarEvent(event, audience, notify) {
      const generation = cache().generation
      const { entry, circularId } = await api.addCalendarEvent({
        title: event.title,
        type: event.type,
        date: event.date,
        ...(event.endDate ? { endDate: event.endDate } : {}),
        audience,
        notify,
      })
      const { events, meta, holidays } = calendarFrom([entry])
      if (cache().generation === generation) cache().addCalendarEntry(events[0]!, meta[entry.id]!, holidays[0])
      await Promise.all([client.invalidateQueries({ queryKey: ['comms', 'calendar'] }), circularId ? refresh() : null])
      return { event: events[0]!, notified: circularId !== null }
    },

    async markAnnouncementRead(id) {
      const generation = cache().generation
      if (cache().generation === generation) cache().markInboxRead(id)
      await api.markRead(id)
      // The bell's item for it is read too.
      await Promise.all([client.invalidateQueries({ queryKey: commsKeys.inbox }), client.invalidateQueries({ queryKey: notificationKeys.all })])
    },

    async attachmentLink(id) {
      const link = await api.attachmentLink(id)
      return link.url
    },
  }
}

export function commsActions(source: DataSource): CommsActions {
  return source === 'api' ? apiActions() : mockActions()
}

/** The Communication actions for the current session's data source. */
export function useCommsActions(): CommsActions {
  const source = useDataSource()
  return useMemo(() => commsActions(source), [source])
}
