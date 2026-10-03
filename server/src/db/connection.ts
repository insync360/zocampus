// How the server reaches Postgres: a connection URL with a password (local development, CI, the integration tests),
// or RDS IAM authentication on AWS, where no database password exists anywhere.
//
// IAM: every new connection presents a short-lived token instead of a password. A token is a SigV4-presigned
// "connect" request (valid 15 minutes) that the instance role's credentials sign locally (@aws-sdk/rds-signer; no API
// call). RDS checks the role's rds-db:connect permission for that database user when the connection is opened, so an
// open connection is unaffected by its token expiring. Each pool gets its own token provider, which reuses a token
// for 10 minutes and then signs a new one.
//
// TLS: RDS's certificates chain to Amazon's RDS root CAs, which are not in Node's trust store. The release ships AWS's
// global CA bundle (server/certs/rds-global-bundle.pem, see the README there) and connections verify both the chain
// and the host name (rejectUnauthorized: true; node-postgres sets the TLS server name from the host): libpq's
// verify-full. IAM connections send the token as a cleartext password, so TLS is not optional for them.
import { readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import type { ConnectionOptions } from 'node:tls'
import { Signer } from '@aws-sdk/rds-signer'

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

/** A password given at run time (the RDS master user, for the first migration only), over verified TLS. */
export interface PasswordDbSettings extends HostDbSettings {
  kind: 'password'
  password: string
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
    }

/** Signs IAM tokens; the real one is @aws-sdk/rds-signer's Signer. Injected in tests. */
export interface TokenSigner {
  getAuthToken(): Promise<string>
}

/** RDS IAM tokens are valid for 15 minutes; reusing one for 10 leaves a margin for clock skew and slow connects. */
export const IAM_TOKEN_REUSE_MS = 10 * 60_000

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
}: TokenProviderOptions): () => Promise<string> {
  let cached: { token: string; signedAt: number } | undefined
  let pending: Promise<string> | undefined
  return () => {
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
  const password =
    settings.kind === 'password'
      ? settings.password
      : createTokenProvider({
          signer: (deps.createSigner ?? defaultSigner)(settings),
        })
  return {
    host: target.host,
    port: target.port,
    database: settings.database,
    user: settings.user,
    password,
    ssl: verifiedTls(readCa(settings.caPath), servername),
  }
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
