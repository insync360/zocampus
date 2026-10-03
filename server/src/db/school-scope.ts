// The only ways to touch school data: withSchool (one school, as app_user) and withPlatform (across schools, as
// platform_app, for /api/platform/* only).
//
// withSchool opens a transaction on the app_user pool and makes its first statement
// `SELECT set_config('app.school_id', $1, true)` (true = SET LOCAL: it ends with the transaction, so a pooled
// connection never carries a school into the next request). Row-level security then limits every statement in the
// transaction to that school. Repositories take a SchoolScope, which only withSchool can create, so there is no way
// to call one outside it. The school id comes from the session, never from the request (CLAUDE.md).
import { sql } from 'drizzle-orm'
import { PgTransaction } from 'drizzle-orm/pg-core'
import type { Pool } from 'pg'
import { createDatabase, type Database, type Transaction } from './pool'
import type { SchoolRole } from '@shared/auth'
import { isUuid } from '../lib/uuid'

declare const schoolTxBrand: unique symbol
declare const platformTxBrand: unique symbol
declare const platformDbBrand: unique symbol

/** A transaction limited to one school by RLS. Only withSchool hands these out. */
export type SchoolTx = Transaction & { readonly [schoolTxBrand]: true }

/** What a school repository receives. */
export interface SchoolScope {
  readonly schoolId: string
  readonly tx: SchoolTx
  /** Who the transaction acts for (app.actor_id / app.actor_role), when withSchool was given one. */
  readonly actor?: SchoolActor
}

/**
 * Who a transaction acts for. Postgres reads it (app_actor_id(), app_actor_role()) where a write needs more than the
 * school: changing the school's permissions (migration 0005). A person acts in their session's active role; the
 * system (seed, onboarding) acts with no person. SYSTEM_ACTOR is for writing a school's defaults only (a source scan
 * keeps it to src/db/seed/** and src/permissions/defaults.ts).
 */
export type SchoolActor = { userId: string; role: SchoolRole } | { userId: null; role: 'system' }

export const SYSTEM_ACTOR: SchoolActor = Object.freeze({ userId: null, role: 'system' })

/** The platform_app database. A separate type so the app_user database can't be passed by mistake. */
export type PlatformDatabase = Database & { readonly [platformDbBrand]: true }

/** A transaction as platform_app: reads every school (and creates and updates schools). */
export type PlatformTx = Transaction & { readonly [platformTxBrand]: true }

export class SchoolScopeError extends Error {
  override name = 'SchoolScopeError'
}

/**
 * Runs `fn` in one transaction limited to `schoolId`: committed if it resolves, rolled back if it throws.
 * `db` is the app_user database (deps.db).
 */
export function withSchool<T>(
  db: Database,
  schoolId: string,
  fn: (scope: SchoolScope) => Promise<T>,
  actor?: SchoolActor,
): Promise<T> {
  // RLS would return nothing for a malformed id anyway; failing loudly here finds the bug sooner.
  if (!isUuid(schoolId)) return Promise.reject(new SchoolScopeError('withSchool needs a school id (a UUID)'))
  // Inside another transaction this would become a savepoint: the setting would leak into the outer transaction
  // and the two schools' work would commit together. Each school's work is its own transaction.
  if (db instanceof PgTransaction) {
    return Promise.reject(new SchoolScopeError('withSchool must not run inside another transaction'))
  }
  if (actor && actor.userId !== null && !isUuid(actor.userId)) {
    return Promise.reject(new SchoolScopeError('withSchool needs the actor as a user id (a UUID)'))
  }
  return db.transaction(async (tx) => {
    // Always all three, transaction-locally: an actor never carries over from an earlier transaction.
    await tx.execute(
      sql`SELECT set_config('app.school_id', ${schoolId}, true), set_config('app.actor_id', ${actor?.userId ?? ''}, true),
                 set_config('app.actor_role', ${actor?.role ?? ''}, true)`,
    )
    return fn(actor ? { schoolId, tx: tx as SchoolTx, actor } : { schoolId, tx: tx as SchoolTx })
  })
}

export function createPlatformDatabase(pool: Pool): PlatformDatabase {
  return createDatabase(pool) as PlatformDatabase
}

/** Runs `fn` in one transaction as platform_app. Only /api/platform/* routes and platform tooling use this. */
export function withPlatform<T>(db: PlatformDatabase, fn: (tx: PlatformTx) => Promise<T>): Promise<T> {
  if (db instanceof PgTransaction) {
    return Promise.reject(new SchoolScopeError('withPlatform must not run inside another transaction'))
  }
  return db.transaction((tx) => fn(tx as PlatformTx))
}
