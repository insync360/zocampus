// The per-school cache of dashboard figures (Prompt 27): "school stats aggregates from the database, cached per school
// for 60 seconds". One entry per school, in this process's memory (each API server keeps its own; there is no Redis).
//
//   - Short TTL: an entry is used for at most SCHOOL_STATS_TTL_MS by the injected clock, and never across the school's
//     day (IST) changing.
//   - Explicit invalidation: a successful write by someone at the school to a module the figures are made of
//     (attendance, fees, students, sections, guardians, enrolments, staff, syllabus, the calendar, the timetable,
//     imports, setup, HR's holidays and leave; not their exports, estimates, reminders or notes) through this server
//     drops the school's entry at once (invalidateOnWrite, installed on /api/v1), so the person who marked a register
//     or took a payment sees it on the dashboard straight away. A refused or failed write, and a write to anything
//     else (a message, a notification, a homework tick), leaves it alone. A write through the other server, a job or
//     a gateway webhook is seen within the TTL.
//   - A computation that was running when the entry was dropped is not stored (the generation check), so a figure
//     read before a write can never be kept after it.
//   - One computation per school at a time: requests that arrive while it runs wait for it.
//
// Nothing is persisted, so a restart or a deploy starts empty and nothing can drift from the registers or the ledger.
import type { MiddlewareHandler } from 'hono'
import { SCHOOL_STATS_TTL_MS } from '@shared/dashboards'
import type { AppEnv } from '../http/types'
import type { Clock } from '../lib/clock'
import type { SchoolFacts } from './facts'

interface Entry {
  facts: SchoolFacts
  /** The IST date it was worked out on. */
  day: string
  at: number
}

export interface SchoolFactsCache {
  /** The school's facts: the kept ones while they are fresh, else `compute()` (stored unless the school wrote meanwhile). */
  get(schoolId: string, clock: Clock, compute: () => Promise<SchoolFacts>): Promise<SchoolFacts>
  /** Drops the school's entry (a write happened). */
  invalidate(schoolId: string): void
  /**
   * A write is starting: whatever is being worked out now may read from before its commit, so it is not kept. The
   * entry already kept stays (the write may yet fail).
   */
  writeStarted(schoolId: string): void

  /** Schools with an entry (for tests). */
  size(): number
}

/** The most schools kept: far above what one server holds; the oldest entry goes first. */
const MAX_SCHOOLS = 500

export function createSchoolFactsCache(ttlMs: number = SCHOOL_STATS_TTL_MS): SchoolFactsCache {
  const entries = new Map<string, Entry>()
  const generations = new Map<string, number>()
  const running = new Map<string, { generation: number; promise: Promise<SchoolFacts> }>()
  const generationOf = (schoolId: string) => generations.get(schoolId) ?? 0

  return {
    async get(schoolId, clock, compute) {
      const now = clock.now().getTime()
      const day = clock.todayIST()
      const entry = entries.get(schoolId)
      if (entry && entry.day === day && now - entry.at >= 0 && now - entry.at < ttlMs) return entry.facts
      const generation = generationOf(schoolId)
      const inFlight = running.get(schoolId)
      // Share a computation only if no write has happened since it began.
      if (inFlight && inFlight.generation === generation) return inFlight.promise
      const promise = compute()
        .then((facts) => {
          if (generationOf(schoolId) === generation) {
            entries.delete(schoolId)
            entries.set(schoolId, { facts, day, at: now })
            if (entries.size > MAX_SCHOOLS) entries.delete(entries.keys().next().value!)
          }
          return facts
        })
        .finally(() => {
          if (running.get(schoolId)?.promise === promise) running.delete(schoolId)
        })
      running.set(schoolId, { generation, promise })
      return promise
    },
    // A school's generation is never forgotten (one number per school this server has seen): forgetting one could
    // let a computation from before a write be stored after it.
    invalidate(schoolId) {
      entries.delete(schoolId)
      generations.set(schoolId, generationOf(schoolId) + 1)
    },
    writeStarted(schoolId) {
      generations.set(schoolId, generationOf(schoolId) + 1)
    },
    size: () => entries.size,
  }
}

const READS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * The modules the figures are made of. A write anywhere else (messages, notifications, homework ticks, exports,
 * settings) changes no figure and must not cost the school its cached aggregate. A module missing from this list only
 * means its writes show within the TTL instead of at once.
 */
const FEEDS_FIGURES =
  /^\/api\/v1\/(attendance|fees|students|sections|guardians|enrolments|staff|syllabus|calendar|timetable|imports|setup|hr|payroll|rollover)(\/|$)/

/**
 * POSTs under those modules that change no figure: files taken out, estimates, messages sent about a record, a
 * student's notes and health record, a sheet being checked. They must not cost the school its aggregate either.
 */
const CHANGES_NO_FIGURE = /\/(exports|estimate|reminders|nudge|notify|notes|health|import-preview|validate)(\/|$)/

/** Whether a request is a write to a module the dashboards' figures are made of. */
export function writesFigures(method: string, path: string): boolean {
  return !READS.has(method) && FEEDS_FIGURES.test(path) && !CHANGES_NO_FIGURE.test(path)
}

/**
 * Drops the signed-in school's figures after a write that feeds them and didn't fail. It runs around the handler (so
 * the drop comes after the write's commit) and never answers a request itself.
 */
export function invalidateOnWrite(cache: SchoolFactsCache): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const schoolId = c.var.session?.schoolId
    const write = Boolean(schoolId) && writesFigures(c.req.method, c.req.path)
    // A figure being worked out while the write is in flight must not be kept past its commit.
    if (write) cache.writeStarted(schoolId!)
    await next()
    // Refused or failed (4xx, 5xx): nothing was written, and what is kept stays good.
    if (write && c.res.status < 400) cache.invalidate(schoolId!)
  }
}
