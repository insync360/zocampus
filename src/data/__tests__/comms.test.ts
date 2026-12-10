// Prompt 22's data layer: the '@/mock' selectors read the comms cache in an API session (the parent's inbox per child,
// the console's figures, templates, the calendar and its holidays, "Translate" from the inbox's template text), a real
// school never sees the demo's circulars or holidays, loaders fill the cache, actions send the API's exact audience with
// an idempotency key and refresh the cache, and the cache clears on a session change. The API client is a stub.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiCalendarEntry, ApiCircular, ApiInboxCircular, ApiMessageTemplate } from '@shared/circulars'
import type { ApiClient } from '@/lib/api'
import {
  getCalendarEvents,
  getCircularStats,
  getCircularTranslation,
  getEventsOn,
  getHoliday,
  getInbox,
  getInboxFor,
  getScheduledCirculars,
  getSentCirculars,
  getTemplates,
  TODAY_ISO,
} from '@/mock'
import { useDataStore } from '@/store/data'
import { useCommsCache } from '@/store/commsCache'
import { usePeopleCache } from '@/store/peopleCache'
import { useSession } from '@/store/session'
import { clearCachesOnSessionChange, queryClient } from '@/data/queryClient'
import { createCommsApi } from '@/data/comms/api'
import { apiActions, istInstant } from '@/data/comms/actions'
import { audienceSpecOf } from '@/data/comms/audience'
import { calendarRange, loadCalendar, loadConsoleCirculars, loadInbox } from '@/data/comms/loaders'

const U = (n: number) => `0199c000-0000-7000-8000-${String(n).padStart(12, '0')}`
const RAHUL_API = U(1)
const ANANYA_API = U(2)

function signInServer(subdomain = 'aarambh', role: 'parent' | 'admin' = 'parent') {
  useSession.setState({
    source: 'server',
    serverRole: role,
    school: { name: 'School', subdomain },
    currentRole: role,
    currentUser: { id: role === 'parent' ? 'gdn-suresh' : 'stf-ramesh', name: 'Someone', title: '', kind: role === 'parent' ? 'guardian' : 'staff' },
    permissions: null,
  })
}

/** A stub client: answers by path suffix, records every call. */
function stub(routes: Record<string, unknown>) {
  const calls: { method: string; path: string; body?: unknown; key?: string; query?: unknown }[] = []
  const answer = (path: string) => {
    const hit = Object.entries(routes).find(([p]) => path.endsWith(p))
    if (!hit) throw new Error(`no stub for ${path}`)
    return hit[1]
  }
  const write = (method: string) => async (path: string, body?: unknown, options?: { idempotencyKey?: string }) => {
    calls.push({ method, path, body, key: options?.idempotencyKey })
    return answer(path)
  }
  const client = {
    get: async (path: string, options?: { query?: unknown }) => {
      calls.push({ method: 'GET', path, query: options?.query })
      return answer(path)
    },
    post: write('POST'),
    put: write('PUT'),
  } as unknown as ApiClient
  return { api: createCommsApi(client), calls }
}

const inboxEntry = (over: Partial<ApiInboxCircular> = {}): ApiInboxCircular => ({
  id: U(100),
  title: 'Class 10 picnic',
  body: 'Bring a water bottle.',
  audienceLabel: 'Class 10 parents',
  channels: ['push'],
  sentAt: '2026-09-10T07:40:00.000Z',
  sentBy: 'Ramesh Pai',
  attachment: null,
  unread: true,
  studentIds: [RAHUL_API],
  templateId: null,
  templateVars: {},
  translations: null,
  ...over,
})

const circular = (over: Partial<ApiCircular> = {}): ApiCircular => ({
  id: U(200),
  title: 'Sports day',
  body: 'On Saturday.',
  audience: { kind: 'all_parents', label: 'All parents' },
  channels: ['push', 'whatsapp'],
  status: 'sent',
  scheduledFor: null,
  sentAt: '2026-09-10T07:40:00.000Z',
  sentBy: 'Ramesh Pai',
  attachment: null,
  templateId: null,
  templateVars: {},
  stats: { recipients: 290, delivered: 280, read: 120, failed: 10, failedAtSend: 10, resent: false, whatsapp: 200, sms: 0, billedPaise: 6000, settled: true, unreachable: 4 },
  expectedRecipients: null,
  ...over,
})

beforeEach(() => {
  useCommsCache.getState().reset()
  usePeopleCache.getState().reset()
  useDataStore.getState().reset()
  queryClient.clear()
})
afterEach(() => {
  useSession.setState({ source: null, serverRole: null, school: null, currentRole: null, currentUser: null, permissions: null })
  vi.restoreAllMocks()
})

describe("the parent's inbox", () => {
  it('reads the API’s circulars per child, and a real school never sees the demo’s', async () => {
    // A dev-switcher session: the mock's twelve announcements.
    expect(getInboxFor('stu-rahul').length).toBeGreaterThan(0)
    signInServer()
    usePeopleCache.setState({ apiId: { 'stu-rahul': RAHUL_API, 'stu-ananya': ANANYA_API } })
    const { api } = stub({
      '/circulars/inbox': {
        entries: [inboxEntry(), inboxEntry({ id: U(101), title: 'All parents', studentIds: [RAHUL_API, ANANYA_API], unread: false })],
        unread: 1,
      },
    })
    await loadInbox(api)
    expect(getInboxFor('stu-rahul').map((a) => a.title)).toEqual(['Class 10 picnic', 'All parents'])
    expect(getInboxFor('stu-ananya').map((a) => a.title)).toEqual(['All parents'])
    expect(getInbox('parent').filter((a) => a.unread)).toHaveLength(1)
    // The time is India's (10 Sep, 1:10 PM).
    expect(getInboxFor('stu-rahul')[0]!.sentAt).toBe('2026-09-10T13:10')

    useCommsCache.getState().reset()
    signInServer('pilot-one')
    // Not loaded yet: nothing, never the demo's.
    expect(getInboxFor('stu-rahul')).toEqual([])
    expect(getInbox('parent')).toEqual([])
  })

  it('Translate uses the template text the inbox carries, filled for the family', async () => {
    signInServer()
    usePeopleCache.setState({ apiId: { 'stu-rahul': RAHUL_API } })
    const { api } = stub({
      '/circulars/inbox': {
        entries: [
          inboxEntry({
            templateId: 'tpl-ptm-invite',
            templateVars: { date: '2026-09-12' },
            translations: { hi: 'हिन्दी: कक्षा {class}, {date}', kn: 'ಕನ್ನಡ: ತರಗತಿ {class}, {date}' },
          }),
        ],
        unread: 1,
      },
    })
    await loadInbox(api)
    const [a] = getInboxFor('stu-rahul')
    expect(getCircularTranslation(a!, 'kn', 'stu-rahul')).toMatch(/^ಕನ್ನಡ: ತರಗತಿ 10-A, /)
    expect(getCircularTranslation(a!, 'hi', 'stu-rahul')).toMatch(/^हिन्दी: कक्षा 10-A, /)
    // A server from before Telugu sends no te: Translate isn't offered in Telugu.
    expect(getCircularTranslation(a!, 'te', 'stu-rahul')).toBeUndefined()
  })

  it('Translate fills the Telugu template text the inbox carries', async () => {
    signInServer()
    usePeopleCache.setState({ apiId: { 'stu-rahul': RAHUL_API } })
    const { api } = stub({
      '/circulars/inbox': {
        entries: [
          inboxEntry({
            templateId: 'tpl-ptm-invite',
            templateVars: { date: '2026-09-12' },
            translations: { hi: 'हिन्दी {class}', kn: 'ಕನ್ನಡ {class}', te: 'తెలుగు: తరగతి {class}, {date}' },
          }),
        ],
        unread: 1,
      },
    })
    await loadInbox(api)
    const [a] = getInboxFor('stu-rahul')
    expect(getCircularTranslation(a!, 'te', 'stu-rahul')).toMatch(/^తెలుగు: తరగతి 10-A, .*12 సెప్టెం/)
  })

  it('marking one read updates the inbox at once and records it on the server', async () => {
    signInServer()
    usePeopleCache.setState({ apiId: { 'stu-rahul': RAHUL_API } })
    const { api, calls } = stub({ '/circulars/inbox': { entries: [inboxEntry()], unread: 1 }, '/read': { id: U(100), readAt: 'x' } })
    await loadInbox(api)
    await apiActions(api, queryClient).markAnnouncementRead(U(100))
    expect(getInboxFor('stu-rahul')[0]!.unread).toBe(false)
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual([`/v1/circulars/${U(100)}/read`])
  })
})

describe('the console', () => {
  it('reads sent and scheduled circulars with their figures', async () => {
    signInServer('aarambh', 'admin')
    const { api } = stub({
      '/circulars': [
        circular(),
        circular({ id: U(201), status: 'scheduled', sentAt: null, scheduledFor: '2026-09-11T02:30:00.000Z', stats: null, expectedRecipients: 75 }),
      ],
    })
    await loadConsoleCirculars(api)
    expect(getSentCirculars().map((a) => a.title)).toEqual(['Sports day'])
    // Not reachable (no app; WhatsApp and SMS off) is reported apart from real failures.
    expect(getCircularStats(U(200))).toMatchObject({ recipients: 290, delivered: 280, read: 120, failed: 10, unreachable: 4, cost: 60, settling: false })
    expect(getScheduledCirculars()).toEqual([expect.objectContaining({ id: U(201), scheduledFor: '2026-09-11T08:00', reach: { recipients: 75, whatsapp: 0, sms: 0 } })])
  })

  it('sends the exact audience with one idempotency key, and the answer joins the list', async () => {
    signInServer('aarambh', 'admin')
    const created = circular({ id: U(300), title: 'Class 10 picnic', audience: { kind: 'section', label: 'Class 10-A parents' } })
    const { api, calls } = stub({ '/circulars': created, '/circulars/estimate': {} })
    useCommsCache.setState({ templates: [{ id: 'tpl-ptm-invite', name: 'PTM', use: '', title: 'PTM', variables: [], bodies: { en: '', hi: '', kn: '', te: '' } }], loaded: { console: true, inbox: false, templates: true, calendar: false } })
    const a = await apiActions(api, queryClient).sendCircular(
      {
        title: 'Class 10 picnic',
        body: 'x',
        audience: 'Class 10-A parents',
        channels: ['push', 'whatsapp'],
        sentBy: 'Office',
        reach: { recipients: 0, whatsapp: 0, sms: 0 },
        templateId: 'tpl-ptm-invite',
        templateVars: { date: '2026-09-12' },
      },
      { idempotencyKey: 'key-1' },
    )
    expect(a.id).toBe(U(300))
    expect(calls[0]).toMatchObject({
      method: 'POST',
      path: '/v1/circulars',
      key: 'key-1',
      body: {
        audience: { kind: 'section', className: '10', sectionName: 'A' },
        channels: ['push', 'whatsapp'],
        templateId: 'tpl-ptm-invite',
        templateVars: { date: '2026-09-12' },
      },
    })
    expect(getSentCirculars().map((x) => x.id)).toContain(U(300))
  })

  it('schedules at the time in India', async () => {
    signInServer('aarambh', 'admin')
    const { api, calls } = stub({ '/circulars': circular({ id: U(301), status: 'scheduled', sentAt: null, scheduledFor: '2026-09-11T02:30:00.000Z', stats: null, expectedRecipients: 3 }) })
    await apiActions(api, queryClient).scheduleCircular({ title: 't', body: 'b', audience: 'All parents', channels: ['push'], sentBy: 'Office', reach: { recipients: 0, whatsapp: 0, sms: 0 }, scheduledFor: '2026-09-11T08:00' })
    expect(calls[0]!.body).toMatchObject({ scheduledFor: '2026-09-11T02:30:00.000Z', audience: { kind: 'all_parents' } })
    expect(istInstant('2026-09-11T08:00')).toBe('2026-09-11T02:30:00.000Z')
  })
})

describe('templates and the calendar', () => {
  it('templates come from the API in a real session', async () => {
    expect(getTemplates()).toHaveLength(6)
    signInServer('pilot-one', 'admin')
    expect(getTemplates()).toEqual([])
    const template: ApiMessageTemplate = { id: 'tpl-absent', name: 'Absent', use: '', title: 'Absent', variables: ['student_name'], bodies: { en: 'a', hi: 'b', kn: 'c', te: 'd' } }
    useCommsCache.getState().ingestTemplates([template])
    expect(getTemplates()).toEqual([template])
  })

  it('the calendar’s holidays are the one holiday list, for every screen that asks', async () => {
    // The mock: Ganesh Chaturthi is a holiday on 14 Sep.
    expect(getHoliday('2026-09-14')).toBe('Ganesh Chaturthi')
    signInServer('pilot-one', 'admin')
    expect(getHoliday('2026-09-14')).toBeUndefined()
    const entries: ApiCalendarEntry[] = [
      { id: U(400), title: 'Dussehra holidays', date: '2026-10-19', endDate: '2026-10-24', type: 'holiday', audience: 'Whole school', source: 'holiday', addedHere: false, holidayKind: 'school' },
      { id: U(401), title: 'Sports day', date: '2026-10-21', endDate: null, type: 'event', audience: 'Class 10 parents', source: 'event', addedHere: true, holidayKind: null },
    ]
    const { api, calls } = stub({ '/calendar': entries })
    await loadCalendar(calendarRange('2026-10-02'), api)
    expect(calls[0]!.query).toEqual({ from: '2026-04-01', to: '2027-03-31' })
    expect(getHoliday('2026-10-22')).toBe('Dussehra holidays')
    expect(getEventsOn('2026-10-21').map((e) => e.title)).toEqual(['Dussehra holidays', 'Sports day'])
    expect(getCalendarEvents()).toHaveLength(2)
  })

  it('the demo school’s seeded events keep the mock’s ids (the PTM booking still keys them)', async () => {
    signInServer('aarambh')
    const { api } = stub({
      '/calendar': [
        { id: U(500), title: 'Parent-teacher meeting', date: '2026-09-12', endDate: null, type: 'ptm', audience: 'Whole school', source: 'event', addedHere: false, holidayKind: null },
      ],
    })
    await loadCalendar(calendarRange(TODAY_ISO), api)
    expect(getEventsOn('2026-09-12').map((e) => e.id)).toEqual(['ev-ptm'])
  })
})

describe("the school's paid channels", () => {
  it('Compose asks the API which channels the school has', async () => {
    const { api, calls } = stub({ '/circulars/channels': { whatsapp: false, sms: true } })
    expect(await api.channels()).toEqual({ whatsapp: false, sms: true })
    expect(calls).toEqual([{ method: 'GET', path: '/v1/circulars/channels', query: undefined }])
  })
})

describe('the audience text', () => {
  it('maps the screens’ wording to the API’s audience', () => {
    expect(audienceSpecOf('All parents')).toEqual({ kind: 'all_parents' })
    expect(audienceSpecOf('All staff')).toEqual({ kind: 'all_staff' })
    expect(audienceSpecOf('Class 10 parents')).toEqual({ kind: 'class', className: '10' })
    expect(audienceSpecOf('Class 6-B parents')).toEqual({ kind: 'section', className: '6', sectionName: 'B' })
    expect(audienceSpecOf('Classes 6–10 parents')).toEqual({ kind: 'class_range', from: '6', to: '10' })
    expect(audienceSpecOf('Custom list · 3 numbers')).toBeNull()
  })
})

describe('the cache follows the session', () => {
  it('clears when the person changes', () => {
    clearCachesOnSessionChange()
    signInServer('aarambh', 'admin')
    useCommsCache.getState().ingestConsole([], {}, [])
    expect(useCommsCache.getState().loaded.console).toBe(true)
    signInServer('aarambh', 'parent')
    expect(useCommsCache.getState().loaded.console).toBe(false)
  })
})
