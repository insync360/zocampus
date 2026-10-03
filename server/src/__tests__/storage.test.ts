// Document storage (Prompt 9): keys, the local store's signed links, and the S3 store's presigned URLs (signed locally
// with fixed fake credentials: no AWS call is made).
import { createHash, createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { loadConfig } from '../config'
import { fixedClock } from '../lib/clock'
import { documentKey, isSafeKey, safeFileName } from '../storage/files'
import { LocalFileStore } from '../storage/local'
import { S3FileStore } from '../storage/s3'
import { createFileStore } from '../storage'

const SCHOOL = '019d4657-0000-7e8b-a1e1-290ec09d08cb'
const OWNER = '019d4657-0000-7004-a85c-8668729a77b8'
const DOC = '019d4657-0000-73d2-8e0d-a801631fed01'
const UPLOAD = '01a1001b-10dd-75a2-8e43-ee12bb75c3e4'
const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

describe('keys', () => {
  it('are derived from the record and a cleaned file name', () => {
    expect(documentKey(SCHOOL, 'students', OWNER, DOC, UPLOAD, 'Birth cert (scan).pdf')).toBe(
      `schools/${SCHOOL}/students/${OWNER}/${DOC}/${UPLOAD}/Birth-cert-scan-.pdf`,
    )
    expect(safeFileName('../../etc/passwd')).toBe('etc-passwd')
    expect(safeFileName('ಕನ್ನಡ')).toBe('file')
    expect(isSafeKey(documentKey(SCHOOL, 'staff', OWNER, DOC, UPLOAD, '../x.pdf'))).toBe(true)
    expect(isSafeKey('schools/../x')).toBe(false)
    expect(isSafeKey('single')).toBe(false)
  })
})

describe('LocalFileStore', () => {
  const clock = fixedClock('2026-10-02T04:30:00.000Z')
  const dir = mkdtempSync(join(tmpdir(), 'school-os-files-unit-'))
  dirs.push(dir)
  const store = new LocalFileStore(dir, clock)
  const key = documentKey(SCHOOL, 'students', OWNER, DOC, UPLOAD, 'a.pdf')

  it('signs a PUT for one key, type and size, and stores exactly that', async () => {
    const put = await store.presignPut({ key, contentType: 'application/pdf', sizeBytes: 3, expiresInSeconds: 60 })
    const token = put.url.split('/').pop()!
    const grant = store.verify(token, 'PUT')!
    expect(grant).toMatchObject({ key, contentType: 'application/pdf', sizeBytes: 3 })
    expect(await store.write(grant, 'image/png', new Uint8Array(3))).toBe(false)
    expect(await store.write(grant, 'application/pdf', new Uint8Array(4))).toBe(false)
    expect(await store.head(key)).toBeNull()
    expect(await store.write(grant, 'application/pdf', new Uint8Array([1, 2, 3]))).toBe(true)
    expect(await store.head(key)).toEqual({ sizeBytes: 3, contentType: 'application/pdf' })
    // The PUT token isn't a GET token.
    expect(store.verify(token, 'GET')).toBeNull()
  })

  it('cleans the download file name (it goes into a Content-Disposition header)', async () => {
    const get = await store.presignGet({
      key,
      fileName: `a"${String.fromCharCode(13, 10)}X-Evil: 1.pdf`,
      expiresInSeconds: 60,
    })
    expect(store.verify(get.url.split('/').pop()!, 'GET')!.fileName).toBe('a-X-Evil-1.pdf')
  })

  it('refuses tampered, foreign and expired tokens', async () => {
    const get = await store.presignGet({ key, fileName: 'a.pdf', expiresInSeconds: 60 })
    const token = get.url.split('/').pop()!
    expect(store.verify(token, 'GET')).not.toBeNull()
    const [body, mac] = token.split('.')
    const forged = Buffer.from(JSON.stringify({ method: 'GET', key: 'schools/x/y', expires: 9e15 })).toString(
      'base64url',
    )
    expect(store.verify(`${forged}.${mac}`, 'GET')).toBeNull()
    expect(store.verify(`${body}.${mac}x`, 'GET')).toBeNull()
    // The MAC's last character carries padding bits: another spelling of the same bytes is refused as well.
    const last = mac!.at(-1)!
    const alias = `${mac!.slice(0, -1)}${String.fromCharCode(last.charCodeAt(0) ^ 1)}`
    if (Buffer.from(alias, 'base64url').equals(Buffer.from(mac!, 'base64url'))) {
      expect(store.verify(`${body}.${alias}`, 'GET')).toBeNull()
    }
    expect(store.verify(`${body}`, 'GET')).toBeNull()
    // Another process (another key) can't use it.
    expect(new LocalFileStore(dir, clock).verify(token, 'GET')).toBeNull()
    clock.advance(61_000)
    expect(store.verify(token, 'GET')).toBeNull()
  })
})

describe('S3FileStore', () => {
  const store = new S3FileStore({
    bucket: 'school-os-staging-documents',
    region: 'ap-south-1',
    clock: fixedClock('2026-10-02T04:30:00.000Z'),
    credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' },
    fetch: () => {
      throw new Error('no network in unit tests')
    },
  })
  const key = documentKey(SCHOOL, 'students', OWNER, DOC, UPLOAD, 'a.pdf')

  it('presigns a PUT that binds the content type and length', async () => {
    const put = await store.presignPut({ key, contentType: 'application/pdf', sizeBytes: 1234, expiresInSeconds: 900 })
    const url = new URL(put.url)
    expect(url.origin).toBe('https://school-os-staging-documents.s3.ap-south-1.amazonaws.com')
    expect(url.pathname).toBe(`/${key}`)
    expect(url.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256')
    expect(url.searchParams.get('X-Amz-Credential')).toBe('AKIDEXAMPLE/20261002/ap-south-1/s3/aws4_request')
    expect(url.searchParams.get('X-Amz-Date')).toBe('20261002T043000Z')
    expect(url.searchParams.get('X-Amz-Expires')).toBe('900')
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host')
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/)
    // The payload hash is part of the signature, never sent.
    expect(url.searchParams.has('X-Amz-Content-Sha256')).toBe(false)
    expect(put.headers).toEqual({ 'content-type': 'application/pdf' })
    expect(put.expiresAt.toISOString()).toBe('2026-10-02T04:45:00.000Z')
  })

  it('presigns a GET that downloads as an attachment', async () => {
    const get = await store.presignGet({
      key,
      fileName: 'Birth cert.pdf',
      contentType: 'application/pdf',
      expiresInSeconds: 300,
    })
    const url = new URL(get.url)
    expect(url.searchParams.get('response-content-disposition')).toBe('attachment; filename="Birth-cert.pdf"')
    expect(url.searchParams.get('response-content-type')).toBe('application/pdf')
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host')
  })

  it('the GET link carries exactly what was signed: RFC 3986 query, signature recomputed independently', async () => {
    const get = await store.presignGet({
      key,
      fileName: 'Birth cert.pdf',
      contentType: 'application/pdf',
      expiresInSeconds: 300,
    })
    const [base, rawQuery] = get.url.split('?') as [string, string]
    // A space is %20, never "+" (S3 reads "+" literally in a presigned query, so the signature wouldn't match).
    expect(rawQuery).not.toContain('+')
    expect(rawQuery).toContain('response-content-disposition=attachment%3B%20filename%3D%22Birth-cert.pdf%22')
    // SigV4 by hand (docs.aws.amazon.com, "Authenticating Requests: Using Query Parameters"): the canonical query is
    // the sent query, sorted, without the signature; the payload is UNSIGNED-PAYLOAD.
    const parts = rawQuery.split('&')
    const signature = parts.find((x) => x.startsWith('X-Amz-Signature='))!.split('=')[1]
    const canonicalQuery = parts
      .filter((x) => !x.startsWith('X-Amz-Signature='))
      .sort()
      .join('&')
    const host = new URL(base).host
    const NL = String.fromCharCode(10)
    const canonical = [
      'GET',
      new URL(base).pathname,
      canonicalQuery,
      `host:${host}`,
      '',
      'host',
      'UNSIGNED-PAYLOAD',
    ].join(NL)
    const scope = '20261002/ap-south-1/s3/aws4_request'
    const toSign = [
      'AWS4-HMAC-SHA256',
      '20261002T043000Z',
      scope,
      createHash('sha256').update(canonical).digest('hex'),
    ].join(NL)
    const hmac = (k: string | Buffer, d: string) => createHmac('sha256', k).update(d).digest()
    let k: Buffer = hmac('AWS4wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', '20261002')
    for (const part of ['ap-south-1', 's3', 'aws4_request']) k = hmac(k, part)
    expect(signature).toBe(createHmac('sha256', k).update(toSign).digest('hex'))
  })

  it('refuses keys that could escape their folder', async () => {
    await expect(
      store.presignPut({ key: 'schools/../x', contentType: 'application/pdf', sizeBytes: 1, expiresInSeconds: 60 }),
    ).rejects.toThrow(/unsafe key/)
  })
})

describe('configuration', () => {
  const base = { DATABASE_URL: 'postgres://u:p@localhost/db' }
  it('uses local files outside production, S3 when a bucket is set', () => {
    expect(loadConfig(base).files).toEqual({ kind: 'local', dir: undefined })
    expect(loadConfig({ ...base, FILES_BUCKET: 'docs-bucket', AWS_REGION: 'ap-south-1' }).files).toEqual({
      kind: 's3',
      bucket: 'docs-bucket',
      region: 'ap-south-1',
    })
    expect(() => loadConfig({ ...base, FILE_STORE: 's3' })).toThrow(/FILES_BUCKET: is required with FILE_STORE=s3/)
    expect(() => loadConfig({ ...base, FILES_BUCKET: 'docs-bucket' })).toThrow(/AWS_REGION: is required/)
  })

  it('never local files in production; without a bucket, documents are unavailable (the server still starts)', () => {
    const prod = {
      ...base,
      NODE_ENV: 'production',
      TRUSTED_PROXY_HOPS: '2',
      IP_HASH_SECRET: 'p'.repeat(32),
      AUTH_SECRET: 'q'.repeat(32),
      SCHOOL_BASE_DOMAIN: 'schoolos.in',
      TRUST_FORWARDED_HOST: 'true',
      APP_ENV: 'production',
    }
    expect(loadConfig(prod).files).toEqual({ kind: 'none' })
    expect(() => loadConfig({ ...prod, FILE_STORE: 'local' })).toThrow(/FILE_STORE: must be s3 in production/)
    // A bucket name alone (written for every environment) doesn't switch documents on: FILE_STORE=s3 does.
    expect(loadConfig({ ...prod, FILES_BUCKET: 'docs-bucket', AWS_REGION: 'ap-south-1' }).files.kind).toBe('none')
    expect(
      loadConfig({ ...prod, FILE_STORE: 's3', FILES_BUCKET: 'docs-bucket', AWS_REGION: 'ap-south-1' }).files.kind,
    ).toBe('s3')
  })

  it('the store without a bucket answers 503 service_unavailable', async () => {
    const config = { ...loadConfig(base), files: { kind: 'none' as const } }
    const store = createFileStore(config, fixedClock('2026-10-02T04:30:00.000Z'))
    await expect(store.head('schools/x/y')).rejects.toMatchObject({ code: 'service_unavailable', status: 503 })
  })
})
