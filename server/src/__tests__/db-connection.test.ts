// How the server connects on AWS: RDS IAM tokens (signed locally, reused for 10 minutes per pool) and TLS verified
// against the shipped RDS CA bundle with host-name checking (libpq's verify-full). The TLS cases run node-postgres
// against a fake server that answers the SSLRequest and completes (or fails) a real handshake with test-only
// certificates in fixtures/tls (a throwaway CA; the server certificate names db.school-os.test and localhost).
import { X509Certificate } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import net from 'node:net'
import tls from 'node:tls'
import { fileURLToPath } from 'node:url'
import { Signer } from '@aws-sdk/rds-signer'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrateJobs } from '../jobs'
import {
  createTokenProvider,
  dbConnection,
  describeDb,
  IAM_TOKEN_REUSE_MS,
  isAuthFailure,
  isAuthFailureInChain,
  passwordFromFile,
  readCaBundle,
  verifiedTls,
  withOptions,
  type DbSettings,
  type IamDbSettings,
  type PasswordDbSettings,
  type TokenSigner,
} from '../db/connection'

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/tls/${name}`, import.meta.url))
const RDS_BUNDLE = fileURLToPath(new URL('../../certs/rds-global-bundle.pem', import.meta.url))

function countingSigner(tokens: string[] = []) {
  let calls = 0
  const signer: TokenSigner & { calls(): number } = {
    calls: () => calls,
    getAuthToken: async () => tokens[calls++] ?? `token-${calls}`,
  }
  return signer
}

describe('createTokenProvider', () => {
  it('reuses a token for 2 minutes, then signs a new one', async () => {
    let now = 1_000_000
    const signer = countingSigner(['first', 'second'])
    const token = createTokenProvider({ signer, now: () => now })
    expect(await token()).toBe('first')
    now += IAM_TOKEN_REUSE_MS - 1
    expect(await token()).toBe('first')
    expect(signer.calls()).toBe(1)
    now += 1
    expect(await token()).toBe('second')
    expect(signer.calls()).toBe(2)
    expect(IAM_TOKEN_REUSE_MS).toBe(120_000) // tokens are valid for 15 minutes; re-sign well before
  })

  it('signs again after invalidate() (a token Postgres rejected)', async () => {
    const signer = countingSigner(['rejected', 'fresh'])
    const token = createTokenProvider({ signer, now: () => 0 })
    expect(await token()).toBe('rejected')
    token.invalidate()
    expect(await token()).toBe('fresh')
    expect(signer.calls()).toBe(2)
  })

  it('recognises the sign-in rejections that should drop the token', () => {
    expect(isAuthFailure({ code: '28P01' })).toBe(true) // invalid_password
    expect(isAuthFailure({ code: '28000' })).toBe(true) // invalid_authorization (RDS: PAM authentication failed)
    expect(isAuthFailure({ code: '57P03' })).toBe(false)
    expect(isAuthFailure(new Error('ECONNREFUSED'))).toBe(false)
    expect(isAuthFailure(null)).toBe(false)
  })

  it('signs once for concurrent connects', async () => {
    let release!: (token: string) => void
    let calls = 0
    const signer: TokenSigner = {
      getAuthToken: () => {
        calls++
        return new Promise((resolve) => (release = resolve))
      },
    }
    const token = createTokenProvider({ signer })
    const all = Promise.all([token(), token(), token()])
    release('shared')
    expect(await all).toEqual(['shared', 'shared', 'shared'])
    expect(calls).toBe(1)
  })

  it('does not cache a failed or empty signing', async () => {
    const results: (string | Error)[] = [new Error('no credentials'), '', 'good']
    const signer: TokenSigner = {
      getAuthToken: async () => {
        const next = results.shift()!
        if (next instanceof Error) throw next
        return next
      },
    }
    const token = createTokenProvider({ signer })
    await expect(token()).rejects.toThrow('no credentials')
    await expect(token()).rejects.toThrow(/empty token/)
    expect(await token()).toBe('good')
  })
})

describe('the real RDS signer', () => {
  it('produces a 15-minute presigned connect token for the host, port and user', async () => {
    const signer = new Signer({
      hostname: 'school-os-staging.abc.ap-south-1.rds.amazonaws.com',
      port: 5432,
      username: 'app_user',
      region: 'ap-south-1',
      credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'not-a-real-secret' },
    })
    const token = await signer.getAuthToken()
    expect(token.startsWith('school-os-staging.abc.ap-south-1.rds.amazonaws.com:5432/?')).toBe(true)
    const query = new URLSearchParams(token.split('?')[1])
    expect(query.get('Action')).toBe('connect')
    expect(query.get('DBUser')).toBe('app_user')
    expect(query.get('X-Amz-Expires')).toBe('900')
    expect(query.get('X-Amz-Credential')).toMatch(/^AKIDEXAMPLE\/\d{8}\/ap-south-1\/rds-db\/aws4_request$/)
  })
})

const iamSettings: IamDbSettings = {
  kind: 'iam',
  host: 'school-os-staging.abc.ap-south-1.rds.amazonaws.com',
  port: 5432,
  database: 'school_os',
  user: 'app_user',
  caPath: RDS_BUNDLE,
  region: 'ap-south-1',
}

describe("passwordFromFile (the migrate step's re-minted IAM tokens)", () => {
  it('reads the current password for every new connection, so a rotated token is picked up', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pwfile-'))
    try {
      const file = join(dir, 'token')
      writeFileSync(file, 'token-1\n')
      const password = passwordFromFile(file)
      expect(await password()).toBe('token-1')
      writeFileSync(file, 'token-2') // the script's refresher rotates it
      expect(await password()).toBe('token-2')
      writeFileSync(file, '  \n')
      await expect(password()).rejects.toThrow(/is empty/)
      rmSync(file)
      await expect(password()).rejects.toThrow(/Cannot read the database password file/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('is what dbConnection uses for { file } passwords', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pwfile-'))
    try {
      writeFileSync(join(dir, 't'), 'from-file')
      const connection = dbConnection({ ...iamSettings, kind: 'password', password: { file: join(dir, 't') } })
      if (!('password' in connection) || typeof connection.password !== 'function') throw new Error('expected a fn')
      expect(await connection.password()).toBe('from-file')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("finds a sign-in rejection anywhere in the cause chain (for the migrate step's hint)", () => {
    const wrapped = new Error('Migration 0001 failed', { cause: new Error('x', { cause: { code: '28P01' } }) })
    expect(isAuthFailureInChain(wrapped)).toBe(true)
    expect(isAuthFailureInChain(new Error('boom'))).toBe(false)
  })
})

describe('dbConnection', () => {
  it('passes a URL through unchanged (local development, CI, tests)', () => {
    expect(dbConnection({ kind: 'url', url: 'postgres://u:p@localhost:5432/db' })).toEqual({
      connectionString: 'postgres://u:p@localhost:5432/db',
    })
  })

  it('connects with IAM tokens and verify-full TLS against the RDS CA bundle', async () => {
    const signers: IamDbSettings[] = []
    const connection = dbConnection(iamSettings, {
      createSigner: (settings) => {
        signers.push(settings)
        return countingSigner(['iam-token'])
      },
    })
    if ('connectionString' in connection) throw new Error('expected host settings')
    expect(connection).toMatchObject({
      host: iamSettings.host,
      port: 5432,
      database: 'school_os',
      user: 'app_user',
    })
    expect(connection.ssl.rejectUnauthorized).toBe(true)
    expect(connection.ssl.ca).toBe(readFileSync(RDS_BUNDLE, 'utf8'))
    // node-postgres sets the server name (and so the certificate name check) from the host.
    expect(connection.ssl.servername).toBeUndefined()
    expect(typeof connection.password).toBe('function')
    expect(await (connection.password as () => Promise<string>)()).toBe('iam-token')
    expect(signers).toEqual([iamSettings])
    // pg.Pool (and pg-boss's pool) build clients with this class, which drops a rejected token.
    expect(connection.Client && new connection.Client()).toBeInstanceOf(pg.Client)
  })

  it('gives each pool its own token provider', () => {
    let made = 0
    const deps = { createSigner: () => (made++, countingSigner()) }
    const a = dbConnection(iamSettings, deps)
    const b = dbConnection(iamSettings, deps)
    expect(made).toBe(2)
    expect('password' in a && 'password' in b && a.password !== b.password).toBe(true)
  })

  it('through a tunnel, connects to 127.0.0.1 but checks the certificate against the database host', () => {
    const connection = dbConnection(
      { ...iamSettings, tunnel: { host: '127.0.0.1', port: 15432 } },
      {
        createSigner: () => countingSigner(),
      },
    )
    if ('connectionString' in connection) throw new Error('expected host settings')
    expect(connection.host).toBe('127.0.0.1')
    expect(connection.port).toBe(15432)
    expect(connection.ssl.servername).toBe(iamSettings.host)
  })

  it('refuses an IP address as the database host, or a host name as the tunnel', () => {
    expect(() => dbConnection({ ...iamSettings, host: '10.20.1.5' })).toThrow(/not an IP/)
    expect(() => dbConnection({ ...iamSettings, tunnel: { host: 'localhost', port: 15432 } })).toThrow(/IP address/)
  })

  it('stops at startup when the CA bundle is missing or not PEM', () => {
    expect(() => dbConnection({ ...iamSettings, caPath: fixture('missing.pem') })).toThrow(
      /Cannot read the database CA bundle/,
    )
    expect(() => readCaBundle(fixture('server.key'))).toThrow(/holds no PEM certificate/)
  })

  it('uses a run-time password as given (the master user, first migration only)', () => {
    const connection = dbConnection({ ...iamSettings, kind: 'password', password: 'from-secrets-manager' })
    expect('password' in connection && connection.password).toBe('from-secrets-manager')
  })

  it('describes the target for logs without the password', () => {
    expect(describeDb({ kind: 'url', url: 'postgres://app_user:secret@db:5432/school_os' })).toEqual({
      auth: 'url',
      host: 'db',
      database: 'school_os',
      user: 'app_user',
    })
    const described = JSON.stringify(
      describeDb({ ...iamSettings, kind: 'password', password: 'p4ss', tunnel: { host: '127.0.0.1', port: 1 } }),
    )
    expect(described).not.toContain('p4ss')
    expect(described).toContain('127.0.0.1:1')
  })

  it('adds -c options to either kind of connection', () => {
    expect(withOptions({ connectionString: 'postgres://u@h/db?options=-c%20a%3D1' }, '-c role=migrator')).toEqual({
      connectionString: 'postgres://u@h/db?options=-c+a%3D1+-c+role%3Dmigrator',
    })
    const host = dbConnection({ ...iamSettings, kind: 'password', password: 'x' })
    expect(withOptions(withOptions(host, '-c a=1'), '-c role=migrator')).toMatchObject({
      options: '-c a=1 -c role=migrator',
    })
  })
})

describe('the shipped RDS CA bundle', () => {
  it('is in the repository and holds the ap-south-1 roots', () => {
    expect(existsSync(RDS_BUNDLE)).toBe(true)
    const pem = readCaBundle(RDS_BUNDLE)
    const certs = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? []
    expect(certs.length).toBeGreaterThan(50)
    const subjects = certs.map((pemCert) => new X509Certificate(pemCert).subject)
    expect(subjects.filter((s) => s.includes('Amazon RDS ap-south-1 Root CA')).length).toBeGreaterThanOrEqual(3)
    expect(verifiedTls(pem)).toEqual({ ca: pem, rejectUnauthorized: true })
  })
})

// A fake Postgres server: answers the SSLRequest with 'S' and runs the server side of the TLS handshake, then hangs
// up (the client never gets as far as signing in). `handshakes` counts handshakes the client accepted.
describe('node-postgres with these TLS options', () => {
  let server: net.Server
  let port = 0
  let handshakes = 0
  beforeAll(async () => {
    const key = readFileSync(fixture('server.key'))
    const cert = readFileSync(fixture('server.pem'))
    server = net.createServer((socket) => {
      socket.on('error', () => {})
      socket.once('data', () => {
        socket.write('S')
        const secure = new tls.TLSSocket(socket, { isServer: true, key, cert })
        secure.on('error', () => {})
        secure.on('secure', () => {
          handshakes++
          secure.destroy()
        })
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = (server.address() as net.AddressInfo).port
  })
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

  async function tryConnect(settings: DbSettings) {
    const client = new pg.Client({ ...dbConnection(settings), connectionTimeoutMillis: 5_000 })
    client.on('error', () => {})
    const before = handshakes
    const error = await client.connect().then(
      () => undefined,
      (e: NodeJS.ErrnoException) => e,
    )
    await client.end().catch(() => {})
    return { accepted: handshakes > before, code: error?.code }
  }

  const base: PasswordDbSettings = {
    kind: 'password',
    host: 'localhost',
    port: 0,
    database: 'school_os',
    user: 'app_user',
    password: 'unused',
    caPath: fixture('ca.pem'),
  }

  it('completes the handshake when the chain and the host name check out', async () => {
    const result = await tryConnect({ ...base, port })
    expect(String(result.code ?? '')).not.toMatch(/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/)
    expect(result.accepted).toBe(true)
  })

  it('refuses a certificate that does not chain to the CA bundle (the RDS bundle here)', async () => {
    const result = await tryConnect({ ...base, port, caPath: RDS_BUNDLE })
    expect(result.accepted).toBe(false)
    expect(result.code).toMatch(/UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_GET_ISSUER_CERT/)
  })

  it('refuses a valid certificate for another host name (verify-full, not just verify-ca)', async () => {
    const result = await tryConnect({
      ...base,
      host: 'other.school-os.test',
      tunnel: { host: '127.0.0.1', port },
    })
    expect(result.accepted).toBe(false)
    expect(result.code).toBe('ERR_TLS_CERT_ALTNAME_INVALID')
  })

  it('through a tunnel, accepts the certificate of the database host it was given', async () => {
    const result = await tryConnect({ ...base, host: 'db.school-os.test', tunnel: { host: '127.0.0.1', port } })
    expect(result.accepted).toBe(true)
  })

  // pg-boss builds its own pg.Pool from the connection: the TLS options (CA, server name) must reach it too.
  it('reaches pg-boss: its pool verifies TLS the same way', async () => {
    const attempt = async (host: string) => {
      const before = handshakes
      const error = await migrateJobs({
        connection: dbConnection({ ...base, host, tunnel: { host: '127.0.0.1', port } }),
        jobs: [],
        schema: 'pgboss_tls_probe',
        connectionTimeoutMs: 5_000,
      }).then(
        () => undefined,
        (e: NodeJS.ErrnoException) => e,
      )
      return { accepted: handshakes > before, error }
    }
    const good = await attempt('db.school-os.test')
    expect(good.accepted).toBe(true)
    expect(good.error).toBeDefined() // the fake server hangs up after the handshake
    const wrongName = await attempt('other.school-os.test')
    expect(wrongName.accepted).toBe(false)
    expect(String(wrongName.error?.code ?? wrongName.error?.message)).toMatch(/ERR_TLS_CERT_ALTNAME_INVALID|altnames/)
  }, 30_000)
})
