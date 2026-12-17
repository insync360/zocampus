// The warden's night roll call on the phone, as pure rules (no React, no storage): what a tap does, which mark a
// boarder shows (an edit on screen, else one still waiting in the outbox, else the server's), what a Submit sends, and
// what the server did with each boarder's mark once the outbox sent it. The time rules (nightOf, wardenCanEdit) are
// shared/hostel-rollcall.ts's, never re-implemented here.
import { ApiError } from '@shared/api/client'
import type {
  ApiRollcallBoarder,
  ApiRollcallWrite,
  RollcallMark,
  RollcallMarksInput,
  SentMark,
} from '@shared/hostel-rollcall'
import type { OutboxItem } from '@shared/outbox'

/** One boarder's mark as the warden set it on this phone. */
export interface LocalMark {
  mark: SentMark
  /** Only with away_permitted. */
  note?: string
}
export type LocalMarks = Record<string, LocalMark>

/** The outbox's `target` for a roll call: "buildingId:night". */
export const rollcallTarget = (buildingId: string, night: string) => `${buildingId}:${night}`

export function parseRollcallTarget(target: string): { buildingId: string; night: string } | null {
  const at = target.lastIndexOf(':')
  if (at <= 0) return null
  const buildingId = target.slice(0, at)
  const night = target.slice(at + 1)
  return /^\d{4}-\d{2}-\d{2}$/.test(night) ? { buildingId, night } : null
}

/** A tap: not marked → present → absent → present. Away with permission goes back to present. */
export function nextOnTap(mark: RollcallMark | null): SentMark {
  return mark === 'present' ? 'absent' : 'present'
}

/** The marks the outbox still holds for this roll call, oldest item first, so a later Submit wins. */
export function pendingMarks(items: readonly OutboxItem[], target: string): LocalMarks {
  const out: LocalMarks = {}
  for (const item of items) {
    if (item.kind !== 'rollcall' || item.target !== target) continue
    for (const m of (item.body as RollcallMarksInput).marks) {
      out[m.studentId] = m.note === undefined ? { mark: m.mark } : { mark: m.mark, note: m.note }
    }
  }
  return out
}

export interface ShownMark {
  mark: RollcallMark | null
  note: string | null
  /** local: changed on screen, not submitted. pending: submitted, still on this phone. server: what the server has. */
  source: 'local' | 'pending' | 'server'
}

/** What one boarder's row shows. A boarder on leave shows the server's mark (on leave) whatever was tapped. */
export function shownMark(boarder: ApiRollcallBoarder, pending: LocalMarks, local: LocalMarks): ShownMark {
  const server: ShownMark = {
    mark: boarder.mark ?? (boarder.onLeave ? 'on_leave' : null),
    note: boarder.note,
    source: 'server',
  }
  if (boarder.onLeave) return server
  const own = local[boarder.studentId]
  if (own) return { mark: own.mark, note: own.note ?? null, source: 'local' }
  const waiting = pending[boarder.studentId]
  if (waiting) return { mark: waiting.mark, note: waiting.note ?? null, source: 'pending' }
  return server
}

/** "Mark the rest present" for one floor: every boarder showing no mark (and not on leave) becomes present. */
export function markRestPresent(
  boarders: readonly ApiRollcallBoarder[],
  pending: LocalMarks,
  local: LocalMarks,
): LocalMarks {
  const next = { ...local }
  for (const b of boarders) {
    if (!b.onLeave && shownMark(b, pending, local).mark === null) next[b.studentId] = { mark: 'present' }
  }
  return next
}

/**
 * The marks a Submit sends: each edit on screen that differs from what the boarder already shows without it (a waiting
 * mark, else the server's). Never on_leave, and never a boarder on leave (the server keeps them on leave).
 */
export function marksToSend(
  boarders: readonly ApiRollcallBoarder[],
  pending: LocalMarks,
  local: LocalMarks,
): RollcallMarksInput['marks'] {
  const out: RollcallMarksInput['marks'] = []
  for (const b of boarders) {
    const own = local[b.studentId]
    if (!own || b.onLeave) continue
    const before = shownMark(b, pending, {})
    const note = own.mark === 'away_permitted' ? (own.note ?? '').trim() : undefined
    if (before.mark === own.mark && (note ?? null) === (own.mark === 'away_permitted' ? before.note : null)) continue
    out.push(
      note === undefined
        ? { studentId: b.studentId, mark: own.mark }
        : { studentId: b.studentId, mark: own.mark, note },
    )
  }
  return out
}

/** The outbox item for one Submit: its own key and clientId (both kept for every resend), and when it was recorded. */
export function rollcallDraft(args: {
  buildingId: string
  night: string
  marks: RollcallMarksInput['marks']
  /** The time the warden submitted, by the server's clock as the phone knows it (ms). */
  recordedAt: number
  idempotencyKey: string
  clientId: string
  /** How a later refusal names it ("Boys' Block · 7 Dec"). */
  label: string
}) {
  const body: RollcallMarksInput = {
    marks: args.marks,
    submit: true,
    clientId: args.clientId,
    recordedAt: new Date(args.recordedAt).toISOString(),
  }
  return {
    kind: 'rollcall' as const,
    id: args.idempotencyKey,
    idempotencyKey: args.idempotencyKey,
    body,
    target: rollcallTarget(args.buildingId, args.night),
    label: args.label,
    // A night's marks are the record of who slept where: they wait until sent or refused, never dropped unsent.
    ttlMs: null,
  }
}

// ── What the server did ──────────────────────────────────────────────────────────────────────────────────────────────

/** Why the server refused a whole write. */
export type RefusalCode = 'rollcall_closed' | 'rollcall_corrected' | 'forbidden' | 'note_required' | 'refused'

export type BoarderOutcome =
  /** The server took the mark. */
  | { kind: 'applied' }
  /** The office corrected this boarder at or after the time it was recorded: the server's (corrected) mark stands. */
  | { kind: 'stale' }
  /** The whole write was refused: nothing of it was saved. */
  | { kind: 'refused'; code: RefusalCode }

export function refusalCode(error: unknown): RefusalCode {
  if (!(error instanceof ApiError)) return 'refused'
  if (error.code === 'rollcall_closed' || error.code === 'rollcall_corrected' || error.code === 'note_required') {
    return error.code
  }
  return error.status === 403 ? 'forbidden' : 'refused'
}

const studentIdsOf = (body: unknown) => ((body as RollcallMarksInput | undefined)?.marks ?? []).map((m) => m.studentId)

/** Each sent boarder's outcome from the server's answer: applied, or stale when listed in `stale`. */
export function outcomesOfWrite(body: unknown, result: Partial<Pick<ApiRollcallWrite, 'stale'>> | null | undefined) {
  const stale = new Set(result?.stale ?? [])
  const out: Record<string, BoarderOutcome> = {}
  for (const id of studentIdsOf(body)) out[id] = stale.has(id) ? { kind: 'stale' } : { kind: 'applied' }
  return out
}

/** Each sent boarder's outcome when the whole write was refused. */
export function outcomesOfRefusal(body: unknown, error: unknown) {
  const code = refusalCode(error)
  const out: Record<string, BoarderOutcome> = {}
  for (const id of studentIdsOf(body)) out[id] = { kind: 'refused', code }
  return out
}
