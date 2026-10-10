// The per-school cache of dashboard figures (Prompt 27): "school stats aggregates from the database, cached per school
// for 60 seconds". One entry per school, in this process's memory (each API server keeps its own; there is no Redis).
//
//   - Short TTL: an entry is used for at most SCHOOL_STATS_TTL_MS by the injected clock, and never across the school's
//     day (IST) changing.
//   - Explicit invalidation: any successful write by someone at the school through this server drops the school's
//     entry at once (invalidateOnWrite, installed on /api/v1), so the person who marked a register or took a payment
//     sees it on the dashboard straight away. A write through the other server, a job or a gateway webhook is seen
//     within the TTL.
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
    invalidate(schoolId) {
      entries.delete(schoolId)
      generations.set(schoolId, generationOf(schoolId) + 1)
      if (generations.size > MAX_SCHOOLS * 4) {
        // Only schools with nothing kept or running: their next computation starts a new count.
        for (const id of generations.keys()) if (!entries.has(id) && !running.has(id)) generations.delete(id)
      }
    },
    size: () => entries.size,
  }
}

const READS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * Drops the signed-in school's figures after any write that didn't fail. It runs after the handler (so after the
 * write's commit) and never answers a request itself.
 */
export function invalidateOnWrite(cache: SchoolFactsCache): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    // Before as well: a figure computed while the write is in flight must not be kept past its commit.
    const write = !READS.has(c.req.method)
    const schoolId = c.var.session?.schoolId
    if (write && schoolId) cache.invalidate(schoolId)
    try {
      await next()
    } finally {
      const after = c.var.session?.schoolId ?? schoolId
      if (write && after) cache.invalidate(after)
    }
  }
}
