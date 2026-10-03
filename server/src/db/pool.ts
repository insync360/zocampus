// The Postgres connection pool (node-postgres, pure JavaScript: no native build on arm64) and the Drizzle database on
// top of it, plus the transaction helper every write uses.
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import pg from 'pg'
import type { Logger } from '../lib/logger'
import { withOptions, type DbConnection } from './connection'
import { schema } from './schema'

export type Database = NodePgDatabase<typeof schema>
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

/** New-connection limits: the API fails fast when the database is down; the migrate step goes through an SSM tunnel. */
export const APP_CONNECT_TIMEOUT_MS = 2_000
export const MIGRATE_CONNECT_TIMEOUT_MS = 15_000

/** Where to connect: a URL, or a connection from dbConnection() (RDS IAM tokens and verified TLS). */
export type PoolTarget =
  { connectionString: string; connection?: never } | { connection: DbConnection; connectionString?: never }

export function resolveTarget(target: { connectionString?: string; connection?: DbConnection }): DbConnection {
  if (target.connection) return target.connection
  if (target.connectionString) return { connectionString: target.connectionString }
  throw new Error('No database connection given')
}

export type PoolOptions = PoolTarget & {
  log: Logger
  max?: number
  /** Schema to put first on the search_path (integration tests use a throwaway schema per run). */
  searchPath?: string
  applicationName?: string
  /** Per-statement limit; 0 for none (the migration runner). Keeps a stuck query from holding a request forever. */
  statementTimeoutMs?: number
  /**
   * How long a new connection may take. 2 s for the API (fail fast when the database is down); the migrate step
   * uses 15 s, since it connects through an SSM tunnel and signs in with TLS from outside AWS.
   */
  connectionTimeoutMs?: number
}

export function createPool({
  log,
  max = 10,
  searchPath,
  applicationName = 'school-os-api',
  statementTimeoutMs = 30_000,
  connectionTimeoutMs = APP_CONNECT_TIMEOUT_MS,
  ...target
}: PoolOptions) {
  const connection = resolveTarget(target)
  const pool = new pg.Pool({
    ...(searchPath ? withOptions(connection, `-c search_path=${quoteIdent(searchPath)}`) : connection),
    max,
    application_name: applicationName,
    // Fail fast when the database is unreachable instead of hanging requests (and /api/health/ready).
    connectionTimeoutMillis: connectionTimeoutMs,
    idleTimeoutMillis: 30_000,
    statement_timeout: statementTimeoutMs,
  })
  // An idle client losing its connection (database restart, staging's nightly stop) emits 'error' on the pool; left
  // unhandled it would crash the process. The pool replaces the client on the next checkout.
  pool.on('error', (error) => log.warn({ err: error }, 'idle database connection lost'))
  return pool
}

export function createDatabase(pool: pg.Pool): Database {
  return drizzle({ client: pool, schema })
}

/** Runs `fn` in one transaction: committed if it resolves, rolled back if it throws. */
export function withTransaction<T>(db: Database, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  return db.transaction(fn)
}

function quoteIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error(`Unsafe schema name: ${name}`)
  return name
}
