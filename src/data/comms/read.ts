// What the '@/mock' selectors read in an API session for circulars, templates and the calendar (Prompt 22). Plain
// reads of the comms cache (src/store/commsCache.ts); the selectors decide when the cache is the answer.
import { useCommsCache } from '@/store/commsCache'

const cache = () => useCommsCache.getState()

export const commsLoaded = () => cache().loaded

export const cachedInbox = () => cache().inbox
export const cachedInboxItem = (id: string) => cache().inbox.find((a) => a.id === id)
export const cachedSent = () => cache().sent
export const cachedScheduled = () => cache().scheduled
export const cachedStats = (id: string) => cache().stats[id]
export const cachedRecipients = (id: string) => cache().recipients[id]
export const cachedTemplates = () => cache().templates
export const cachedEvents = () => cache().events
export const cachedEventMeta = (id: string) => cache().eventMeta[id]
export const cachedHolidays = () => cache().holidays
