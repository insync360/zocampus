// The Admissions tab's data (spec 2026-12-08 "The app's Admissions tab"): my leads (owner = me), a lead with its
// visits, my visits today, the field stage moves and notes, and the visits waiting on this phone. Writes to a lead
// (stage, notes) are online calls; a visit always goes through the outbox (src/data/staff/visitOutbox.ts).
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef } from 'react'
import {
  CONSENT_VERSION,
  LEADS_PAGE_MAX,
  VISIT_STUCK_AFTER_MS,
  visitBody,
  type ApiLead,
  type ConsentLang,
  type EnquiryStage,
  type VisitInput,
  type VisitLeadInput,
  type VisitOutcome,
} from '@shared/admissions-field'
import { newIdempotencyKey } from '@shared/api/client'

/** Someone else's family as a field person sees it (child, class, owner, my own visits): shared with the server. */
export { isReadOnlyLead, type ApiLeadReadOnly } from '@shared/admissions-field'
import type { OutboxItem } from '@shared/outbox'
import { admissionsApi } from '../client'
import { asyncStorageOutboxStore, discardOutboxItem, enqueueOutbox, flushOutbox, useOutboxState } from './outbox'
import { cameraLeftovers, deletePhoto, keptPhotos } from './visitDevice'
import {
  clearBackoff,
  forgetUpload,
  loadRefusedVisits,
  markDiscarded,
  peekRefusedVisit,
  takeRefusedVisit,
  useRefusedVisits,
  visitBodyOf,
  type RefusedReason,
  type RefusedVisit,
  type VisitOutboxBody,
} from './visitOutbox'

export const ADMISSIONS_KEY = ['admissions'] as const
export const myLeadsKey = [...ADMISSIONS_KEY, 'leads', 'mine'] as const
export const leadKey = (id: string) => [...ADMISSIONS_KEY, 'lead', id] as const
export const leadVisitsKey = (id: string) => [...ADMISSIONS_KEY, 'lead', id, 'visits'] as const
export const myVisitsKey = (staffId: string | null, date: string) =>
  [...ADMISSIONS_KEY, 'visits', staffId, date] as const

/** GET /leads?mine=1: only what the server says is mine (one page: a field person's own leads stay well under it). */
export function useMyLeads() {
  return useQuery({ queryKey: myLeadsKey, queryFn: () => admissionsApi.leads({ mine: true, limit: LEADS_PAGE_MAX }) })
}

export function useLead(id: string | null) {
  return useQuery({
    queryKey: leadKey(id ?? ''),
    queryFn: () => admissionsApi.lead(id!),
    enabled: !!id,
  })
}

export function useLeadVisits(id: string | null) {
  return useQuery({ queryKey: leadVisitsKey(id ?? ''), queryFn: () => admissionsApi.leadVisits(id!), enabled: !!id })
}

/** The visits I recorded today (IST date from the server). */
export function useMyVisitsToday(staffId: string | null, today: string) {
  return useQuery({
    queryKey: myVisitsKey(staffId, today),
    queryFn: () => admissionsApi.visits({ personId: staffId!, date: today }),
    enabled: !!staffId,
  })
}

const OPEN = (stage: EnquiryStage) => stage !== 'admitted' && stage !== 'lost'

export interface TodayGroups {
  /** New families assigned to me, not visited yet (stage New). */
  fresh: ApiLead[]
  /** Open leads whose follow-up is today or overdue, earliest first. */
  due: ApiLead[]
}

/** Today's lists from my leads: new families, and follow-ups due today (and overdue). */
export function groupToday(leads: readonly ApiLead[], today: string): TodayGroups {
  const fresh = leads.filter((l) => l.stage === 'new')
  const due = leads
    .filter((l) => OPEN(l.stage) && l.stage !== 'new' && l.nextFollowUp !== null && l.nextFollowUp <= today)
    .sort((a, b) => (a.nextFollowUp ?? '').localeCompare(b.nextFollowUp ?? ''))
  return { fresh, due }
}

/** My leads matching a search on the child's or parent's name, phone, area or class. */
export function filterLeads(leads: readonly ApiLead[], query: string): ApiLead[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...leads]
  const digits = q.replace(/[^0-9]/g, '')
  return leads.filter(
    (l) =>
      l.childName.toLowerCase().includes(q) ||
      l.parentName.toLowerCase().includes(q) ||
      (l.area ?? '').toLowerCase().includes(q) ||
      l.classApplying.toLowerCase().includes(q) ||
      (digits.length >= 3 && l.phone.replace(/[^0-9]/g, '').includes(digits)),
  )
}

/** Stage moves from the field (fieldMayMove): Contacted, or Lost with a reason. Online only. */
export function useMoveLead(id: string) {
  const client = useQueryClient()
  const key = useRef(newIdempotencyKey())
  return useMutation({
    mutationFn: (change: { stage: 'contacted' } | { stage: 'lost'; lostReason: string }) =>
      admissionsApi.updateLead(id, change, key.current),
    onSuccess: (lead) => {
      key.current = newIdempotencyKey()
      client.setQueryData(leadKey(id), lead)
      void client.invalidateQueries({ queryKey: myLeadsKey })
    },
    onError: () => {
      key.current = newIdempotencyKey()
    },
  })
}

export function useAddNote(id: string) {
  const client = useQueryClient()
  const key = useRef(newIdempotencyKey())
  return useMutation({
    mutationFn: (text: string) => admissionsApi.addNote(id, { text }, key.current),
    onSuccess: (lead) => {
      key.current = newIdempotencyKey()
      client.setQueryData(leadKey(id), lead)
    },
    onError: () => {
      key.current = newIdempotencyKey()
    },
  })
}

// ── Recording a visit ─────────────────────────────────────────────────────────────────────────────────────────────

/** What the visit flow collected, all at the shutter except the outcome. */
export interface VisitDraft {
  clientId: string
  lead: VisitLeadInput
  /** How the visit is named on this phone ("Aarohi Rao · Class 1") when the lead is sent by id alone. */
  shownAs?: { childName: string; classApplying: string }
  consent: { given: boolean; parentName: string | null; lang: ConsentLang }
  photo: { uri: string; sizeBytes: number } | null
  fix: { lat: number; lng: number; accuracyM: number; locationAt: number; mocked: boolean }
  /** The shutter (the phone's clock), ms. */
  capturedAt: number
  outcome: VisitOutcome
  note?: string
  nextFollowUp?: string
}

/** The outbox item a visit is saved as: kind 'visit', never expiring, keyed by its clientId. */
export function visitOutboxDraft(
  d: VisitDraft,
): Omit<OutboxItem, 'userId' | 'schoolId' | 'role' | 'createdAt' | 'attempts'> {
  const input: VisitInput = {
    lead: d.lead,
    visit: {
      clientId: d.clientId,
      photoUploadId: null,
      consent: {
        given: d.consent.given,
        parentName: d.consent.given ? d.consent.parentName : null,
        version: CONSENT_VERSION,
        lang: d.consent.lang,
      },
      lat: d.fix.lat,
      lng: d.fix.lng,
      accuracyM: d.fix.accuracyM,
      locationAt: new Date(d.fix.locationAt).toISOString(),
      capturedAt: new Date(d.capturedAt).toISOString(),
      mockLocation: d.fix.mocked,
      outcome: d.outcome,
      ...(d.note?.trim() ? { note: d.note.trim() } : {}),
      ...(d.nextFollowUp ? { nextFollowUp: d.nextFollowUp } : {}),
    },
  }
  const body: VisitOutboxBody = { input, photo: d.consent.given ? d.photo : null }
  return {
    id: d.clientId,
    kind: 'visit',
    idempotencyKey: d.clientId,
    body,
    target: d.lead.id ?? 'new',
    // Shown on this phone only ("Rahul · Class 1"), never sent.
    label: `${d.shownAs?.childName ?? d.lead.childName ?? ''} · ${d.shownAs?.classApplying ?? d.lead.classApplying ?? ''}`,
    ttlMs: null,
  }
}

/** How long the visit flow waits for a location fix before offering Try again (a setting, so tests can shorten it). */
export const visitTiming = { fixTimeoutMs: 20_000 }

/** The visit isn't what the API takes (shared visitBody): saving it would only strand it as refused. */
export class VisitInvalidError extends Error {
  override name = 'VisitInvalidError'
  constructor(readonly issues: string[]) {
    super(`The visit can't be sent as it is: ${issues.join('; ')}`)
  }
}

/**
 * Saves the visit to the outbox (it is safe on the phone from here) and starts sending it. It is checked against the
 * API's own schema first: a 400 later could only be discarded, losing the proof. Throws VisitInvalidError.
 */
export async function saveVisit(d: VisitDraft): Promise<void> {
  const draft = visitOutboxDraft(d)
  const { input } = draft.body as VisitOutboxBody
  const checked = visitBody.safeParse(input)
  if (!checked.success)
    throw new VisitInvalidError(checked.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`))
  await enqueueOutbox(draft)
  void flushOutbox().catch(() => undefined)
}

// ── Visits waiting on this phone ──────────────────────────────────────────────────────────────────────────────────

export type WaitingState = 'waiting' | 'stuck' | 'refused'

export interface WaitingVisit {
  id: string
  item: OutboxItem
  state: WaitingState
  /** For a refused visit: why. */
  reason: RefusedReason | null
}

/** A visit still waiting this long after it was saved shows as stuck. */
export const isStuck = (item: Pick<OutboxItem, 'createdAt'>, now: number) => now - item.createdAt > VISIT_STUCK_AFTER_MS

/** The signed-in person's visits not on the server yet: refused ones first, then the oldest. */
export function waitingVisits(
  pending: readonly OutboxItem[],
  refused: readonly RefusedVisit[],
  who: { userId: string; schoolId: string } | null,
  now: number,
): WaitingVisit[] {
  if (!who) return []
  const mine = (i: OutboxItem) => i.userId === who.userId && i.schoolId === who.schoolId
  const stuckOnes: WaitingVisit[] = refused
    .filter((r) => mine(r.item))
    .map((r) => ({ id: r.item.id, item: r.item, state: 'refused', reason: r.reason }))
  const queued: WaitingVisit[] = pending
    .filter((i) => i.kind === 'visit' && mine(i) && !stuckOnes.some((s) => s.id === i.id))
    .map((i) => ({ id: i.id, item: i, state: isStuck(i, now) ? 'stuck' : 'waiting', reason: null }))
  return [...stuckOnes, ...queued]
}

/** The visits waiting on this phone for the signed-in person (re-read when the outbox or the refused list changes). */
export function useWaitingVisits(now: number = Date.now()): WaitingVisit[] {
  const pending = useOutboxState((s) => s.pending)
  const identity = useOutboxState((s) => s.identity)
  const refused = useRefusedVisits((s) => s.list)
  const loaded = useRefusedVisits((s) => s.loaded)
  useEffect(() => {
    if (!loaded) void loadRefusedVisits()
  }, [loaded])
  // Minutes are plenty for "stuck after 3 days".
  const minute = Math.floor(now / 60_000)
  return useMemo(() => waitingVisits(pending, refused, identity, minute * 60_000), [pending, refused, identity, minute])
}

/**
 * "Try again": a refused visit goes back into the outbox under its own key, and only then leaves the refused list (if
 * the re-queue fails, it is still listed: never in neither); then everything waiting is sent, the visit at once.
 */
export async function retryVisit(id: string): Promise<void> {
  const refused = await peekRefusedVisit(id)
  if (refused) {
    const { item } = refused
    await enqueueOutbox({
      id: item.id,
      kind: item.kind,
      idempotencyKey: item.idempotencyKey,
      body: item.body,
      target: item.target,
      label: item.label,
      ttlMs: null,
      createdAt: item.createdAt,
    })
    // Only the entry read: if the resend was refused again meanwhile, that newer refusal stays.
    await takeRefusedVisit(id, refused.at)
  }
  clearBackoff(id)
  await flushOutbox()
}

/** "Discard" (after the person confirmed the proof will be lost): the visit and its photo leave the phone. */
export async function discardVisit(id: string): Promise<void> {
  // A send already under way must not bring it back as stuck.
  markDiscarded(id)
  const refused = await takeRefusedVisit(id)
  const pending = useOutboxState.getState().pending.find((i) => i.id === id)
  const item = refused?.item ?? pending
  if (pending) await discardOutboxItem(id)
  if (item) {
    const { photo } = visitBodyOf(item)
    if (photo) deletePhoto(photo.uri)
  }
  await forgetUpload(id)
}

// ── Photo files no visit names ────────────────────────────────────────────────────────────────────────────────────

/**
 * The camera's own files the visit flow took (full-size, in the picker's cache), recorded the moment the camera returns
 * and forgotten once resized or deleted: if the app is killed in between, the sweep deletes exactly these, and no other
 * file in the cache (a homework or claim photo may be waiting there).
 */
export const CAMERA_FILES_KEY = 'zocampus.visits.cameraFiles'

let cameraChain: Promise<unknown> = Promise.resolve()
function updateCameraFiles(fn: (list: string[]) => string[]): Promise<void> {
  const run = cameraChain.then(async () => {
    let list: string[] = []
    try {
      const parsed = JSON.parse((await AsyncStorage.getItem(CAMERA_FILES_KEY)) ?? '[]') as unknown
      if (Array.isArray(parsed)) list = parsed.filter((u): u is string => typeof u === 'string')
    } catch {
      list = []
    }
    const next = fn(list)
    if (next.length) await AsyncStorage.setItem(CAMERA_FILES_KEY, JSON.stringify(next))
    else await AsyncStorage.removeItem(CAMERA_FILES_KEY)
  })
  cameraChain = run.catch(() => undefined)
  return run
}
export const rememberCameraFile = (uri: string) => updateCameraFiles((list) => [...list.filter((u) => u !== uri), uri])
export const forgetCameraFile = (uri: string) => updateCameraFiles((list) => list.filter((u) => u !== uri))
async function cameraFiles(): Promise<string[]> {
  let found: string[] = []
  await updateCameraFiles((list) => (found = list))
  return found
}

/** Photos the visit flow is holding right now (taken, not saved yet): never swept. */
const inProgress = new Set<string>()
export const holdPhoto = (uri: string) => inProgress.add(uri)
export const releasePhoto = (uri: string) => inProgress.delete(uri)

/**
 * Deletes visit photos on the phone that no saved visit names (for anyone on this phone): what a visit flow left when
 * the app was killed between the shutter and Save.
 */
export async function sweepVisitPhotos(): Promise<number> {
  const [items, refused] = await Promise.all([asyncStorageOutboxStore.load(), loadRefusedVisits()])
  const named = new Set<string>()
  for (const item of [...items.filter((i) => i.kind === 'visit'), ...refused.map((r) => r.item)]) {
    const uri = visitBodyOf(item).photo?.uri
    if (uri) named.add(uri)
  }
  let removed = 0
  // Kept photos no visit names; the camera files this flow recorded; the picker's pending result (the system killed
  // the app behind the camera).
  const camera = await cameraFiles()
  for (const uri of new Set([...keptPhotos(), ...camera, ...(await cameraLeftovers())])) {
    if (named.has(uri) || inProgress.has(uri)) continue
    deletePhoto(uri)
    removed += 1
  }
  const swept = camera.filter((uri) => !inProgress.has(uri))
  if (swept.length) await updateCameraFiles((list) => list.filter((u) => !swept.includes(u)))
  return removed
}
