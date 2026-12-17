// The staff app's offline outbox (spec "Offline and weak networks"): register submissions, register corrections,
// check-in and check-out made without a connection are saved on the phone (AsyncStorage, key `zocampus.outbox`) and
// resent with their first Idempotency-Key until the server accepts or refuses them for good. The rules (filter by
// person and school, 7-day expiry, what counts as sent or refused) are shared with the web: shared/outbox.ts.
// Admissions visits ride the same outbox with no expiry (src/data/staff/visitOutbox.ts sends them), and so do the
// hostel warden's night roll calls (src/data/staff/rollcallOutbox.ts): a refused one (closed at 6 am, corrected by the
// office, no longer the warden) leaves the queue as failed, with its reason, and each boarder's outcome is recorded.
//
// It flushes when the app starts, when it comes back to the foreground, every 30 s while anything waits, and after
// any signed-in call the server answered (the connection is back). Only the signed-in person's own items are sent,
// each only while the session is still theirs: someone else signing in on the same phone never sends them.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useEffect } from 'react'
import { AppState } from 'react-native'
import { create } from 'zustand'
import type { CorrectRegisterBody, SubmitRegisterBody } from '@shared/attendance'
import {
  createOutbox,
  type NewOutboxItem,
  type OutboxFlushResult,
  type OutboxIdentity,
  type OutboxItem,
  type OutboxStore,
} from '@shared/outbox'
import { appApi } from '../../api/client'
import { queryClient } from '../../api/queryClient'
import { usePrefs } from '../../store/prefs'
import { attendanceApi, officeApi } from '../client'
import { useMe } from '../me'
import { recordRollcallOutcomes, resetRollcallOutcomesForTests, sendRollcallItem } from './rollcallOutbox'
import { isVisitReady, resetVisitOutboxForTests, sendVisitItem } from './visitOutbox'

export type { OutboxItem } from '@shared/outbox'

export const OUTBOX_STORAGE_KEY = 'zocampus.outbox'
/** While anything waits, a flush every 30 s (a phone can be "online" with no route to the server). */
export const OUTBOX_RETRY_MS = 30_000
/** A successful call starts a flush at most this often, so a busy screen doesn't resend on every answer. */
const OK_TRIGGER_GAP_MS = 5_000

const KINDS = new Set(['register', 'correction', 'checkIn', 'checkOut', 'visit', 'rollcall'])

function isItem(value: unknown): value is OutboxItem {
  const v = value as Partial<OutboxItem> | null
  return (
    !!v &&
    typeof v === 'object' &&
    typeof v.id === 'string' &&
    typeof v.kind === 'string' &&
    KINDS.has(v.kind) &&
    typeof v.userId === 'string' &&
    typeof v.schoolId === 'string' &&
    typeof v.idempotencyKey === 'string' &&
    typeof v.target === 'string' &&
    typeof v.createdAt === 'number' &&
    typeof v.attempts === 'number'
  )
}

/** The outbox in AsyncStorage: one JSON list. Anything unreadable is dropped rather than sent. */
export const asyncStorageOutboxStore: OutboxStore = {
  async load() {
    const raw = await AsyncStorage.getItem(OUTBOX_STORAGE_KEY)
    if (!raw) return []
    try {
      const parsed = JSON.parse(raw) as unknown
      return Array.isArray(parsed) ? parsed.filter(isItem) : []
    } catch {
      return []
    }
  },
  async save(items) {
    if (items.length) await AsyncStorage.setItem(OUTBOX_STORAGE_KEY, JSON.stringify(items))
    else await AsyncStorage.removeItem(OUTBOX_STORAGE_KEY)
  },
}

/** Sends one item through the shared endpoint factories, always with the item's own key. */
export function sendOutboxItem(item: OutboxItem): Promise<unknown> {
  switch (item.kind) {
    case 'register':
      return attendanceApi.submit(item.body as SubmitRegisterBody, item.idempotencyKey, { currentYear: true })
    case 'correction':
      return attendanceApi.correct(item.target, item.body as CorrectRegisterBody, item.idempotencyKey)
    case 'checkIn':
      return officeApi.checkIn(item.target, item.idempotencyKey)
    case 'checkOut':
      return officeApi.checkOut(item.target, item.idempotencyKey)
    case 'visit':
      return sendVisitItem(item)
    case 'rollcall':
      return sendRollcallItem(item)
  }
}

interface OutboxState {
  /** Who is signed in (from /v1/me), or null: nothing is sent without one. */
  identity: OutboxIdentity | null
  /** The signed-in person's waiting items, oldest first. */
  pending: OutboxItem[]
  /** The last flush that did something, for screens that tell the person what happened. */
  lastResult: OutboxFlushResult | null
}

export const useOutboxState = create<OutboxState>()(() => ({ identity: null, pending: [], lastResult: null }))

const sameIdentity = (a: OutboxIdentity | null, b: OutboxIdentity | null) =>
  a === b || (!!a && !!b && a.userId === b.userId && a.schoolId === b.schoolId && a.role === b.role)

declare const __DEV__: boolean | undefined

const outbox = createOutbox({
  store: asyncStorageOutboxStore,
  send: sendOutboxItem,
  // Read at each call (not captured at load), so a test's clock reaches the time-to-live checks.
  now: () => Date.now(),
  // Checked before each send: a sign-out, another person signing in, or a switch to another role mid-flush stops it.
  confirm: async (item) => {
    const who = useOutboxState.getState().identity
    return (
      !!who && who.userId === item.userId && who.schoolId === item.schoolId && (!item.role || item.role === who.role)
    )
  },
  // Reusing an id for a changed write is a bug: refuse it in development and tests (shared/outbox.ts `strict`).
  strict: typeof __DEV__ === 'undefined' ? true : __DEV__,
  // Visits drain in their own lane, after the rest: a visit failing (its photo, the server) never holds attendance.
  lane: (item) => (item.kind === 'visit' ? 1 : 0),
  // A visit the server keeps failing backs off (src/data/staff/visitOutbox.ts).
  ready: (item) => isVisitReady(item),
})

type FlushListener = (result: OutboxFlushResult) => void
const flushListeners = new Set<FlushListener>()

/** Told after every flush that sent or dropped something (e.g. to say "already marked by …"). Returns the unsubscribe. */
export function onOutboxFlushed(listener: FlushListener): () => void {
  flushListeners.add(listener)
  return () => flushListeners.delete(listener)
}

async function refreshPending(): Promise<void> {
  const who = useOutboxState.getState().identity
  const pending = who ? await outbox.pending(who) : []
  if (sameIdentity(useOutboxState.getState().identity, who)) useOutboxState.setState({ pending })
}

let lastFlushAt = 0
/** Results already reported: a trigger that joined a running flush gets the same object and must not report it again. */
let reported = new WeakSet<OutboxFlushResult>()

/** Sends the signed-in person's waiting items now. Null when no one is signed in. */
export async function flushOutbox(): Promise<OutboxFlushResult | null> {
  const who = useOutboxState.getState().identity
  if (!who) return null
  lastFlushAt = Date.now()
  const result = await outbox.flush(who)
  // Before the pending list changes: a roll-call row never loses its "not sent" mark without its outcome in place.
  recordRollcallOutcomes(result.outcomes)
  await refreshPending()
  if (reported.has(result)) return result
  reported.add(result)
  if (result.sent.length || result.failed.length) {
    useOutboxState.setState({ lastResult: result })
    // What was sent is on the server now: screens read it again (a register then shows as marked).
    if (result.sent.length) void queryClient.invalidateQueries()
    for (const listener of flushListeners) {
      try {
        listener(result)
      } catch {
        // One listener's failure must not stop the others.
      }
    }
  }
  return result
}

/**
 * An item as a screen saves it: the signed-in person, school and active role are filled in; `id` defaults to the key.
 * A changed body is a new write: give it a new Idempotency-Key (the sheet's key is renewed when its input changes
 * after a failure). Reusing a waiting item's id for a different body throws in development and tests.
 */
export type OutboxDraft = Omit<NewOutboxItem, 'userId' | 'schoolId' | 'role' | 'id'> & { id?: string }

/** Saves a write to send when the connection returns. Throws when no one is signed in. */
export async function enqueueOutbox(draft: OutboxDraft): Promise<void> {
  const who = useOutboxState.getState().identity
  if (!who) throw new Error('No one is signed in: nothing can be saved to send later.')
  await outbox.enqueue({
    ...draft,
    id: draft.id ?? draft.idempotencyKey,
    userId: who.userId,
    schoolId: who.schoolId,
    ...(who.role ? { role: who.role } : {}),
  })
  await refreshPending()
}

/** Takes one of the signed-in person's waiting items out unsent (they chose to discard it). False when it isn't waiting. */
export async function discardOutboxItem(id: string): Promise<boolean> {
  const who = useOutboxState.getState().identity
  if (!who) return false
  const done = await outbox.discard(who, id)
  await refreshPending()
  return done
}

/** Sets who is signed in; a new person's items are listed and sent. */
export function setOutboxIdentity(identity: OutboxIdentity | null): void {
  if (sameIdentity(useOutboxState.getState().identity, identity)) return
  useOutboxState.setState({ identity, pending: [], lastResult: null })
  void refreshPending()
  if (identity) void flushOutbox().catch(() => undefined)
}

// Signing out (here, or a refresh the server refused) ends sending at once, whatever screen is open.
usePrefs.subscribe((s) => {
  if (s.role === null) setOutboxIdentity(null)
})

// The triggers run once however many screens use the outbox: the first useOutbox installs them, the last removes them.
let users = 0
let uninstall: (() => void) | null = null

function installTriggers(): () => void {
  const run = () => void flushOutbox().catch(() => undefined)
  const appState = AppState.addEventListener('change', (next) => {
    if (next === 'active') run()
  })
  const timer = setInterval(() => {
    if (useOutboxState.getState().pending.length) run()
  }, OUTBOX_RETRY_MS)
  const stopOk = appApi.onResponseOk(() => {
    if (useOutboxState.getState().pending.length && Date.now() - lastFlushAt >= OK_TRIGGER_GAP_MS) run()
  })
  run()
  return () => {
    appState.remove()
    clearInterval(timer)
    stopOk()
  }
}

/** Test only: forget the triggers' state between tests. */
export function resetOutboxForTests(): void {
  uninstall?.()
  uninstall = null
  users = 0
  lastFlushAt = 0
  reported = new WeakSet()
  flushListeners.clear()
  useOutboxState.setState({ identity: null, pending: [], lastResult: null })
  resetVisitOutboxForTests()
  resetRollcallOutcomesForTests()
}

/** Keeps the outbox's identity on the signed-in person (GET /v1/me and the saved session). */
function useOutboxIdentity(): void {
  const me = useMe()
  const role = usePrefs((s) => s.role)
  const school = usePrefs((s) => s.school)
  const userId = me.data?.user.id ?? null
  const schoolId = me.data?.school.subdomain ?? null
  useEffect(() => {
    // The /v1/me answer must be this session's school, and someone must be signed in.
    const ok = role !== null && !!userId && !!schoolId && school?.subdomain === schoolId
    setOutboxIdentity(ok ? { userId: userId!, schoolId: schoolId!, role: role! } : null)
  }, [role, school?.subdomain, userId, schoolId])
}

export function useOutbox(): {
  pending: OutboxItem[]
  enqueue: (draft: OutboxDraft) => Promise<void>
  flushNow: () => Promise<OutboxFlushResult | null>
} {
  useOutboxIdentity()
  useEffect(() => {
    users += 1
    if (users === 1) uninstall = installTriggers()
    return () => {
      users -= 1
      if (users === 0) {
        uninstall?.()
        uninstall = null
      }
    }
  }, [])
  const pending = useOutboxState((s) => s.pending)
  return { pending, enqueue: enqueueOutbox, flushNow: flushOutbox }
}
