// The offline outbox (shared/outbox.ts): register submissions, corrections, check-in and check-out saved on a phone
// while offline and resent with the same Idempotency-Key until the server accepts or refuses them for good.
import { describe, expect, it } from 'vitest'
import { ApiError } from '../api/errors'
import {
  createOutbox,
  isAlreadySubmitted,
  isOutboxItemExpired,
  isRetryable,
  OUTBOX_TTL_MS,
  type OutboxItem,
  type OutboxStore,
} from '../outbox'

const DAY = 24 * 60 * 60 * 1000
const T0 = Date.parse('2026-12-07T08:00:00Z')

/** A store kept in memory, saving copies the way AsyncStorage's JSON would. */
function memoryStore(initial: OutboxItem[] = []): OutboxStore & { items: OutboxItem[] } {
  const box = {
    items: structuredClone(initial),
    async load() {
      return structuredClone(box.items)
    },
    async save(items: OutboxItem[]) {
      box.items = structuredClone(items)
    },
  }
  return box
}

const PRIYA = { userId: 'u-priya', schoolId: 'aarambh' }
const RAVI = { userId: 'u-ravi', schoolId: 'aarambh' }

function item(over: Partial<OutboxItem> = {}): OutboxItem {
  return {
    id: 'k1',
    kind: 'register',
    userId: PRIYA.userId,
    schoolId: PRIYA.schoolId,
    idempotencyKey: 'k1',
    body: { sectionId: 'sec', date: '2026-12-07', period: null, marks: [] },
    target: 'sec:2026-12-07:morning',
    createdAt: T0,
    attempts: 0,
    ...over,
  }
}

const offline = () => new ApiError({ code: 'network_error', status: 0, message: 'offline' })
const taken = () =>
  new ApiError({
    code: 'conflict',
    status: 409,
    message: 'taken',
    details: { reason: 'already_submitted', markedBy: 'Ravi Kumar', markedAt: '08:55' },
  })

describe('offline outbox', () => {
  it('queued register sends once on reconnect with the same key', async () => {
    const store = memoryStore()
    let online = false
    const sent: { id: string; key: string }[] = []
    const outbox = createOutbox({
      store,
      now: () => T0,
      send: async (i) => {
        if (!online) throw offline()
        sent.push({ id: i.id, key: i.idempotencyKey })
        return { id: 'reg-1' }
      },
    })
    await outbox.enqueue(item({ id: 'k-reg', idempotencyKey: 'k-reg' }))
    expect((await outbox.pending(PRIYA)).map((i) => i.id)).toEqual(['k-reg'])

    // Still offline: kept, with the attempt counted.
    expect(await outbox.flush(PRIYA)).toMatchObject({ sent: [], failed: [], kept: ['k-reg'] })
    expect(store.items[0]!.attempts).toBe(1)

    online = true
    const [a, b] = await Promise.all([outbox.flush(PRIYA), outbox.flush(PRIYA)])
    expect(a).toMatchObject({ sent: ['k-reg'], failed: [], kept: [] })
    expect(b).toEqual(a) // the second trigger joins the running flush
    expect(sent).toEqual([{ id: 'k-reg', key: 'k-reg' }])
    expect(await outbox.pending(PRIYA)).toEqual([])
    // A later trigger has nothing to send.
    expect(await outbox.flush(PRIYA)).toMatchObject({ sent: [], failed: [], kept: [] })
    expect(sent).toHaveLength(1)
  })

  it('queue filters by user and school', async () => {
    const store = memoryStore([
      item({ id: 'mine', idempotencyKey: 'mine' }),
      item({ id: 'ravis', idempotencyKey: 'ravis', userId: RAVI.userId }),
      item({ id: 'other-school', idempotencyKey: 'other-school', schoolId: 'vidya' }),
    ])
    const sentAs: string[] = []
    const outbox = createOutbox({ store, now: () => T0, send: async (i) => void sentAs.push(i.id) })
    expect((await outbox.pending(PRIYA)).map((i) => i.id)).toEqual(['mine'])
    expect((await outbox.pending(RAVI)).map((i) => i.id)).toEqual(['ravis'])

    // Ravi signs in on Priya's phone: only his own item goes out, Priya's stays held for her.
    expect(await outbox.flush(RAVI)).toMatchObject({ sent: ['ravis'], failed: [], kept: [] })
    expect(sentAs).toEqual(['ravis'])
    expect(store.items.map((i) => i.id).sort()).toEqual(['mine', 'other-school'])
  })

  it('stops when the session no longer matches the item mid-flush', async () => {
    let who = PRIYA.userId
    const store = memoryStore([
      item({ id: 'a', idempotencyKey: 'a', createdAt: T0 }),
      item({ id: 'b', idempotencyKey: 'b', createdAt: T0 + 1 }),
    ])
    const sentAs: string[] = []
    const outbox = createOutbox({
      store,
      now: () => T0,
      confirm: async (i) => i.userId === who,
      send: async (i) => {
        sentAs.push(i.id)
        who = RAVI.userId // signed out and someone else signed in during the first send
      },
    })
    expect(await outbox.flush(PRIYA)).toMatchObject({ sent: ['a'], kept: ['b'] })
    expect(sentAs).toEqual(['a'])
  })

  it('409 already_submitted counts as sent', async () => {
    const store = memoryStore([item()])
    const outbox = createOutbox({ store, now: () => T0, send: async () => Promise.reject(taken()) })
    const result = await outbox.flush(PRIYA)
    expect(result).toMatchObject({ sent: ['k1'], failed: [], kept: [] })
    expect(result.outcomes[0]).toMatchObject({ kind: 'taken', item: { id: 'k1' } })
    expect((result.outcomes[0] as { error: ApiError }).error.details).toMatchObject({ markedBy: 'Ravi Kumar' })
    expect(store.items).toEqual([])
    expect(isAlreadySubmitted(taken())).toBe(true)
    expect(isAlreadySubmitted(new ApiError({ code: 'conflict', status: 409, message: 'x' }))).toBe(false)
  })

  it('a replayed key the server already processed counts as sent', async () => {
    const store = memoryStore([item()])
    const reused = new ApiError({ code: 'idempotency_key_reused', status: 422, message: 'reused' })
    const outbox = createOutbox({ store, now: () => T0, send: async () => Promise.reject(reused) })
    expect(await outbox.flush(PRIYA)).toMatchObject({ sent: ['k1'], failed: [], kept: [] })
  })

  it('permanent 4xx drops with a reported failure', async () => {
    const refused = new ApiError({ code: 'validation_failed', status: 400, message: 'bad' })
    const store = memoryStore([
      item({ id: 'bad', idempotencyKey: 'bad', createdAt: T0 }),
      item({ id: 'good', idempotencyKey: 'good', createdAt: T0 + 1 }),
    ])
    const outbox = createOutbox({
      store,
      now: () => T0,
      send: async (i) => (i.id === 'bad' ? Promise.reject(refused) : { ok: true }),
    })
    const result = await outbox.flush(PRIYA)
    expect(result).toMatchObject({ sent: ['good'], failed: ['bad'], kept: [] })
    expect(result.outcomes[0]).toMatchObject({ kind: 'refused', item: { id: 'bad' }, error: refused })
    expect(store.items).toEqual([])
  })

  it('408, 429, 5xx and no answer are kept; the rest of the queue waits behind them', async () => {
    for (const error of [
      new ApiError({ code: 'timeout', status: 408, message: 'slow' }),
      new ApiError({ code: 'rate_limited', status: 429, message: 'busy' }),
      new ApiError({ code: 'internal_error', status: 500, message: 'down' }),
      offline(),
      new Error('fetch failed'),
    ]) {
      expect(isRetryable(error)).toBe(true)
      const store = memoryStore([
        item({ id: 'a', idempotencyKey: 'a', createdAt: T0 }),
        item({ id: 'b', idempotencyKey: 'b', createdAt: T0 + 1 }),
      ])
      let calls = 0
      const outbox = createOutbox({ store, now: () => T0, send: async () => (calls++, Promise.reject(error)) })
      expect(await outbox.flush(PRIYA)).toMatchObject({ sent: [], failed: [], kept: ['a', 'b'] })
      expect(calls).toBe(1)
      expect(store.items.map((i) => [i.id, i.attempts])).toEqual([
        ['a', 1],
        ['b', 0],
      ])
    }
    expect(isRetryable(new ApiError({ code: 'forbidden', status: 403, message: 'no' }))).toBe(false)
  })

  it('items expire after 7 days', async () => {
    const store = memoryStore([
      item({ id: 'old', idempotencyKey: 'old', createdAt: T0 }),
      item({ id: 'new', idempotencyKey: 'new', createdAt: T0 + 6 * DAY }),
    ])
    const sentAs: string[] = []
    const outbox = createOutbox({ store, now: () => T0 + OUTBOX_TTL_MS + 1, send: async (i) => void sentAs.push(i.id) })
    expect(OUTBOX_TTL_MS).toBe(7 * DAY)
    const result = await outbox.flush(PRIYA)
    expect(result).toMatchObject({ sent: ['new'], failed: ['old'], kept: [] })
    expect(result.outcomes[0]).toMatchObject({ kind: 'expired', item: { id: 'old' } })
    expect(sentAs).toEqual(['new'])
  })

  it('an item enqueued while a flush runs is not lost', async () => {
    const store = memoryStore([item({ id: 'a', idempotencyKey: 'a' })])
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const outbox = createOutbox({ store, now: () => T0, send: async (i) => (i.id === 'a' ? gate : undefined) })
    const run = outbox.flush(PRIYA)
    await new Promise((r) => setTimeout(r, 0))
    await outbox.enqueue(item({ id: 'b', idempotencyKey: 'b', createdAt: T0 + 5 }))
    release()
    expect(await run).toMatchObject({ sent: ['a'] })
    expect(store.items.map((i) => i.id)).toEqual(['b'])
  })

  it('enqueue fills in createdAt and attempts, and the same write again replaces the waiting one', async () => {
    const store = memoryStore()
    const outbox = createOutbox({ store, now: () => T0, send: async () => undefined })
    const { createdAt: _c, attempts: _a, ...fresh } = item()
    await outbox.enqueue(fresh)
    await outbox.enqueue({ ...fresh })
    expect(store.items).toEqual([item()])
  })

  it('a changed body under the same id and key is refused: it needs a new key', async () => {
    const store = memoryStore([item()])
    const outbox = createOutbox({ store, now: () => T0, send: async () => undefined })
    await expect(outbox.enqueue({ ...item(), body: { changed: true } })).rejects.toThrow(/new Idempotency-Key/)
    expect(store.items).toEqual([item()])
    // A new key (and id) for the changed write is fine.
    await outbox.enqueue({ ...item(), id: 'k2', idempotencyKey: 'k2', body: { changed: true } })
    expect(store.items.map((i) => i.id)).toEqual(['k1', 'k2'])
    // Lenient (the app's production build): the newer write replaces the waiting one.
    const lenient = createOutbox({
      store: memoryStore([item()]),
      now: () => T0,
      send: async () => undefined,
      strict: false,
    })
    await expect(lenient.enqueue({ ...item(), body: { changed: true } })).resolves.toBeUndefined()
  })

  it("a flush drops every owner's expired items, and reports only this person's", async () => {
    const old = T0
    const store = memoryStore([
      item({ id: 'mine-old', idempotencyKey: 'mine-old', createdAt: old }),
      item({ id: 'ravi-old', idempotencyKey: 'ravi-old', userId: RAVI.userId, createdAt: old }),
      item({ id: 'ravi-new', idempotencyKey: 'ravi-new', userId: RAVI.userId, createdAt: old + 7 * DAY }),
    ])
    const sentAs: string[] = []
    const outbox = createOutbox({
      store,
      now: () => old + OUTBOX_TTL_MS + 1,
      send: async (i) => void sentAs.push(i.id),
    })
    const result = await outbox.flush(PRIYA)
    expect(result).toMatchObject({ sent: [], failed: ['mine-old'], kept: [] })
    expect(result.outcomes.map((o) => o.item.id)).toEqual(['mine-old'])
    expect(sentAs).toEqual([])
    expect(store.items.map((i) => i.id)).toEqual(['ravi-new'])
  })

  it('a caller joining a running flush gets the same result object', async () => {
    const store = memoryStore([item()])
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const outbox = createOutbox({ store, now: () => T0, send: async () => gate })
    const a = outbox.flush(PRIYA)
    const b = outbox.flush(PRIYA)
    release()
    expect(await a).toBe(await b)
  })
})

describe('per-item time to live (admissions visits, spec decision 8)', () => {
  const visit = (over: Partial<OutboxItem> = {}) =>
    item({
      id: 'v1',
      kind: 'visit',
      idempotencyKey: 'v1',
      target: 'lead-new',
      body: { lead: {}, visit: {} },
      ttlMs: null,
      ...over,
    })

  it('an item with ttlMs null survives 30 days, and is still sent', async () => {
    const store = memoryStore([visit()])
    const sentAs: string[] = []
    const outbox = createOutbox({ store, now: () => T0 + 30 * DAY, send: async (i) => void sentAs.push(i.id) })
    expect(isOutboxItemExpired(visit(), T0 + 30 * DAY)).toBe(false)
    const result = await outbox.flush(PRIYA)
    expect(result).toMatchObject({ sent: ['v1'], failed: [], kept: [] })
    expect(sentAs).toEqual(['v1'])
  })

  it('an item with ttlMs null waiting 30 days offline is kept, not expired', async () => {
    const store = memoryStore([visit()])
    const outbox = createOutbox({ store, now: () => T0 + 30 * DAY, send: async () => Promise.reject(offline()) })
    const result = await outbox.flush(PRIYA)
    expect(result).toMatchObject({ sent: [], failed: [], kept: ['v1'] })
    expect(store.items.map((i) => i.id)).toEqual(['v1'])
  })

  it("someone else's never-expiring item is not swept with the expired ones", async () => {
    const store = memoryStore([
      visit({ userId: RAVI.userId }),
      item({ id: 'ravi-reg', idempotencyKey: 'ravi-reg', userId: RAVI.userId }),
    ])
    const outbox = createOutbox({ store, now: () => T0 + 30 * DAY, send: async () => undefined })
    await outbox.flush(PRIYA)
    expect(store.items.map((i) => i.id)).toEqual(['v1'])
  })

  it('an attendance item still expires at 7 days beside a visit', async () => {
    const store = memoryStore([item({ id: 'reg', idempotencyKey: 'reg' }), visit({ createdAt: T0 + 1 })])
    const outbox = createOutbox({ store, now: () => T0 + OUTBOX_TTL_MS + 2, send: async () => undefined })
    const result = await outbox.flush(PRIYA)
    expect(result.outcomes.map((o) => [o.item.id, o.kind])).toEqual([
      ['reg', 'expired'],
      ['v1', 'sent'],
    ])
    expect(isOutboxItemExpired({ createdAt: T0 }, T0 + OUTBOX_TTL_MS)).toBe(false)
    expect(isOutboxItemExpired({ createdAt: T0 }, T0 + OUTBOX_TTL_MS + 1)).toBe(true)
  })

  it('an expired register behind a visit still waiting offline leaves the queue', async () => {
    const store = memoryStore([
      visit({ createdAt: T0 }),
      item({ id: 'reg', idempotencyKey: 'reg', createdAt: T0 + 1 }),
      item({ id: 'fresh', idempotencyKey: 'fresh', createdAt: T0 + OUTBOX_TTL_MS }),
    ])
    const outbox = createOutbox({
      store,
      now: () => T0 + OUTBOX_TTL_MS + 2,
      send: async () => Promise.reject(offline()),
    })
    const result = await outbox.flush(PRIYA)
    expect(result.outcomes.map((o) => [o.item.id, o.kind])).toEqual([
      ['v1', 'kept'],
      ['reg', 'expired'],
    ])
    expect(store.items.map((i) => i.id)).toEqual(['v1', 'fresh'])
  })

  it('lanes: a visit failing (5xx) at the head never holds a register behind it; the register goes first', async () => {
    const store = memoryStore([visit({ createdAt: T0 }), item({ id: 'reg', idempotencyKey: 'reg', createdAt: T0 + 1 })])
    const order: string[] = []
    const outbox = createOutbox({
      store,
      now: () => T0 + 2,
      lane: (i) => (i.kind === 'visit' ? 1 : 0),
      send: async (i) => {
        order.push(i.id)
        if (i.kind === 'visit') throw new ApiError({ code: 'internal_error', status: 500, message: 'down' })
      },
    })
    const result = await outbox.flush(PRIYA)
    expect(order).toEqual(['reg', 'v1'])
    expect(result).toMatchObject({ sent: ['reg'], kept: ['v1'] })
    expect(store.items.map((i) => i.id)).toEqual(['v1'])
  })

  it('lanes: a register offline does not stop the visit lane from being tried', async () => {
    const store = memoryStore([item({ id: 'reg', idempotencyKey: 'reg' }), visit({ createdAt: T0 + 1 })])
    const order: string[] = []
    const outbox = createOutbox({
      store,
      now: () => T0 + 2,
      lane: (i) => (i.kind === 'visit' ? 1 : 0),
      send: async (i) => {
        order.push(i.id)
        if (i.kind === 'register') throw offline()
      },
    })
    const result = await outbox.flush(PRIYA)
    expect(order).toEqual(['reg', 'v1'])
    expect(result).toMatchObject({ sent: ['v1'], kept: ['reg'] })
  })

  it('ready: an item backing off is skipped (kept, untried, not counted as an attempt)', async () => {
    const store = memoryStore([visit({ createdAt: T0 }), visit({ id: 'v2', idempotencyKey: 'v2', createdAt: T0 + 1 })])
    const order: string[] = []
    const outbox = createOutbox({
      store,
      now: () => T0 + 2,
      ready: (i) => i.id !== 'v1',
      send: async (i) => void order.push(i.id),
    })
    const result = await outbox.flush(PRIYA)
    expect(order).toEqual(['v2'])
    expect(result).toMatchObject({ sent: ['v2'], kept: ['v1'] })
    expect(store.items).toMatchObject([{ id: 'v1', attempts: 0 }])
  })

  it('a number ttlMs is its own limit', () => {
    expect(isOutboxItemExpired({ createdAt: T0, ttlMs: DAY }, T0 + DAY + 1)).toBe(true)
    expect(isOutboxItemExpired({ createdAt: T0, ttlMs: 30 * DAY }, T0 + 8 * DAY)).toBe(false)
  })

  it("discard takes out one of this person's waiting items, never someone else's", async () => {
    const store = memoryStore([visit(), visit({ id: 'v2', idempotencyKey: 'v2', userId: RAVI.userId })])
    const outbox = createOutbox({ store, now: () => T0, send: async () => undefined })
    expect(await outbox.discard(PRIYA, 'v2')).toBe(false)
    expect(await outbox.discard(PRIYA, 'v1')).toBe(true)
    expect(await outbox.discard(PRIYA, 'v1')).toBe(false)
    expect(store.items.map((i) => i.id)).toEqual(['v2'])
  })
})
