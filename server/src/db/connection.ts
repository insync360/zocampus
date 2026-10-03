// How the server reaches Postgres: a connection URL with a password (local development, CI, the integration tests),
// or RDS IAM authentication on AWS, where no database password exists anywhere.
//
// IAM: every new connection presents a short-lived token instead of a password. A token is a SigV4-presigned
// "connect" request (valid 15 minutes) that the instance role's credentials sign locally (@aws-sdk/rds-signer; no API
// call). RDS checks the role's rds-db:connect permission for that database user when the connection is opened, so an
// open connection is unaffected by its token expiring. Each pool gets its own token provider, which reuses a token
// for 2 minutes and then signs a new one, and drops it at once when Postgres rejects it (28P01/28000), so the next
// connect signs afresh instead of retrying a bad token.
//
// TLS: RDS's certificates chain to Amazon's RDS root CAs, which are not in Node's trust store. The release ships AWS's
// global CA bundle (server/certs/rds-global-bundle.pem, see the README there) and connections verify both the chain
// and the host name (rejectUnauthorized: true; node-postgres sets the TLS server name from the host): libpq's
// verify-full. IAM connections send the token as a cleartext password, so TLS is not optional for them.
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import type { ConnectionOptions } from 'node:tls'
import { Signer } from '@aws-sdk/rds-signer'
import pg from 'pg'

/** Where and how to connect, as validated settings (src/config.ts, the migrate CLI). */
export type DbSettings = UrlDbSettings | IamDbSettings | PasswordDbSettings

/** A postgres:// URL; any password and sslmode are in the URL. Local development, CI and tests. */
export interface UrlDbSettings {
  kind: 'url'
  url: string
}

interface HostDbSettings {
  /** The database's own host name (the RDS endpoint): the TLS server name and the host IAM tokens are signed for. */
  host: string
  port: number
  database: string
  user: string
  /** PEM file of the CA certificates the server's certificate must chain to (the RDS global bundle). */
  caPath: string
  /**
   * Optional: open the TCP connection here instead (an SSM port-forwarding tunnel on 127.0.0.1). TLS still verifies
   * the certificate against `host`, and tokens are still signed for `host:port`.
   */
  tunnel?: { host: string; port: number }
}

/** RDS IAM authentication: a fresh token per connection, signed with the process's AWS credentials. */
export interface IamDbSettings extends HostDbSettings {
  kind: 'iam'
  region: string
}

/**
 * A password given at run time, over verified TLS: a string (the RDS master user, for the first migration), or a
 * file read again for every new connection (an IAM token the caller re-mints while the migration runs).
 */
export interface PasswordDbSettings extends HostDbSettings {
  kind: 'password'
  password: string | { file: string }
}

/** What a pg.Pool (and pg-boss, which passes it to its own pg.Pool) needs to connect. */
export type DbConnection =
  | { connectionString: string; options?: string }
  | {
      host: string
      port: number
      database: string
      user: string
      password: string | (() => Promise<string>)
      ssl: ConnectionOptions
      options?: string
      /** IAM: a pg.Client that drops the cached token when sign-in is rejected (pg.Pool's `Client` option). */
      Client?: typeof pg.Client
    }

/** Signs IAM tokens; the real one is @aws-sdk/rds-signer's Signer. Injected in tests. */
export interface TokenSigner {
  getAuthToken(): Promise<string>
}

/**
 * RDS IAM tokens are valid for 15 minutes. Reusing one for only 2 keeps signing cheap (a few a minute at most, per
 * pool) while leaving a wide margin for clock skew, slow connects and credentials rotating underneath.
 */
export const IAM_TOKEN_REUSE_MS = 2 * 60_000

/** A pg `password` function that can be told its token was rejected. */
export interface TokenProvider {
  (): Promise<string>
  /** Forget the cached token: the next connection signs a new one. */
  invalidate(): void
}

export interface TokenProviderOptions {
  signer: TokenSigner
  /** Milliseconds since the epoch; tests inject a fake clock. */
  now?: () => number
  reuseMs?: number
}

/**
 * A pg `password` function: returns a cached token while it is younger than `reuseMs`, otherwise signs a new one.
 * Concurrent connects share one signing; a failed signing is not cached (the next connect tries again).
 */
export function createTokenProvider({
  signer,
  now = Date.now,
  reuseMs = IAM_TOKEN_REUSE_MS,
}: TokenProviderOptions): TokenProvider {
  let cached: { token: string; signedAt: number } | undefined
  let pending: Promise<string> | undefined
  const provider = () => {
    if (cached && now() - cached.signedAt < reuseMs) return Promise.resolve(cached.token)
    if (!pending) {
      const signedAt = now()
      pending = signer
        .getAuthToken()
        .then((token) => {
          if (!token) throw new Error('the RDS signer returned an empty token')
          cached = { token, signedAt }
          return token
        })
        .finally(() => {
          pending = undefined
        })
    }
    return pending
  }
  return Object.assign(provider, {
    invalidate() {
      cached = undefined
    },
  })
}

/** Postgres' "the password (here: the token) was wrong" codes: invalid_password, invalid_authorization (RDS PAM). */
export function isAuthFailure(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return code === '28P01' || code === '28000'
}

/**
 * A pg.Client class that calls `onAuthFailure` when the server rejects the sign-in, so a token RDS refused (revoked
 * role, clock skew, a policy change) isn't reused for the rest of its window. pg.Pool and pg-boss's pool create
 * their clients with it through the `Client` option.
 */
export function clientDroppingRejectedTokens(onAuthFailure: () => void): typeof pg.Client {
  type Callback = (err: Error | null, client?: pg.Client) => void
  class TokenClient extends pg.Client {
    override connect(): Promise<pg.Client>
    override connect(callback: ((err: Error) => void) | ((err: null, c: pg.Client) => void)): void
    override connect(
      callback?: ((err: Error) => void) | ((err: null, c: pg.Client) => void),
    ): Promise<pg.Client> | void {
      if (callback) {
        // pg-pool connects with a callback; both callback shapes take (err, client).
        const done = callback as Callback
        const wrapped: Callback = (err, client) => {
          if (isAuthFailure(err)) onAuthFailure()
          done(err, client)
        }
        super.connect(wrapped as (err: Error) => void)
        return
      }
      return super.connect().catch((err: unknown) => {
        if (isAuthFailure(err)) onAuthFailure()
        throw err
      })
    }
  }
  return TokenClient
}

/** TLS options with libpq verify-full semantics: the chain must lead to one of `ca`, and the name must match. */
export function verifiedTls(ca: string, servername?: string): ConnectionOptions {
  return {
    ca,
    rejectUnauthorized: true,
    // node-postgres sets the server name to the host it connects to unless that is an IP address. Through a tunnel
    // (127.0.0.1) it has to be given, so the certificate is still checked against the database's real name. Node
    // checks the certificate against the server name when there is one.
    ...(servername ? { servername } : {}),
  }
}

export function readCaBundle(caPath: string): string {
  let pem: string
  try {
    pem = readFileSync(caPath, 'utf8')
  } catch (error) {
    throw new Error(`Cannot read the database CA bundle at ${caPath}`, { cause: error })
  }
  if (!pem.includes('-----BEGIN CERTIFICATE-----')) {
    throw new Error(`The database CA bundle at ${caPath} holds no PEM certificate`)
  }
  return pem
}

export interface ConnectionDeps {
  /** Tests inject a signer; normally an @aws-sdk/rds-signer Signer for the settings' host, port, user and region. */
  createSigner?: (settings: IamDbSettings) => TokenSigner
  readCa?: (caPath: string) => string
}

/**
 * Turns settings into what pg.Pool takes. Call it once per pool: an IAM connection gets its own token provider.
 * Reads the CA bundle now, so a missing file stops the process at startup rather than at the first query.
 */
export function dbConnection(settings: DbSettings, deps: ConnectionDeps = {}): DbConnection {
  if (settings.kind === 'url') return { connectionString: settings.url }
  const readCa = deps.readCa ?? readCaBundle
  if (isIP(settings.host) !== 0) {
    throw new Error('DB_HOST must be the database host name (the certificate is checked against it), not an IP')
  }
  // node-postgres overrides ssl.servername with the host whenever the host is a name, so a tunnel must be an IP
  // address for the database's real name to stay the one the certificate is checked against.
  if (settings.tunnel && isIP(settings.tunnel.host) === 0) {
    throw new Error('The tunnel host must be an IP address such as 127.0.0.1')
  }
  const target = settings.tunnel ?? { host: settings.host, port: settings.port }
  const servername = settings.tunnel ? settings.host : undefined
  const common = {
    host: target.host,
    port: target.port,
    database: settings.database,
    user: settings.user,
    ssl: verifiedTls(readCa(settings.caPath), servername),
  }
  if (settings.kind === 'password') {
    const { password } = settings
    return { ...common, password: typeof password === 'string' ? password : passwordFromFile(password.file) }
  }
  const provider = createTokenProvider({ signer: (deps.createSigner ?? defaultSigner)(settings) })
  return { ...common, password: provider, Client: clientDroppingRejectedTokens(provider.invalidate) }
}

/**
 * A pg `password` function that reads the current password from a file for each new connection. The migrate step
 * gets IAM tokens this way: scripts/deploy/migrate-remote.sh re-mints one into the file every few minutes, so a long
 * migration never connects with an expired token, and this process never holds AWS credentials.
 */
export function passwordFromFile(file: string): () => Promise<string> {
  return async () => {
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      throw new Error(`Cannot read the database password file ${file}`, { cause: error })
    }
    const password = text.trim()
    if (!password) throw new Error(`The database password file ${file} is empty`)
    return password
  }
}

/** True when this error, or one in its `cause` chain, is Postgres rejecting the sign-in. */
export function isAuthFailureInChain(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e && depth < 10; e = (e as { cause?: unknown }).cause, depth++) {
    if (isAuthFailure(e)) return true
  }
  return false
}

function defaultSigner(settings: IamDbSettings): TokenSigner {
  return new Signer({ hostname: settings.host, port: settings.port, username: settings.user, region: settings.region })
}

/** A short description for logs: never a password, token or full URL. */
export function describeDb(settings: DbSettings): Record<string, unknown> {
  if (settings.kind === 'url') {
    try {
      const url = new URL(settings.url)
      return {
        auth: 'url',
        host: url.hostname,
        database: url.pathname.slice(1),
        user: decodeURIComponent(url.username),
      }
    } catch {
      return { auth: 'url' }
    }
  }
  return {
    auth: settings.kind,
    host: settings.host,
    database: settings.database,
    user: settings.user,
    ...(settings.tunnel ? { via: `${settings.tunnel.host}:${settings.tunnel.port}` } : {}),
  }
}

/** The same connection with `-c name=value` options added (search_path for tests, role for the migrate step). */
export function withOptions(connection: DbConnection, options: string): DbConnection {
  if ('connectionString' in connection) {
    const url = new URL(connection.connectionString)
    const existing = url.searchParams.get('options')
    url.searchParams.set('options', `${existing ? `${existing} ` : ''}${options}`)
    return { ...connection, connectionString: url.toString() }
  }
  return { ...connection, options: `${connection.options ? `${connection.options} ` : ''}${options}` }
}
