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
 * still running the first attempt, or the session needing a fresh sign-in. Anything else is a final answer.
 */
export function isRetryable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true
  if (error.status === 0 || error.status >= 500) return true
  return error.status === 401 || error.status === 408 || error.status === 429 || error.code === 'idempotency_in_progress'
}

export type FlushOutcome =
  | { kind: 'sent'; item: QueuedSubmission; register: ApiRegister }
  /** Someone else submitted that register first: theirs stands. */
  | { kind: 'taken'; item: QueuedSubmission; error: ApiError }
  /** Refused for good (no longer valid): dropped, with the reason. */
  | { kind: 'refused'; item: QueuedSubmission; error: unknown }
  /** Still offline (or the server is down): kept for the next try. */
  | { kind: 'kept'; item: QueuedSubmission; error: unknown }

export interface Identity {
  userId: string
  school: string
}

export interface SubmissionQueueDeps {
  store: QueueStore
  send: (body: SubmitRegisterBody, idempotencyKey: string) => Promise<ApiRegister>
}

/** The queue: save, list and send (one flush at a time). */
export function createSubmissionQueue({ store, send }: SubmissionQueueDeps) {
  let running: Promise<FlushOutcome[]> | null = null
  const mine = async (who: Identity) =>
    (await store.all()).filter((i) => i.userId === who.userId && i.school === who.school).sort((a, b) => a.createdAt.localeCompare(b.createdAt))

  async function flushOnce(who: Identity, stillSignedIn: () => boolean): Promise<FlushOutcome[]> {
    const outcomes: FlushOutcome[] = []
    for (const item of await mine(who)) {
      // Each send goes out with the session's cookie: never send one person's register in someone else's session.
      if (!stillSignedIn()) break
      try {
        const register = await send(item.body, item.key)
        await store.remove(item.key)
        outcomes.push({ kind: 'sent', item, register })
      } catch (error) {
        if (isAlreadySubmitted(error)) {
          await store.remove(item.key)
          outcomes.push({ kind: 'taken', item, error })
        } else if (isRetryable(error)) {
          await store.put({ ...item, attempts: item.attempts + 1 })
          outcomes.push({ kind: 'kept', item, error })
          // Still offline: the rest would fail the same way. Try again on the next trigger.
          break
        } else {
          await store.remove(item.key)
          outcomes.push({ kind: 'refused', item, error })
        }
      }
    }
    return outcomes
  }

  return {
    save: (item: QueuedSubmission) => store.put(item),
    pending: async (who: Identity) => (await mine(who)).map((i) => i.view),
    /**
     * Sends every saved submission of this person, oldest first, while `stillSignedIn` holds. A flush already running
     * is joined, not repeated.
     */
    flush(who: Identity, stillSignedIn: () => boolean = () => true): Promise<FlushOutcome[]> {
      running ??= flushOnce(who, stillSignedIn).finally(() => {
        running = null
      })
      return running
    },
  }
}

export type SubmissionQueue = ReturnType<typeof createSubmissionQueue>
