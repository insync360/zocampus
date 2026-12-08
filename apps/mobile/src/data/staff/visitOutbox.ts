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
import { putUpload, type UploadFetch } from '@shared/api/upload'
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
export const addRefusedVisit = (entry: RefusedVisit) => updateRefused((list) => [...list.filter((r) => r.item.id !== entry.item.id), entry])
/** Takes a refused visit off the list; returns it (null when it wasn't there). */
export async function takeRefusedVisit(id: string): Promise<RefusedVisit | null> {
  let taken: RefusedVisit | null = null
  await updateRefused((list) => {
    taken = list.find((r) => r.item.id === id) ?? null
    return list.filter((r) => r.item.id !== id)
  })
  return taken
}

/** Test only. */
export function resetVisitOutboxForTests(): void {
  chain = Promise.resolve()
  useRefusedVisits.setState({ list: [], loaded: false })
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

export const isFieldAccessRemoved = (error: unknown) => error instanceof ApiError && (error.code as string) === ADMISSIONS_ERRORS.fieldAccessRemoved

async function uploadPhoto(itemId: string, photo: NonNullable<VisitOutboxBody['photo']>): Promise<string> {
  const known = await uploadedId(itemId)
  if (known) return known
  if (!photoExists(photo.uri)) {
    // The phone lost the file (storage cleared): sending again can't help; the person decides.
    throw new ApiError({ code: 'bad_request', status: 400, message: 'The visit photo is no longer on this phone.', details: { reason: PHOTO_NOT_ON_PHONE } })
  }
  const ticket = await admissionsApi.requestPhotoUpload({ contentType: 'image/jpeg', sizeBytes: photo.sizeBytes }, newIdempotencyKey())
  await putUpload(sendFetch, ticket, await readPhotoBody(photo.uri))
  await rememberUpload(itemId, ticket.uploadId)
  return ticket.uploadId
}

/** The server no longer has the uploaded photo (409 photo_missing). */
export const isServerPhotoMissing = (error: unknown) =>
  error instanceof ApiError && error.status === 409 && (refusedReason(error) === 'photo_missing' || (error.code as string) === 'photo_missing')

/** One send of a visit item: the photo, then the visit, under the item's own key. Throws as the API answered. */
export async function sendVisitItem(item: OutboxItem): Promise<VisitResult> {
  const { input, photo } = visitBodyOf(item)
  const post = (photoUploadId: string | null) => admissionsApi.recordVisit({ lead: input.lead, visit: { ...input.visit, photoUploadId } }, item.idempotencyKey)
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
      // Refused for good: kept as stuck (never dropped). A refused upload id is not reused on "Try again".
      await forgetUpload(item.id)
      await addRefusedVisit({ item, reason: refusedReason(error), at: Date.now() })
    }
    throw error
  }
}

/** The visit is on the server: its photo leaves the phone. */
async function finished(item: OutboxItem): Promise<void> {
  const { photo } = visitBodyOf(item)
  if (photo) deletePhoto(photo.uri)
  await forgetUpload(item.id)
}
