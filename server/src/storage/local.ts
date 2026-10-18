// LocalFileStore: development and tests (never production; config.ts refuses it there). Files live on disk under a
// directory, with a small JSON file beside each holding its type. Signed links point at /api/dev/files/<token>
// (routes/dev.ts), which only exists outside production; the token is an HMAC-signed, expiring description of one
// operation on one key, so it behaves like an S3 presigned URL: a tampered, expired or reused-for-another-method token
// is refused. The signing key is random per process (a restart invalidates outstanding links, as expiry would).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Clock } from '../lib/clock'
import {
  FileTooLargeError,
  isSafeKey,
  isSafePrefix,
  safeFileName,
  type FileStore,
  type PresignedDownload,
  type PresignedUpload,
  type StoredFile,
  type StoredObject,
} from './files'

const META = '.meta.json'

/** What a signed token allows. */
export interface LocalGrant {
  method: 'PUT' | 'GET'
  key: string
  /** Expiry, epoch milliseconds. */
  expires: number
  contentType?: string
  sizeBytes?: number
  fileName?: string
}

export const LOCAL_FILES_PATH = '/api/dev/files'

const b64 = (data: Buffer | string) => Buffer.from(data).toString('base64url')

export class LocalFileStore implements FileStore {
  readonly kind = 'local' as const
  private readonly secret = randomBytes(32)

  constructor(
    private readonly dir: string,
    private readonly clock: Clock,
    private readonly options: { removeOnClose?: boolean } = {},
  ) {}

  private sign(grant: LocalGrant): string {
    const body = b64(JSON.stringify(grant))
    return `${body}.${b64(createHmac('sha256', this.secret).update(body).digest())}`
  }

  /** The grant in a token, or null when it is malformed, tampered with, expired or for another method. */
  verify(token: string, method: LocalGrant['method']): LocalGrant | null {
    const [body, mac, extra] = token.split('.')
    if (!body || !mac || extra !== undefined) return null
    const expected = createHmac('sha256', this.secret).update(body).digest()
    const given = Buffer.from(mac, 'base64url')
    // Only the canonical spelling: a MAC whose unused padding bits differ decodes to the same bytes, so refuse it too.
    if (given.toString('base64url') !== mac) return null
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
    let grant: LocalGrant
    try {
      grant = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as LocalGrant
    } catch {
      return null
    }
    if (grant.method !== method || !isSafeKey(grant.key) || grant.expires <= this.clock.now().getTime()) return null
    return grant
  }

  private pathOf(key: string): string {
    if (!isSafeKey(key)) throw new Error('LocalFileStore: unsafe key')
    return join(this.dir, ...key.split('/'))
  }

  async presignPut(input: {
    key: string
    contentType: string
    sizeBytes: number
    expiresInSeconds: number
  }): Promise<PresignedUpload> {
    const expires = this.clock.now().getTime() + input.expiresInSeconds * 1000
    const token = this.sign({
      method: 'PUT',
      key: input.key,
      expires,
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
    })
    return {
      url: `${LOCAL_FILES_PATH}/${token}`,
      headers: { 'content-type': input.contentType },
      expiresAt: new Date(expires),
    }
  }

  async presignGet(input: {
    key: string
    fileName: string
    contentType?: string | null
    expiresInSeconds: number
  }): Promise<PresignedDownload> {
    const expires = this.clock.now().getTime() + input.expiresInSeconds * 1000
    const token = this.sign({
      method: 'GET',
      key: input.key,
      expires,
      // Cleaned like S3's: it goes into a Content-Disposition header.
      fileName: safeFileName(input.fileName),
      ...(input.contentType ? { contentType: input.contentType } : {}),
    })
    return { url: `${LOCAL_FILES_PATH}/${token}`, expiresAt: new Date(expires) }
  }

  /** Stores an upload a PUT grant allowed. False when the body doesn't match the signed type or size. */
  async write(grant: LocalGrant, contentType: string | undefined, data: Uint8Array): Promise<boolean> {
    if (grant.method !== 'PUT') return false
    if (contentType !== grant.contentType || data.byteLength !== grant.sizeBytes) return false
    const path = this.pathOf(grant.key)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data)
    await writeFile(`${path}.meta.json`, JSON.stringify({ contentType }))
    return true
  }

  /**
   * Stores a file directly (no signed link), unless one is already there: the dev seed's placeholders for seeded
   * documents. Returns whether it wrote.
   */
  async ensureFile(key: string, contentType: string, data: Uint8Array): Promise<boolean> {
    if (await this.head(key)) return false
    const path = this.pathOf(key)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data)
    await writeFile(`${path}.meta.json`, JSON.stringify({ contentType }))
    return true
  }

  async read(key: string): Promise<{ data: Buffer; contentType: string | null } | null> {
    const path = this.pathOf(key)
    try {
      const data = await readFile(path)
      const meta = JSON.parse(await readFile(`${path}.meta.json`, 'utf8')) as { contentType?: string }
      return { data, contentType: meta.contentType ?? null }
    } catch {
      return null
    }
  }

  async getBytes(key: string, maxBytes: number): Promise<Uint8Array | null> {
    const stored = await this.head(key)
    if (!stored) return null
    if (stored.sizeBytes > maxBytes) throw new FileTooLargeError('The stored file is larger than allowed')
    return (await this.read(key))?.data ?? null
  }

  async firstBytes(key: string, count: number): Promise<Uint8Array | null> {
    const file = await this.read(key)
    return file ? new Uint8Array(file.data.subarray(0, count)) : null
  }

  async head(key: string): Promise<StoredFile | null> {
    const path = this.pathOf(key)
    try {
      const info = await stat(path)
      const meta = JSON.parse(await readFile(`${path}.meta.json`, 'utf8')) as { contentType?: string }
      return { sizeBytes: info.size, contentType: meta.contentType ?? null }
    } catch {
      return null
    }
  }

  async putFile(input: { key: string; path: string; sizeBytes: number; contentType: string }): Promise<void> {
    const path = this.pathOf(input.key)
    await mkdir(dirname(path), { recursive: true })
    await copyFile(input.path, path)
    await writeFile(`${path}${META}`, JSON.stringify({ contentType: input.contentType }))
  }

  async delete(key: string): Promise<boolean> {
    const path = this.pathOf(key)
    const there = (await this.head(key)) !== null
    await rm(path, { force: true })
    await rm(`${path}${META}`, { force: true })
    return there
  }

  async *list(prefix: string): AsyncIterable<StoredObject> {
    if (!isSafePrefix(prefix)) throw new Error('LocalFileStore: unsafe prefix')
    const base = prefix.slice(0, -1)
    const walk = async function* (dir: string, key: string): AsyncIterable<StoredObject> {
      let entries
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        if (entry.isDirectory()) yield* walk(join(dir, entry.name), `${key}/${entry.name}`)
        else if (entry.isFile() && !entry.name.endsWith(META)) {
          const info = await stat(join(dir, entry.name)).catch(() => null)
          if (info) yield { key: `${key}/${entry.name}`, sizeBytes: info.size }
        }
      }
    }
    yield* walk(this.pathOf(base), base)
  }

  async close(): Promise<void> {
    if (this.options.removeOnClose) await rm(this.dir, { recursive: true, force: true })
  }
}
