// The bell's data layer in an API session (Prompt 15): server notifications become the bell's items unchanged in
// shape, links are only followed inside the app, the bell's text matches the push text in every language, and the
// API client calls the right endpoints. The API client is a stub, so no server is needed.
import { describe, expect, it } from 'vitest'
import { NOTIFICATION_KEYS, PUSH_LANGUAGES, PUSH_TEXT, type NotificationEntry } from '@shared/notifications'
import type { ApiClient } from '@/lib/api'
import en from '@shared/locales/en/shell'
import hi from '@shared/locales/hi/shell'
import kn from '@shared/locales/kn/shell'
import te from '@shared/locales/te/shell'
import { createNotificationsApi } from '@/data/notifications/api'
import { urlBase64ToUint8Array } from '@/data/notifications/device'
import { istLocal, istToday, toNotificationItem } from '@/data/notifications/normalize'

const entry = (over: Partial<NotificationEntry> = {}): NotificationEntry => ({
  id: '019d4657-0000-79ad-8e97-6931839fbec2',
  titleKey: 'notice.absent',
  titleVars: { name: 'Ananya', date: '2026-09-10' },
  params: { studentId: 's1', registerId: 'r1' },
  link: '/parent/attendance?child=s1',
  module: 'att',
  createdAt: '2026-09-10T03:31:00.000Z',
  readAt: null,
  ...over,
})

describe('server notifications in the bell', () => {
  it('become NotificationItems with their key, values, IST time, read state and link', () => {
    expect(toNotificationItem(entry())).toEqual({
      id: '019d4657-0000-79ad-8e97-6931839fbec2',
      kind: 'alert',
      title: 'Ananya was marked absent on 10 Sep',
      titleKey: 'notice.absent',
      titleVars: { name: 'Ananya', date: '2026-09-10' },
      at: '2026-09-10T09:01',
      module: 'att',
      unread: true,
      refId: '019d4657-0000-79ad-8e97-6931839fbec2',
      link: '/parent/attendance?child=s1',
    })
    expect(toNotificationItem(entry({ readAt: '2026-09-10T04:00:00.000Z' })).unread).toBe(false)
  })

  it('never follows a link out of the app', () => {
    for (const link of ['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)']) {
      expect(toNotificationItem(entry({ link })).link, link).toBeUndefined()
    }
  })

  it('tells IST dates and times', () => {
    expect(istLocal('2026-09-10T20:00:00.000Z')).toBe('2026-09-11T01:30')
    expect(istToday(new Date('2026-09-10T19:00:00.000Z'))).toBe('2026-09-11')
  })

  it('the bell and the push say the same thing, in every language', () => {
    const shell: Record<string, Record<string, unknown>> = { en, hi, kn, te }
    for (const lang of PUSH_LANGUAGES) {
      // Every kind the server writes has its bell text (Prompt 28 added staff leave and claims), word for word.
      for (const key of NOTIFICATION_KEYS) {
        expect(shell[lang]![key], `${key} ${lang}`).toBe(PUSH_TEXT[key][lang].body)
      }
    }
  })
})

describe('the notifications API client', () => {
  it('calls the notification centre and push endpoints', async () => {
    const calls: string[] = []
    const client = {
      get: async (path: string, options?: { query?: unknown }) => {
        calls.push(`GET ${path}${options?.query ? ` ${JSON.stringify(options.query)}` : ''}`)
        return {}
      },
      post: async (path: string, body?: unknown) => {
        calls.push(`POST ${path} ${JSON.stringify(body)}`)
        return {}
      },
    } as unknown as ApiClient
    const api = createNotificationsApi(client)
    await api.list()
    await api.unreadCount()
    await api.markRead('n1')
    await api.markAllRead()
    await api.pushConfig()
    await api.subscribe({ endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'p', auth: 'a' } })
    await api.unsubscribe('https://fcm.googleapis.com/fcm/send/x')
    expect(calls).toEqual([
      'GET /v1/notifications {"limit":20}',
      'GET /v1/notifications/unread-count',
      'POST /v1/notifications/n1/read {}',
      'POST /v1/notifications/read-all {}',
      'GET /v1/push/config',
      'POST /v1/push/subscriptions {"endpoint":"https://fcm.googleapis.com/fcm/send/x","keys":{"p256dh":"p","auth":"a"}}',
      'POST /v1/push/subscriptions/remove {"endpoint":"https://fcm.googleapis.com/fcm/send/x"}',
    ])
  })
})

describe('the VAPID key for pushManager.subscribe', () => {
  it('decodes base64url to the raw key bytes', () => {
    const bytes = Uint8Array.from({ length: 65 }, (_, i) => (i * 37) % 256)
    const encoded = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    expect([...urlBase64ToUint8Array(encoded)]).toEqual([...bytes])
  })
})
