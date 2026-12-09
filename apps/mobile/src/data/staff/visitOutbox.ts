// Sending an admissions visit from the outbox (spec 2026-12-08 "Offline", decision 8). A visit is one outbox item
// (kind 'visit', ttlMs null: it never expires) holding the VisitInput and the photo file kept on the phone. Each send:
//   1. the photo, if any and not uploaded yet: POST /visits/upload for a ticket, then PUT the bytes to it;
//   2. POST /visits with the item's own Idempotency-Key (its clientId), so it is recorded once however often it goes.
// The upload is remembered per item (AsyncStorage), so a resend after a lost answer posts the same body under the same
// key. The ticket request has a key of its own: the server ties a key to one path and body, and reusing the visit's
// key there would make the visit's own send look like a replay of something else.
//
// A visit is never dropped. The shared outbox takes a refused item out of the queue; before it does, the refused visit
// is copied to its own list here (`zocampus.visits.refused`) with the reason, and the Admissions tab shows it as stuck
// with "Try again" and "Discard". Kept apart from src/data/staff/outbox.ts (which calls sendVisitItem) so the two
// don't import each other.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { create } from 'zustand'
import { ADMISSIONS_ERRORS, type VisitInput, type VisitResult } from '@shared/admissions-field'
import { ApiError, newIdempotencyKey } from '@shared/api/client'
import { putUpload, UploadError, type UploadFetch } from '@shared/api/upload'
import { isRetryable, type OutboxItem } from '@shared/outbox'
import { admissionsApi } from '../client'
import { deletePhoto, photoExists, readPhotoBody } from './visitDevice'

/** What a visit's outbox item carries: the visit as the API takes it (photoUploadId filled at send) and its photo. */
export interface VisitOutboxBody {
  input: VisitInput
  /** The resized JPEG on the phone; null when the parent said no to a photo. */
  photo: { uri: string; sizeBytes: number } | null
}

export const VISIT_UPLOADS_KEY = 'zocampus.visits.uploads'
export const VISIT_REFUSED_KEY = 'zocampus.visits.refused'

/** Why a visit can't be sent until someone acts: the server's code, or 'photo_missing' when its file is gone. */
/** The phone lost the photo file (storage cleared): not the server's 409 photo_missing, which is re-uploaded. */
export const PHOTO_NOT_ON_PHONE = 'photo_not_on_phone'

export type RefusedReason = typeof ADMISSIONS_ERRORS.fieldAccessRemoved | typeof PHOTO_NOT_ON_PHONE | (string & {})

export interface RefusedVisit {
  item: OutboxItem
  reason: RefusedReason
  /** When it was refused (ms). */
  at: number
}

export const visitBodyOf = (item: OutboxItem) => item.body as VisitOutboxBody

async function readJson<T>(key: string, fallback: T): Promise<T> {
  const raw = await AsyncStorage.getItem(key)
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

// ── Uploaded photos, per item ─────────────────────────────────────────────────────────────────────────────────────

async function uploadedId(itemId: string): Promise<string | null> {
  const map = await readJson<Record<string, string>>(VISIT_UPLOADS_KEY, {})
  return typeof map[itemId] === 'string' ? map[itemId] : null
}

async function rememberUpload(itemId: string, uploadId: string | null): Promise<void> {
  const map = await readJson<Record<string, string>>(VISIT_UPLOADS_KEY, {})
  if (uploadId) map[itemId] = uploadId
  else delete map[itemId]
  if (Object.keys(map).length) await AsyncStorage.setItem(VISIT_UPLOADS_KEY, JSON.stringify(map))
  else await AsyncStorage.removeItem(VISIT_UPLOADS_KEY)
}

/** Forget the photo's upload (it was refused, or the visit is gone): the next send asks for a new ticket. */
export const forgetUpload = (itemId: string) => rememberUpload(itemId, null)

// ── Refused visits ────────────────────────────────────────────────────────────────────────────────────────────────

interface RefusedState {
  /** Every refused visit on the phone (all people: screens filter by the signed-in person). */
  list: RefusedVisit[]
  loaded: boolean
}

export const useRefusedVisits = create<RefusedState>()(() => ({ list: [], loaded: false }))

let chain: Promise<unknown> = Promise.resolve()
/** Every change of the refused list runs one at a time. */
function updateRefused(fn: (list: RefusedVisit[]) => RefusedVisit[]): Promise<RefusedVisit[]> {
  const run = chain.then(async () => {
    const next = fn(await readJson<RefusedVisit[]>(VISIT_REFUSED_KEY, []))
    if (next.length) await AsyncStorage.setItem(VISIT_REFUSED_KEY, JSON.stringify(next))
    else await AsyncStorage.removeItem(VISIT_REFUSED_KEY)
    useRefusedVisits.setState({ list: next, loaded: true })
    return next
  })
  chain = run.catch(() => undefined)
  return run
}

export const loadRefusedVisits = () => updateRefused((list) => (Array.isArray(list) ? list : []))
export const addRefusedVisit = (entry: RefusedVisit) =>
  updateRefused((list) => [...list.filter((r) => r.item.id !== entry.item.id), entry])
/**
 * Takes a refused visit off the list; returns it (null when it wasn't there). With `at`, only the entry refused at that
 * time: a newer refusal of the same visit (its resend refused again meanwhile) stays listed.
 */
export async function takeRefusedVisit(id: string, at?: number): Promise<RefusedVisit | null> {
  let taken: RefusedVisit | null = null
  await updateRefused((list) => {
    taken = list.find((r) => r.item.id === id && (at === undefined || r.at === at)) ?? null
    return taken ? list.filter((r) => r !== taken) : list
  })
  return taken
}

/** A refused visit, still on the list (null when it isn't). */
export async function peekRefusedVisit(id: string): Promise<RefusedVisit | null> {
  return (await loadRefusedVisits()).find((r) => r.item.id === id) ?? null
}

// ── Discarded this session ────────────────────────────────────────────────────────────────────────────────────────

/** Visits the person discarded: a send already under way for one must not bring it back as stuck. */
const discarded = new Set<string>()
export const markDiscarded = (id: string) => discarded.add(id)

// ── Backing off ───────────────────────────────────────────────────────────────────────────────────────────────────

/** After the server (or storage) failed a visit this many times in a row, it waits before the next try. */
const BACKOFF_AFTER = 2
const BACKOFF_FIRST_MS = 60_000
const BACKOFF_MAX_MS = 30 * 60_000

const backoff = new Map<string, { failures: number; nextAt: number }>()

/** Whether a visit may be tried now (the outbox's `ready`): other kinds always may. Offline failures never back off. */
export function isVisitReady(item: Pick<OutboxItem, 'id' | 'kind'>, now: number = Date.now()): boolean {
  if (item.kind !== 'visit') return true
  const b = backoff.get(item.id)
  return !b || now >= b.nextAt
}

function failedAnswer(id: string): void {
  const failures = (backoff.get(id)?.failures ?? 0) + 1
  const wait =
    failures < BACKOFF_AFTER ? 0 : Math.min(BACKOFF_FIRST_MS * 2 ** (failures - BACKOFF_AFTER), BACKOFF_MAX_MS)
  backoff.set(id, { failures, nextAt: Date.now() + wait })
}

/** "Try again": the person asked, so it goes now. */
export const clearBackoff = (id: string) => backoff.delete(id)

/** Test only. */
export function resetVisitOutboxForTests(): void {
  chain = Promise.resolve()
  useRefusedVisits.setState({ list: [], loaded: false })
  discarded.clear()
  backoff.clear()
}

// ── Sending ───────────────────────────────────────────────────────────────────────────────────────────────────────

const sendFetch: UploadFetch<Blob> = (url, init) => fetch(url, init)

/** The reason a refusal is kept under: an admissions code (field_access_removed …), or the API's code. */
export function refusedReason(error: unknown): RefusedReason {
  if (error instanceof ApiError) {
    const reason = (error.details as { reason?: unknown } | undefined)?.reason
    return typeof reason === 'string' ? reason : String(error.code)
  }
  return 'unknown'
}

export const isFieldAccessRemoved = (error: unknown) =>
  error instanceof ApiError && error.code === ADMISSIONS_ERRORS.fieldAccessRemoved

async function uploadPhoto(itemId: string, photo: NonNullable<VisitOutboxBody['photo']>): Promise<string> {
  const known = await uploadedId(itemId)
  if (known) return known
  if (!photoExists(photo.uri)) {
    // The phone lost the file (storage cleared): sending again can't help; the person decides.
    throw new ApiError({
      code: 'bad_request',
      status: 400,
      message: 'The visit photo is no longer on this phone.',
      details: { reason: PHOTO_NOT_ON_PHONE },
    })
  }
  const once = async () => {
    const ticket = await admissionsApi.requestPhotoUpload(
      { contentType: 'image/jpeg', sizeBytes: photo.sizeBytes },
      newIdempotencyKey(),
    )
    await putUpload(sendFetch, ticket, await readPhotoBody(photo.uri))
    return ticket.uploadId
  }
  let uploadId: string
  try {
    uploadId = await once()
  } catch (error) {
    if (!isStorageRefusal(error)) throw error
    // Storage refused the PUT (an expired signature, a header mismatch): one fresh ticket, then the person decides.
    try {
      uploadId = await once()
    } catch (again) {
      if (!isStorageRefusal(again)) throw again
      throw new ApiError({
        code: 'bad_request',
        status: 400,
        message: 'The visit photo could not be uploaded.',
        details: { reason: UPLOAD_REFUSED },
      })
    }
  }
  await rememberUpload(itemId, uploadId)
  return uploadId
}

/** Storage answered the PUT with a final 4xx (not 408 or 429, which are worth sending again). */
const isStorageRefusal = (error: unknown) =>
  error instanceof UploadError &&
  error.status >= 400 &&
  error.status < 500 &&
  error.status !== 408 &&
  error.status !== 429

/** Storage refused the photo twice. */
export const UPLOAD_REFUSED = 'upload_refused'

/**
 * A failure the server or storage answered, worth waiting on: not offline (nothing answered), not a sign-in being
 * refreshed (401), not the first send still running (409 idempotency_in_progress). Those settle by themselves.
 */
function countsTowardBackoff(error: unknown): boolean {
  const status = answeredStatus(error)
  if (status === 0 || status === 401) return false
  return !(error instanceof ApiError && error.code === 'idempotency_in_progress')
}

/** The HTTP status a failed send got: 0 when nothing answered (offline). */
function answeredStatus(error: unknown): number {
  if (error instanceof ApiError || error instanceof UploadError) return error.status
  return 0
}

/** The server no longer has the uploaded photo (409 photo_missing). */
export const isServerPhotoMissing = (error: unknown) =>
  error instanceof ApiError && error.status === 409 && refusedReason(error) === PHOTO_MISSING

/** The server's 409 reason when an upload it was given is gone (details.reason, code 'conflict'). */
const PHOTO_MISSING = 'photo_missing'

/** One send of a visit item: the photo, then the visit, under the item's own key. Throws as the API answered. */
export async function sendVisitItem(item: OutboxItem): Promise<VisitResult> {
  const { input, photo } = visitBodyOf(item)
  const post = (photoUploadId: string | null) =>
    admissionsApi.recordVisit({ lead: input.lead, visit: { ...input.visit, photoUploadId } }, item.idempotencyKey)
  try {
    let result: VisitResult
    try {
      result = await post(photo ? await uploadPhoto(item.id, photo) : null)
    } catch (error) {
      // 409 photo_missing: the server deletes uploads no visit claimed within 7 days, so a visit stuck that long asks
      // for a new ticket and uploads the photo again from the phone (the file is kept until the visit is accepted),
      // then posts again under the same key.
      if (!photo || !isServerPhotoMissing(error)) throw error
      await forgetUpload(item.id)
      result = await post(await uploadPhoto(item.id, photo))
    }
    await finished(item)
    return result
  } catch (error) {
    if (error instanceof ApiError && error.code === 'idempotency_key_reused') {
      // The server already recorded this key's first send: the visit is there (the outbox counts it as done).
      await finished(item)
    } else if (!isRetryable(error)) {
      // Refused for good: kept as stuck (never dropped), unless the person discarded it while it was being sent.
      // A refused upload id is not reused on "Try again".
      backoff.delete(item.id)
      await forgetUpload(item.id)
      if (!discarded.has(item.id)) await addRefusedVisit({ item, reason: refusedReason(error), at: Date.now() })
    } else if (countsTowardBackoff(error)) {
      // The server or storage answered with a failure: wait longer each time (offline costs nothing to retry).
      failedAnswer(item.id)
    }
    throw error
  }
}

/**
 * The visit is on the server: its photo leaves the phone, and so does any stuck card for it (review m9: the app died
 * after keeping a refusal but before the outbox removed the item, so the next start sent it from the outbox).
 */
async function finished(item: OutboxItem): Promise<void> {
  backoff.delete(item.id)
  const { photo } = visitBodyOf(item)
  if (photo) deletePhoto(photo.uri)
  await forgetUpload(item.id)
  await takeRefusedVisit(item.id)
}
