// S3FileStore: staging and production. The private documents bucket (FILES_BUCKET, in AWS_REGION), reached only with
// SigV4-signed links made locally (no API call): a PUT link signed for one key, content type and length, and a GET
// link that downloads as an attachment. head() is the one real call (a signed HEAD request), made when an upload is
// completed. Credentials come from the default Node provider chain (the instance role on EC2), the same chain
// @aws-sdk/rds-signer uses for the database's IAM tokens.
//
// No AWS SDK client: @smithy/signature-v4 (and @smithy/core's HttpRequest and Sha256) are what the S3 client and the
// presigner use underneath, and rds-signer already ships them, so this adds no new code to the release.
import { HttpRequest } from '@smithy/core/protocols'
import { Sha256 } from '@smithy/core/checksum'
import { SignatureV4 } from '@smithy/signature-v4'
import { fromNodeProviderChain } from '@aws-sdk/credential-providers'
import type { Clock } from '../lib/clock'
import {
  FileTooLargeError,
  isSafeKey,
  safeFileName,
  type FileStore,
  type PresignedDownload,
  type PresignedUpload,
  type StoredFile,
} from './files'

export interface S3FileStoreOptions {
  bucket: string
  region: string
  clock: Clock
  /** Tests pass fixed credentials; production uses the default provider chain. */
  credentials?: ConstructorParameters<typeof SignatureV4>[0]['credentials']
  fetch?: typeof fetch
}

/** RFC 3986 percent-encoding, as SigV4 uses: everything but A-Z a-z 0-9 - _ . ~ is escaped (spaces as %20). */
export function rfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

// S3 hashes no payload for presigned URLs and accepts this for header-signed requests too.
const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD'
const SHA256_HEADER = 'x-amz-content-sha256'

export class S3FileStore implements FileStore {
  readonly kind = 's3' as const
  private readonly signer: SignatureV4
  private readonly hostname: string

  constructor(private readonly options: S3FileStoreOptions) {
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(options.bucket)) throw new Error('S3FileStore: invalid bucket name')
    this.hostname = `${options.bucket}.s3.${options.region}.amazonaws.com`
    this.signer = new SignatureV4({
      service: 's3',
      region: options.region,
      credentials: options.credentials ?? fromNodeProviderChain(),
      sha256: Sha256,
      // S3 signs the path as sent (keys here are plain: storage/files.ts isSafeKey).
      uriEscapePath: false,
      applyChecksum: false,
    })
  }

  private request(method: string, key: string, headers: Record<string, string>, query: Record<string, string> = {}) {
    if (!isSafeKey(key)) throw new Error('S3FileStore: unsafe key')
    return new HttpRequest({
      method,
      protocol: 'https:',
      hostname: this.hostname,
      path: `/${key}`,
      query,
      headers: { host: this.hostname, [SHA256_HEADER]: UNSIGNED_PAYLOAD, ...headers },
    })
  }

  private async presign(request: HttpRequest, expiresInSeconds: number): Promise<{ url: string; expiresAt: Date }> {
    const signingDate = this.options.clock.now()
    const signed = await this.signer.presign(request, {
      signingDate,
      expiresIn: expiresInSeconds,
      // The payload hash is used for the signature but never sent: neither a header nor a query parameter.
      unsignableHeaders: new Set([SHA256_HEADER]),
      unhoistableHeaders: new Set([SHA256_HEADER]),
    })
    // Encoded exactly as SigV4 canonicalises it (RFC 3986): URLSearchParams would write a space as "+", which S3 then
    // reads as a different string than the one signed (SignatureDoesNotMatch).
    const pairs: string[] = []
    for (const [name, value] of Object.entries(signed.query ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      for (const v of Array.isArray(value) ? value : [value]) {
        if (v !== null && v !== undefined) pairs.push(`${rfc3986(name)}=${rfc3986(v)}`)
      }
    }
    return {
      url: `https://${this.hostname}${signed.path}?${pairs.join('&')}`,
      expiresAt: new Date(signingDate.getTime() + expiresInSeconds * 1000),
    }
  }

  async presignPut(input: {
    key: string
    contentType: string
    sizeBytes: number
    expiresInSeconds: number
  }): Promise<PresignedUpload> {
    const headers = { 'content-type': input.contentType, 'content-length': String(input.sizeBytes) }
    const { url, expiresAt } = await this.presign(this.request('PUT', input.key, headers), input.expiresInSeconds)
    // The browser sets Content-Length itself from the body; Content-Type must be sent as signed.
    return { url, headers: { 'content-type': input.contentType }, expiresAt }
  }

  async presignGet(input: {
    key: string
    fileName: string
    contentType?: string | null
    expiresInSeconds: number
  }): Promise<PresignedDownload> {
    const query: Record<string, string> = {
      'response-content-disposition': `attachment; filename="${safeFileName(input.fileName)}"`,
    }
    if (input.contentType) query['response-content-type'] = input.contentType
    return this.presign(this.request('GET', input.key, {}, query), input.expiresInSeconds)
  }

  async head(key: string): Promise<StoredFile | null> {
    const signed = await this.signer.sign(this.request('HEAD', key, {}), { signingDate: this.options.clock.now() })
    const headers = Object.fromEntries(Object.entries(signed.headers).filter(([name]) => name !== 'host'))
    const response = await (this.options.fetch ?? fetch)(`https://${this.hostname}/${key}`, {
      method: 'HEAD',
      headers,
      signal: AbortSignal.timeout(5_000),
    })
    if (response.status === 404 || response.status === 403) return null // 403: no ListBucket, so a missing key
    if (!response.ok) throw new Error(`S3 HEAD answered ${response.status}`)
    return {
      sizeBytes: Number(response.headers.get('content-length') ?? 0),
      contentType: response.headers.get('content-type'),
    }
  }

  /** A signed ranged GET of the first bytes (an upload's type check on completion: storage/sniff.ts). */
  async firstBytes(key: string, count: number): Promise<Uint8Array | null> {
    const range = { range: `bytes=0-${Math.max(0, count - 1)}` }
    const signed = await this.signer.sign(this.request('GET', key, range), { signingDate: this.options.clock.now() })
    const headers = Object.fromEntries(Object.entries(signed.headers).filter(([name]) => name !== 'host'))
    const response = await (this.options.fetch ?? fetch)(`https://${this.hostname}/${key}`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(10_000),
    })
    if (response.status === 404 || response.status === 403) {
      await response.body?.cancel().catch(() => undefined)
      return null
    }
    // 416: the file is empty, so no byte is in range.
    if (response.status === 416) {
      await response.body?.cancel().catch(() => undefined)
      return new Uint8Array(0)
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error(`S3 GET answered ${response.status}`)
    }
    // A store that ignored the range sends the whole file: keep only what was asked for, and stop reading there.
    const reader = response.body?.getReader()
    if (!reader) return new Uint8Array(0)
    const bytes = new Uint8Array(count)
    let at = 0
    while (at < count) {
      const { done, value } = await reader.read()
      if (done) break
      const take = value.subarray(0, count - at)
      bytes.set(take, at)
      at += take.byteLength
    }
    await reader.cancel().catch(() => undefined)
    return bytes.subarray(0, at)
  }

  /** A signed GET by the server itself (imports read the uploaded sheet), refusing a body over maxBytes. */
  async getBytes(key: string, maxBytes: number): Promise<Uint8Array | null> {
    const signed = await this.signer.sign(this.request('GET', key, {}), { signingDate: this.options.clock.now() })
    const headers = Object.fromEntries(Object.entries(signed.headers).filter(([name]) => name !== 'host'))
    const response = await (this.options.fetch ?? fetch)(`https://${this.hostname}/${key}`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(30_000),
    })
    if (response.status === 404 || response.status === 403) {
      await response.body?.cancel().catch(() => undefined)
      return null
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new Error(`S3 GET answered ${response.status}`)
    }
    if (Number(response.headers.get('content-length') ?? 0) > maxBytes) {
      await response.body?.cancel().catch(() => undefined)
      throw new FileTooLargeError('The stored file is larger than allowed')
    }
    // Read with a running count: never hold more than maxBytes, whatever the length header said.
    const chunks: Uint8Array[] = []
    let total = 0
    const reader = response.body?.getReader()
    if (!reader) return new Uint8Array(0)
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new FileTooLargeError('The stored file is larger than allowed')
      }
      chunks.push(value)
    }
    const bytes = new Uint8Array(total)
    let at = 0
    for (const chunk of chunks) {
      bytes.set(chunk, at)
      at += chunk.byteLength
    }
    return bytes
  }
}
