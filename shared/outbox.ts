// The offline outbox (spec "Offline and weak networks"; PRD ATT-1: "works through a dropped connection and is never
// duplicated"). Ported from the web's attendance queue (src/data/attendance/queue.ts), which now runs on the same core.
//
// A write that can't reach the API (no connection, the server down) is saved on the device with the Idempotency-Key it
// was first sent with and resent with that same key until the server accepts it or refuses it for good, so the server
// makes it once. Only the person who saved an item sends it: the queue is filtered by user and school, so a shared
// phone never sends one person's register under someone else's session. Items older than 7 days are dropped unsent,
// unless the item names its own time to live (`ttlMs`): an admissions visit (`ttlMs: null`) is the proof of a visit and
// never expires (spec 2026-12-08 admissions field visits, decision 8).
//
// Pure TypeScript: the platform passes its store (the web: IndexedDB; the app: AsyncStorage) and its `send`.
import { ApiError } from './api/errors'

/** A write still waiting after this long is dropped (and the person told): the device isn't a long-term store. */
export const OUTBOX_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** Whether an item has waited past its time to live: its own `ttlMs` (null: never), else OUTBOX_TTL_MS. */
export function isOutboxItemExpired(item: Pick<OutboxItem, 'createdAt' | 'ttlMs'>, now: number): boolean {
  if (item.ttlMs === null) return false
  return now - item.createdAt > (item.ttlMs ?? OUTBOX_TTL_MS)
}

/** A refusal from someone else's submission winning: 409 conflict, "already_submitted". Theirs stands. */
export function isAlreadySubmitted(error: unknown): error is ApiError {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.code === 'conflict' &&
    (error.details as { reason?: unknown } | undefined)?.reason === 'already_submitted'
  )
}

/**
 * Worth sending again later with the same key: no answer at all (offline, DNS, timeout), the server failing, busy or
 * still running the first attempt (408, 429, 5xx, idempotency_in_progress), the session needing a fresh sign-in or
 * CSRF cookie (after days offline), or the school read-only for now (423, suspended). Anything else is a final answer.
 */
export function isRetryable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true
  if (error.status === 0 || error.status >= 500) return true
  return (
    error.status === 401 ||
    error.status === 408 ||
    error.status === 423 ||
    error.status === 429 ||
    error.code === 'idempotency_in_progress' ||
    error.code === 'csrf_failed'
  )
}

/** What a drain did with one item. */
export type DrainOutcome<I, R = unknown> =
  | { kind: 'sent'; item: I; result: R }
  /** Someone else submitted that register first (409 already_submitted): theirs stands; counts as done. */
  | { kind: 'taken'; item: I; error: ApiError }
  /** The server already took this key's first send (idempotency_key_reused): nothing to send; counts as done. */
  | { kind: 'resolved'; item: I; error: ApiError }
  /** Refused for good (a 4xx other than the retryable ones): dropped, with the reason. */
  | { kind: 'refused'; item: I; error: unknown }
  /** Saved longer than its time to live ago (OUTBOX_TTL_MS unless the item says otherwise): dropped unsent. */
  | { kind: 'expired'; item: I }
  /** Still offline (or the server is down), or the identity couldn't be confirmed: kept for the next try. */
  | { kind: 'kept'; item: I; error: unknown }

/** What the drain asks the platform to do, per item. */
export interface DrainSteps<I, R> {
  expired(item: I): boolean
  /** Before each send: is the session still the item's owner? False stops the drain; a throw keeps the item. */
  confirm?(item: I): Promise<boolean>
  send(item: I): Promise<R>
  /** The item leaves the queue (sent, done, refused or expired). */
  remove(item: I): Promise<void>
  /** The item stays for the next try, with one more attempt counted. */
  retry(item: I): Promise<void>
}

/**
 * Sends the items in order (oldest first). Stops at the first one that is kept: the rest would fail the same way
 * while offline, and run on the next trigger. Items behind it that have expired still leave the queue: with per-item
 * times to live, a never-expiring item (an admissions visit) at the head must not keep a 7-day-old register alive.
 */
export async function drainQueue<I, R>(items: readonly I[], steps: DrainSteps<I, R>): Promise<DrainOutcome<I, R>[]> {
  const outcomes: DrainOutcome<I, R>[] = []
  const sent = await drainUntilKept(items, steps, outcomes)
  if (sent < items.length && outcomes.at(-1)?.kind === 'kept') {
    for (const item of items.slice(sent + 1)) {
      if (!steps.expired(item)) continue
      await steps.remove(item)
      outcomes.push({ kind: 'expired', item })
    }
  }
  return outcomes
}

/** The drain proper; returns the index it stopped at (items.length when it went through them all). */
async function drainUntilKept<I, R>(
  items: readonly I[],
  steps: DrainSteps<I, R>,
  outcomes: DrainOutcome<I, R>[],
): Promise<number> {
  for (const [index, item] of items.entries()) {
    if (steps.expired(item)) {
      await steps.remove(item)
      outcomes.push({ kind: 'expired', item })
      continue
    }
    if (steps.confirm) {
      let same: boolean
      try {
        same = await steps.confirm(item)
      } catch (error) {
        outcomes.push({ kind: 'kept', item, error })
        return index
      }
      if (!same) return index
    }
    let result: R
    try {
      result = await steps.send(item)
    } catch (error) {
      if (isAlreadySubmitted(error)) {
        await steps.remove(item)
        outcomes.push({ kind: 'taken', item, error })
      } else if (error instanceof ApiError && error.code === 'idempotency_key_reused') {
        // Only after the first send went through (a replay in another form): the write is already there.
        await steps.remove(item)
        outcomes.push({ kind: 'resolved', item, error })
      } else if (isRetryable(error)) {
        await steps.retry(item)
        outcomes.push({ kind: 'kept', item, error })
        return index
      } else {
        await steps.remove(item)
        outcomes.push({ kind: 'refused', item, error })
      }
      continue
    }
    await steps.remove(item)
    outcomes.push({ kind: 'sent', item, result })
  }
  return items.length
}

export type OutboxKind = 'register' | 'correction' | 'checkIn' | 'checkOut' | 'visit' | 'rollcall'

export interface OutboxItem {
  /** Unique per item; the same id enqueued again replaces the waiting one. Usually the idempotency key. */
  id: string
  kind: OutboxKind
  /** Who saved it, and in which school (the school's subdomain): only their session sends it. */
  userId: string
  schoolId: string
  /**
   * The role it was made in (a person with two roles sends it only in that one: a register marked as a teacher is
   * held, not sent, under the same person's principal session). Checked by the platform's `confirm`.
   */
  role?: string
  /** Sent with every resend, so the server makes the write once. */
  idempotencyKey: string
  /** The request body, as the API takes it. */
  body: unknown
  /**
   * What the write is aimed at, for `send` and for screens showing it as waiting: a register's
   * "sectionId:date:period|morning", a correction's register id, check-in / check-out's date (YYYY-MM-DD), a hostel
   * roll call's "buildingId:night".
   */
  target: string
  /** When it was saved (ms since the epoch). */
  createdAt: number
  attempts: number
  /**
   * How to name it to the person if it is refused later ("10-A · Period 6"), in their language when it was saved.
   * Display only: never sent, and not part of the write (sameBody ignores it).
   */
  label?: string
  /**
   * How long it may wait unsent before it is dropped (ms). Absent: OUTBOX_TTL_MS (7 days). null: never expires (an
   * admissions visit, the proof of a visit: it waits until it is sent or the person discards it).
   */
  ttlMs?: number | null
}

/** An item as enqueued: createdAt (now) and attempts (0) are filled in when left out. */
export type NewOutboxItem = Omit<OutboxItem, 'createdAt' | 'attempts'> &
  Partial<Pick<OutboxItem, 'createdAt' | 'attempts'>>

/** Where the outbox lives on the device: the whole list, read and written at once. */
export interface OutboxStore {
  load(): Promise<OutboxItem[]>
  save(items: OutboxItem[]): Promise<void>
}

export interface OutboxIdentity {
  userId: string
  schoolId: string
  /** The session's active role (see OutboxItem.role). Listing and flushing filter by person and school only. */
  role?: string
}

export interface OutboxFlushResult {
  /** Accepted, or already done on the server (409 already_submitted, a replayed key). */
  sent: string[]
  /** Dropped unsent: refused for good, or expired. The caller tells the person. */
  failed: string[]
  /** This person's items still waiting. */
  kept: string[]
  /** Each item's outcome, in order, for messages ("already marked by …"). */
  outcomes: DrainOutcome<OutboxItem>[]
}

export interface OutboxDeps {
  store: OutboxStore
  send: (item: OutboxItem) => Promise<unknown>
  now?: () => number
  /** Before each send: is the signed-in session still this item's owner? (A sign-out mid-flush stops it.) */
  confirm?: (item: OutboxItem) => Promise<boolean>
  /**
   * Refuse (throw) an enqueue that reuses a waiting item's id with another body or key: a changed write needs a new
   * Idempotency-Key, or the server would answer the resend with the first write. On by default; the app turns it
   * off in production builds, where the newer item then replaces the waiting one.
   */
  strict?: boolean
  /**
   * Which lane an item drains in (default: one lane). Lanes drain one after another, lowest first, each on its own:
   * an item kept in one lane never holds the items of another (an admissions visit failing must not hold a register).
   */
  lane?: (item: OutboxItem) => number
  /** Whether an item may be tried now (default: always). One that isn't (backing off) is kept untried this flush. */
  ready?: (item: OutboxItem) => boolean
}

/** Whether an enqueue repeats the waiting item's write exactly (key, kind, target and body). */
export function sameBody(a: OutboxItem, b: NewOutboxItem): boolean {
  return (
    a.idempotencyKey === b.idempotencyKey &&
    a.kind === b.kind &&
    a.target === b.target &&
    JSON.stringify(a.body) === JSON.stringify(b.body)
  )
}

const DONE = new Set(['sent', 'taken', 'resolved'])
const FAILED = new Set(['refused', 'expired'])

export function createOutbox({
  store,
  send,
  now = Date.now,
  confirm,
  strict = true,
  lane = () => 0,
  ready = () => true,
}: OutboxDeps) {
  // Every read-modify-write of the store runs one at a time, so an enqueue during a flush is never lost.
  let chain: Promise<unknown> = Promise.resolve()
  const locked = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn)
    chain = run.catch(() => undefined)
    return run
  }
  const update = (fn: (items: OutboxItem[]) => OutboxItem[]) => locked(async () => store.save(fn(await store.load())))
  const isMine = (who: OutboxIdentity) => (i: OutboxItem) => i.userId === who.userId && i.schoolId === who.schoolId
  const mine = async (who: OutboxIdentity) =>
    (await locked(() => store.load())).filter(isMine(who)).sort((a, b) => a.createdAt - b.createdAt)

  const running = new Map<string, Promise<OutboxFlushResult>>()

  const expired = (i: OutboxItem) => isOutboxItemExpired(i, now())

  async function flushOnce(who: OutboxIdentity): Promise<OutboxFlushResult> {
    // Expired items of anyone else go too (unsent and unreported: their owner isn't here); this person's are reported.
    const own = isMine(who)
    await update((all) => all.filter((i) => own(i) || !expired(i)))
    // An item made in another of this person's roles is held (kept, unsent) until a session in that role flushes.
    // An item backing off (ready false) is held too, unless it has expired (it then leaves as usual).
    const items = (await mine(who)).filter(
      (i) => (!i.role || !who.role || i.role === who.role || expired(i)) && (ready(i) || expired(i)),
    )
    const steps: DrainSteps<OutboxItem, unknown> = {
      expired,
      confirm,
      send,
      remove: (i) => update((all) => all.filter((x) => x.id !== i.id)),
      retry: (i) => update((all) => all.map((x) => (x.id === i.id ? { ...x, attempts: x.attempts + 1 } : x))),
    }
    const lanes = [...new Set(items.map(lane))].sort((a, b) => a - b)
    const outcomes: DrainOutcome<OutboxItem>[] = []
    for (const l of lanes)
      outcomes.push(
        ...(await drainQueue(
          items.filter((i) => lane(i) === l),
          steps,
        )),
      )
    const sent = outcomes.filter((o) => DONE.has(o.kind)).map((o) => o.item.id)
    const failed = outcomes.filter((o) => FAILED.has(o.kind)).map((o) => o.item.id)
    const left = new Set([...sent, ...failed])
    const kept = (await mine(who)).map((i) => i.id).filter((id) => !left.has(id))
    return { sent, failed, kept, outcomes }
  }

  return {
    /**
     * Saves a write to send later. The same id again replaces the waiting item only when it is the same write (same
     * key, kind, target and body). A changed body needs a new Idempotency-Key (and so a new id): with `strict` (the
     * default) reusing the id for a different write throws.
     */
    enqueue: (item: NewOutboxItem): Promise<void> =>
      update((all) => {
        const waiting = all.find((x) => x.id === item.id)
        if (waiting && strict && !sameBody(waiting, item)) {
          throw new Error(
            `Outbox item ${item.id} is already waiting with another write: use a new Idempotency-Key for a changed body.`,
          )
        }
        return [
          ...all.filter((x) => x.id !== item.id),
          { ...item, createdAt: item.createdAt ?? now(), attempts: item.attempts ?? 0 },
        ]
      }),
    /** This person's waiting items, oldest first. */
    pending: (who: OutboxIdentity): Promise<OutboxItem[]> => mine(who),
    /**
     * Takes one of this person's waiting items out unsent (the person chose to discard it). False when it isn't
     * waiting (already sent, or someone else's). A send already under way for it may still reach the server.
     */
    discard: (who: OutboxIdentity, id: string): Promise<boolean> =>
      locked(async () => {
        const all = await store.load()
        const own = isMine(who)
        const next = all.filter((i) => !(i.id === id && own(i)))
        if (next.length === all.length) return false
        await store.save(next)
        return true
      }),
    /**
     * Sends this person's waiting items, oldest first. A flush already running for them is joined, not repeated: a
     * caller that joins gets the very same result object, so a caller reporting results can skip one it has seen.
     */
    flush(who: OutboxIdentity): Promise<OutboxFlushResult> {
      const key = `${who.userId}@${who.schoolId}`
      let run = running.get(key)
      if (!run) {
        run = flushOnce(who).finally(() => running.delete(key))
        running.set(key, run)
      }
      return run
    },
  }
}

export type Outbox = ReturnType<typeof createOutbox>
