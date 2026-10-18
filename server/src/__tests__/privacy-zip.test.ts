// The export archive writer (src/privacy/zip.ts) and the file store's server-side put, list and delete (Prompt 35).
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fixedClock } from '../lib/clock'
import { isSecretColumn } from '../privacy/export-school'
import { csvFile } from '../privacy/export-family'
import { PartedZip, safeEntryName } from '../privacy/zip'
import { consentFormKey, exportFileKey, isSafePrefix, schoolPrefix } from '../storage/files'
import { LocalFileStore } from '../storage/local'
import { S3FileStore } from '../storage/s3'
import { readCsv, readZip } from './zip-reader'

const SCHOOL = '019d4657-0000-7acc-99ce-775e68e7f901'
const NOW = new Date('2026-10-02T04:30:00.000Z')
let dir: string

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'p35-zip-test-'))
})
afterAll(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('the export archive', () => {
  it('writes entries any unzip tool reads back, byte for byte', async () => {
    const zip = new PartedZip({ dir, baseName: 'my-data-2026-10-02', now: NOW })
    await zip.add('README.txt', 'hello\n')
    await zip.add(
      'data/students.csv',
      csvFile(['name', 'phone'], [{ name: 'Asha, "the" first', phone: '+919845022187' }]),
    )
    const binary = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251))
    await zip.add('documents/A-1/Birth certificate-scan.pdf', binary)
    const parts = await zip.finish()
    expect(parts.map((p) => p.name)).toEqual(['my-data-2026-10-02.zip'])
    const bytes = await readFile(parts[0]!.path)
    expect(bytes.length).toBe(parts[0]!.sizeBytes)
    const entries = readZip(bytes)
    expect([...entries.keys()]).toEqual(['README.txt', 'data/students.csv', 'documents/A-1/Birth-certificate-scan.pdf'])
    expect(entries.get('README.txt')!.toString()).toBe('hello\n')
    expect(entries.get('documents/A-1/Birth-certificate-scan.pdf')!.equals(binary)).toBe(true)
    // A phone number starts with +, which a spreadsheet would read as a formula: it is kept as text.
    expect(readCsv(entries.get('data/students.csv')!)).toEqual([{ name: 'Asha, "the" first', phone: "'+919845022187" }])
    await zip.discard()
  })

  it('cuts a large export into numbered parts, each a whole archive', async () => {
    const zip = new PartedZip({ dir, baseName: 'school-data', now: NOW, maxPartBytes: 4_000 })
    // Random bytes don't compress, so each entry really takes its 3,000 bytes of the 4,000 a part may hold.
    for (let i = 0; i < 4; i++) await zip.add(`files/doc-${i}.bin`, randomBytes(3000))
    const parts = await zip.finish()
    expect(parts.length).toBeGreaterThan(1)
    expect(parts[0]!.name).toMatch(/^school-data-part-01-of-0\d\.zip$/)
    const names: string[] = []
    for (const part of parts) names.push(...readZip(await readFile(part.path)).keys())
    expect(names.sort()).toEqual(['files/doc-0.bin', 'files/doc-1.bin', 'files/doc-2.bin', 'files/doc-3.bin'])
    await zip.discard()
  })

  it('never writes a name that could leave the folder it is unpacked in, and never overwrites an entry', async () => {
    expect(safeEntryName('../../etc/passwd')).toBe('etc/passwd')
    expect(safeEntryName('/abs/olute')).toBe('abs/olute')
    expect(safeEntryName('documents/A 1/..hidden')).toBe('documents/A-1/hidden')
    const zip = new PartedZip({ dir, baseName: 'x', now: NOW })
    expect(await zip.add('a/b.csv', '1')).toBe('a/b.csv')
    expect(await zip.add('a/b.csv', '2')).toBe('a/b-2.csv')
    const [part] = await zip.finish()
    expect([...readZip(await readFile(part!.path)).keys()]).toEqual(['a/b.csv', 'a/b-2.csv'])
    await zip.discard()
  })

  it('an export with nothing in it is still a valid, empty archive', async () => {
    const zip = new PartedZip({ dir, baseName: 'empty', now: NOW })
    const [part] = await zip.finish()
    expect(readZip(await readFile(part!.path)).size).toBe(0)
    await zip.discard()
  })

  it('leaves secrets and their hashes out of a school export, by column name', () => {
    for (const column of [
      'token_hash',
      'key_secret_sealed',
      'webhook_secret_sealed',
      'webhook_token',
      'account_sealed',
      'bank_account_sealed',
      'account_fingerprint',
      'recipient_hash',
      'ip_hash',
      'sent_to_hash',
      'password_hash',
      'p256dh',
      'auth',
    ]) {
      expect(isSecretColumn(column), column).toBe(true)
    }
    for (const column of ['name', 'phone', 'author_name', 'amount_paise', 'account_last4', 'status', 'id']) {
      expect(isSecretColumn(column), column).toBe(false)
    }
  })
})

describe('the file store, for the server’s own files', () => {
  it('local: puts a file, lists a school’s folder and nothing outside it, and deletes', async () => {
    const store = new LocalFileStore(join(dir, 'store'), fixedClock(NOW))
    const source = join(dir, 'part.zip')
    await writeFile(source, 'zipped')
    const key = exportFileKey(SCHOOL, '019d4657-1111-7acc-99ce-775e68e7f901', 'my data.zip')
    expect(key).toBe(`schools/${SCHOOL}/exports/019d4657-1111-7acc-99ce-775e68e7f901/my-data.zip`)
    await store.putFile({ key, path: source, sizeBytes: 6, contentType: 'application/zip' })
    await store.ensureFile(`schools/${SCHOOL}/students/s1/d1/u1/photo.png`, 'image/png', Buffer.from('p'))
    await store.ensureFile(
      'schools/019d4657-0000-7b39-9443-0db76c064e96/students/s9/d9/u9/other.png',
      'image/png',
      Buffer.from('q'),
    )
    expect(await store.head(key)).toEqual({ sizeBytes: 6, contentType: 'application/zip' })
    const listed: string[] = []
    for await (const object of store.list(schoolPrefix(SCHOOL))) listed.push(object.key)
    expect(listed.sort()).toEqual([key, `schools/${SCHOOL}/students/s1/d1/u1/photo.png`].sort())
    expect(await store.delete(key)).toBe(true)
    expect(await store.delete(key)).toBe(false)
    expect(await store.head(key)).toBeNull()
    // The other school's file was never listed and is still there.
    expect(await store.head('schools/019d4657-0000-7b39-9443-0db76c064e96/students/s9/d9/u9/other.png')).not.toBeNull()
    // A prefix must be a whole folder under schools/: nothing lists the bucket or climbs out of it.
    expect(isSafePrefix(schoolPrefix(SCHOOL))).toBe(true)
    expect(isSafePrefix('schools/')).toBe(false) // every school's files at once: never
    expect(isSafePrefix('')).toBe(false)
    expect(isSafePrefix('schools/../')).toBe(false)
    await expect(
      (async () => {
        for await (const _ of store.list('../')) void _
      })(),
    ).rejects.toThrow(/unsafe prefix/)
    expect(consentFormKey(SCHOOL, 'u1', 'Consent form (signed).pdf')).toBe(
      `schools/${SCHOOL}/consents/u1/Consent-form-signed-.pdf`,
    )
  })

  it('s3: signs a streamed PUT, a DELETE and a paged list (no request leaves the test)', async () => {
    const calls: { method: string; url: string; headers: Record<string, string> }[] = []
    const pages = [
      `<ListBucketResult><IsTruncated>true</IsTruncated><Contents><Key>schools/${SCHOOL}/a/1.pdf</Key><Size>10</Size></Contents><NextContinuationToken>tok+1/=</NextContinuationToken></ListBucketResult>`,
      `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>schools/${SCHOOL}/a/2.pdf</Key><Size>20</Size></Contents><Contents><Key>elsewhere/3.pdf</Key><Size>30</Size></Contents></ListBucketResult>`,
    ]
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      calls.push({ method, url: String(url), headers: (init?.headers ?? {}) as Record<string, string> })
      if (method === 'PUT') {
        // Drain the stream, as S3 would.
        const reader = (init!.body as ReadableStream<Uint8Array>).getReader()
        let total = 0
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          total += value.byteLength
        }
        return new Response(null, { status: total === 6 ? 200 : 400 })
      }
      if (method === 'DELETE') return new Response(null, { status: 204 })
      return new Response(pages.shift(), { status: 200 })
    }) as typeof fetch
    const store = new S3FileStore({
      bucket: 'school-os-test-files',
      region: 'ap-south-1',
      clock: fixedClock(NOW),
      credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' },
      fetch: fakeFetch,
    })
    const source = join(dir, 's3-part.zip')
    await writeFile(source, 'zipped')
    const key = `schools/${SCHOOL}/exports/e1/x.zip`
    await store.putFile({ key, path: source, sizeBytes: 6, contentType: 'application/zip' })
    expect(await store.delete(key)).toBe(true)
    const listed: { key: string; sizeBytes: number }[] = []
    for await (const object of store.list(schoolPrefix(SCHOOL))) listed.push(object)
    // Only keys under the prefix asked for, whatever the answer contained.
    expect(listed).toEqual([
      { key: `schools/${SCHOOL}/a/1.pdf`, sizeBytes: 10 },
      { key: `schools/${SCHOOL}/a/2.pdf`, sizeBytes: 20 },
    ])
    expect(calls.map((c) => c.method)).toEqual(['PUT', 'DELETE', 'GET', 'GET'])
    for (const call of calls) expect(call.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\//)
    expect(calls[0]!.headers['content-type']).toBe('application/zip')
    expect(calls[2]!.url).toBe(
      `https://school-os-test-files.s3.ap-south-1.amazonaws.com/?list-type=2&prefix=schools%2F${SCHOOL}%2F`,
    )
    expect(calls[3]!.url).toContain('continuation-token=tok%2B1%2F%3D')
  })
})
