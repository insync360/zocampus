// The typed endpoint factories in shared/api/endpoints, used by the web (src/data/*/api.ts) and the native app
// (apps/mobile/src/data/client.ts). A fake core records each call, so every factory is checked against the path the
// server serves, without a network.
import { describe, expect, it } from 'vitest'
import type { RequestOptions } from '../api/client'
import type { EndpointClient } from '../api/endpoints/client'
import { createCommsApi } from '../api/endpoints/comms'
import { createExamsApi } from '../api/endpoints/exams'
import { createFeesApi } from '../api/endpoints/fees'
import { createLearningApi } from '../api/endpoints/learning'
import { createNotificationsApi } from '../api/endpoints/notifications'
import { createOfficeApi } from '../api/endpoints/office'
import { createPeopleApi, fetchAllPages } from '../api/endpoints/people'
import { createPrivacyApi } from '../api/endpoints/privacy'
import { createThreadsApi } from '../api/endpoints/threads'
import { createTimetableApi } from '../api/endpoints/timetable'

interface Call {
  method: string
  path: string
  body?: unknown
  options?: RequestOptions & { body?: unknown }
}

/** A core that records each call and answers with what `answer` gives (an empty page by default). */
function fakeCore(answer: (call: Call) => unknown = () => ({ items: [], total: 0, homework: [], refs: { sections: [], subjects: [], teachers: [] }, nextCursor: null })) {
  const calls: Call[] = []
  const record = (call: Call) => {
    calls.push(call)
    return Promise.resolve(answer(call))
  }
  const core = {
    get: (path: string, options?: RequestOptions) => record({ method: 'GET', path, options }),
    post: (path: string, body?: unknown, options?: RequestOptions) => record({ method: 'POST', path, body, options }),
    put: (path: string, body?: unknown, options?: RequestOptions) => record({ method: 'PUT', path, body, options }),
    patch: (path: string, body?: unknown, options?: RequestOptions) => record({ method: 'PATCH', path, body, options }),
    delete: (path: string, options?: RequestOptions & { body?: unknown }) => record({ method: 'DELETE', path, options }),
  } as EndpointClient
  return { core, calls }
}

describe('endpoint factories', () => {
  it('each endpoint factory calls the documented path', async () => {
    const { core, calls } = fakeCore()
    const last = () => calls[calls.length - 1]!

    await createOfficeApi(core).studentDays('s1', '2026-04-01', '2026-12-05')
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/attendance/students/s1/days', options: { query: { from: '2026-04-01', to: '2026-12-05' } } })

    await createOfficeApi(core).applyLeave({ studentId: 's1', from: '2026-12-07', to: '2026-12-07', reason: 'sick' } as never, 'k1')
    expect(last()).toMatchObject({ method: 'POST', path: '/v1/attendance/leave', options: { idempotencyKey: 'k1' } })

    await createFeesApi(core).account('s1')
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/fees/accounts/s1' })

    await createFeesApi(core).createOrder({ studentId: 's1', amountPaise: 10_000 } as never, 'k2')
    expect(last()).toMatchObject({ method: 'POST', path: '/v1/fees/online/orders', body: { studentId: 's1', amountPaise: 10_000 }, options: { idempotencyKey: 'k2' } })

    await createFeesApi(core).order('o1')
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/fees/online/orders/o1' })

    await createCommsApi(core).inbox()
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/circulars/inbox' })

    await createLearningApi(core).childHomework('s1')
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/homework/child/s1' })

    await createThreadsApi(core).threads()
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/threads' })

    await createExamsApi(core).studentResults('s1')
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/students/s1/results' })

    await createTimetableApi(core).section('sec', { from: '2026-12-07', to: '2026-12-12' })
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/timetable/sections/sec', options: { query: { from: '2026-12-07', to: '2026-12-12' } } })

    await createPrivacyApi(core).me()
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/privacy/me' })

    await createNotificationsApi(core).unreadCount()
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/notifications/unread-count' })

    await createPeopleApi(core).students({ limit: 50 })
    expect(last()).toMatchObject({ method: 'GET', path: '/v1/students', options: { query: { limit: 50 } } })
  })

  it('fetchAllPages reads every page until the total is reached', async () => {
    const pages = [{ items: [1, 2], total: 3, page: 1, limit: 2 }, { items: [3], total: 3, page: 2, limit: 2 }]
    const seen: number[] = []
    const items = await fetchAllPages(async (page) => {
      seen.push(page)
      return pages[page - 1]!
    }, 2)
    expect(items).toEqual([1, 2, 3])
    expect(seen).toEqual([1, 2])
  })

  it('the office lists read all pages through the shared helper', async () => {
    const { core, calls } = fakeCore()
    await createOfficeApi(core).leave({ status: 'pending' } as never)
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/v1/attendance/leave', options: { query: { status: 'pending', page: 1 } } })
  })
})
