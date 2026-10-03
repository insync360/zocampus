// The offline queue for attendance submissions (Prompt 13; PRD ATT-1: "works through a dropped connection and is never
// duplicated"). A submission that can't reach the API (the phone is offline, the network drops, the server is down)
// is saved on the phone in IndexedDB with the Idempotency-Key it was first sent with, and resent with that same key
// when the connection returns or the app opens again. The server makes the register once: a resend within a day gets
// the first answer back, a later one finds the register by its key (server/src/attendance/register-writes.ts).
//
// Only the person who saved a submission sends it (the queue is filtered by user and school), so a shared phone never
// sends one person's register with another's session. Entries leave the queue when the API accepts them, or refuses
// them for good (someone else submitted that register first, or it is no longer valid); the caller reports those.
import type { ApiRegister, SubmitRegisterBody } from '@shared/attendance'
import { ApiError } from '@/lib/api'
import type { PendingRegister } from '@/store/attendanceCache'

export interface QueuedSubmission {
  /** The submission's Idempotency-Key; also its key in the store. */
  key: string
  /** Who saved it, and in which school: only their session sends it. */
  userId: string
  school: string
  /** The role it was marked in (a person with two roles sends it only in that one). */
  role?: string
  createdAt: string
  attempts: number
  /** "10-A · Period 6", for messages about it. */
  label: string
  /** As sent to the API (API ids). */
  body: SubmitRegisterBody
  /** As the screens show it while it waits (app ids). */
  view: PendingRegister
}

export interface QueueStore {
  all(): Promise<QueuedSubmission[]>
  put(item: QueuedSubmission): Promise<void>
  remove(key: string): Promise<void>
}

/** In memory: tests, and browsers without IndexedDB (the queue then lasts until the tab closes). */
export class MemoryQueueStore implements QueueStore {
  readonly items = new Map<string, QueuedSubmission>()
  async all() {
    return [...this.items.values()].map((i) => structuredClone(i))
  }
  async put(item: QueuedSubmission) {
    this.items.set(item.key, structuredClone(item))
  }
  async remove(key: string) {
    this.items.delete(key)
  }
}

const DB_NAME = 'school-os-offline'
const STORE = 'attendance-submissions'

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'))
  })
}

/** The queue in IndexedDB: one object store, keyed by the Idempotency-Key. */
export function indexedDbQueueStore(factory: IDBFactory): QueueStore {
  let db: Promise<IDBDatabase> | null = null
  const open = () => {
    db ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = factory.open(DB_NAME, 1)
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'key' })
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error ?? new Error('IndexedDB is unavailable'))
    }).catch((error: unknown) => {
      db = null
      throw error
    })
    return db
  }
  const run = async <T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const tx = (await open()).transaction(STORE, mode)
    const result = request(fn(tx.objectStore(STORE)))
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
    })
    return result
  }
  return {
    all: () => run('readonly', (s) => s.getAll() as IDBRequest<QueuedSubmission[]>),
    put: async (item) => {
      await run('readwrite', (s) => s.put(item))
    },
    remove: async (key) => {
      await run('readwrite', (s) => s.delete(key))
    },
  }
}

/** The browser's store, or memory where there is no IndexedDB (Node tests, a locked-down browser). */
export function defaultQueueStore(): QueueStore {
  return typeof indexedDB === 'undefined' ? new MemoryQueueStore() : indexedDbQueueStore(indexedDB)
}

/** A refusal from someone else's submission winning: 409 conflict, "already_submitted". */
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
 * still running the first attempt, the session needing a fresh sign-in or CSRF cookie (after days offline), or the
 * school read-only for now (suspended). Anything else is a final answer.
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

/** A submission still waiting after this long is dropped (and the teacher told): the phone isn't a long-term store. */
export const QUEUE_TTL_MS = 7 * 24 * 60 * 60 * 1000

export type FlushOutcome =
  | { kind: 'sent'; item: QueuedSubmission; register: ApiRegister }
  /** Someone else submitted that register first: theirs stands. */
  | { kind: 'taken'; item: QueuedSubmission; error: ApiError }
  /** Refused for good (no longer valid): dropped, with the reason. */
  | { kind: 'refused'; item: QueuedSubmission; error: unknown }
  /** The server already has this submission's first answer under another form (its key was used): nothing to send. */
  | { kind: 'resolved'; item: QueuedSubmission; error: ApiError }
  /** Saved longer than QUEUE_TTL_MS ago: dropped unsent. */
  | { kind: 'expired'; item: QueuedSubmission }
  /** Still offline (or the server is down): kept for the next try. */
  | { kind: 'kept'; item: QueuedSubmission; error: unknown }

export interface Identity {
  userId: string
  school: string
}

export interface SubmissionQueueDeps {
  store: QueueStore
  send: (body: SubmitRegisterBody, idempotencyKey: string) => Promise<ApiRegister>
  now?: () => number
}

/**
 * Before each send: is the person the server sees for this browser's cookie still the one who saved the submission?
 * (Another tab may have signed someone else in.) Throws when it can't tell (offline): the item is kept.
 */
export type ConfirmIdentity = (item: QueuedSubmission) => Promise<boolean>

/** The queue: save, list and send (one flush per person at a time). */
export function createSubmissionQueue({ store, send, now = Date.now }: SubmissionQueueDeps) {
  const running = new Map<string, Promise<FlushOutcome[]>>()
  const mine = async (who: Identity) =>
    (await store.all()).filter((i) => i.userId === who.userId && i.school === who.school).sort((a, b) => a.createdAt.localeCompare(b.createdAt))

  async function flushOnce(who: Identity, confirm: ConfirmIdentity): Promise<FlushOutcome[]> {
    const outcomes: FlushOutcome[] = []
    for (const item of await mine(who)) {
      if (now() - Date.parse(item.createdAt) > QUEUE_TTL_MS) {
        await store.remove(item.key)
        outcomes.push({ kind: 'expired', item })
        continue
      }
      // Each send goes out with the browser's cookie: never send one person's register in someone else's session.
      let same: boolean
      try {
        same = await confirm(item)
      } catch (error) {
        outcomes.push({ kind: 'kept', item, error })
        break
      }
      if (!same) break
      let register: ApiRegister
      try {
        register = await send(item.body, item.key)
      } catch (error) {
        if (isAlreadySubmitted(error)) {
          await store.remove(item.key)
          outcomes.push({ kind: 'taken', item, error })
        } else if (error instanceof ApiError && error.code === 'idempotency_key_reused') {
          // Only after the first send went through (a replay in another form): the register is already there.
          await store.remove(item.key)
          outcomes.push({ kind: 'resolved', item, error })
        } else if (isRetryable(error)) {
          await store.put({ ...item, attempts: item.attempts + 1 })
          outcomes.push({ kind: 'kept', item, error })
          // Still offline: the rest would fail the same way. Try again on the next trigger.
          break
        } else {
          await store.remove(item.key)
          outcomes.push({ kind: 'refused', item, error })
        }
        continue
      }
      await store.remove(item.key)
      outcomes.push({ kind: 'sent', item, register })
    }
    return outcomes
  }

  return {
    save: (item: QueuedSubmission) => store.put(item),
    pending: async (who: Identity) => (await mine(who)).map((i) => i.view),
    /**
     * Sends every saved submission of this person, oldest first, each only after `confirm` says the server still sees
     * them. A flush already running for the same person is joined, not repeated.
     */
    flush(who: Identity, confirm: ConfirmIdentity): Promise<FlushOutcome[]> {
      const id = `${who.userId}@${who.school}`
      let run = running.get(id)
      if (!run) {
        run = flushOnce(who, confirm).finally(() => running.delete(id))
        running.set(id, run)
      }
      return run
    },
  }
}

export type SubmissionQueue = ReturnType<typeof createSubmissionQueue>
