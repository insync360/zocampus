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
import { viewYearLabel } from './view-year'
import { currentSupport } from '../support/context'

declare const schoolTxBrand: unique symbol
declare const platformTxBrand: unique symbol
declare const platformDbBrand: unique symbol

/** A transaction limited to one school by RLS. Only withSchool hands these out. */
export type SchoolTx = Transaction & { readonly [schoolTxBrand]: true }

/** What a school repository receives. */
export interface SchoolScope {
  readonly schoolId: string
  readonly tx: SchoolTx
}

/**
 * Who a transaction acts for: a person in their session's active role. Postgres reads it (app_actor_id(),
 * app_actor_role()) where a write needs more than the school: changing the school's permissions (migration 0005).
 * There is no system actor: work without a person (a school's default permissions) runs as platform_app.
 */
export interface SchoolActor {
  userId: string
  role: SchoolRole
}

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
  if (actor && !isUuid(actor.userId)) {
    return Promise.reject(new SchoolScopeError('withSchool needs the actor as a user id (a UUID)'))
  }
  // A support view (Prompt 33) reads one school, the grant's: any other school is refused here, whoever asked. And
  // nobody acts for a person of the school from inside one.
  const support = currentSupport()
  if (support && support.schoolId !== schoolId) {
    return Promise.reject(new SchoolScopeError('a support view is limited to the school of its grant'))
  }
  if (support && actor) {
    return Promise.reject(new SchoolScopeError('a support view never acts as a person of the school'))
  }
  return db.transaction(async (tx) => {
    // Always all five, transaction-locally: an actor, a support view or another year than the current one never
    // carries over from an earlier transaction. app.support_grant marks a support view: the database then refuses
    // every write to a school table and shows no row of the secret tables (migration 0031). app.view_year is the
    // request's X-Academic-Year (src/db/view-year.ts): every "this year" query resolves through app_year_id().
    await tx.execute(
      sql`SELECT set_config('app.school_id', ${schoolId}, true), set_config('app.actor_id', ${actor?.userId ?? ''}, true),
                 set_config('app.actor_role', ${actor?.role ?? ''}, true),
                 set_config('app.support_grant', ${support?.grantId ?? ''}, true),
                 set_config('app.view_year', ${viewYearLabel()}, true)`,
    )
    return fn({ schoolId, tx: tx as SchoolTx })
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
