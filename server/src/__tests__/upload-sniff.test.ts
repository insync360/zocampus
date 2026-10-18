// Upload type checks by the bytes (Prompt 36): a completed upload must be what its declared type says, and the S3
// store reads only the first bytes for it (a ranged GET), whatever the store sends back.
import { describe, expect, it } from 'vitest'
import { fixedClock } from '../lib/clock'
import { AppError } from '../lib/errors'
import { S3FileStore } from '../storage/s3'
import { assertUploadedType, bytesMatchType, SNIFF_BYTES } from '../storage/sniff'
import type { FileStore } from '../storage/files'

const bytes = (text: string) => new TextEncoder().encode(text)
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16])
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

describe('bytesMatchType', () => {
  it('accepts each type by its signature', () => {
    expect(bytesMatchType(bytes('%PDF-1.7\n'), 'application/pdf')).toBe(true)
    expect(bytesMatchType(PNG, 'image/png')).toBe(true)
    expect(bytesMatchType(JPEG, 'image/jpeg')).toBe(true)
    expect(bytesMatchType(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 20, 0]), XLSX)).toBe(true)
    expect(bytesMatchType(bytes('Adm No,First name\r\n'), 'text/csv')).toBe(true)
    expect(bytesMatchType(bytes('﻿Adm No,First name'), 'text/csv')).toBe(true)
  })

  it('refuses markup, scripts and other files declared as a document or an image', () => {
    const svg = bytes('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)">')
    const html = bytes('<!doctype html><script>alert(1)</script>')
    expect(bytesMatchType(svg, 'image/png')).toBe(false)
    expect(bytesMatchType(svg, 'image/jpeg')).toBe(false)
    expect(bytesMatchType(html, 'application/pdf')).toBe(false)
    expect(bytesMatchType(PNG, 'application/pdf')).toBe(false)
    expect(bytesMatchType(bytes('%PDF-1.7'), 'image/png')).toBe(false)
    expect(bytesMatchType(html, 'text/csv')).toBe(false)
    expect(bytesMatchType(bytes('  <html>'), 'text/csv')).toBe(false)
    expect(bytesMatchType(new Uint8Array([0x41, 0, 0x42]), 'text/csv')).toBe(false)
    expect(bytesMatchType(bytes('MZ\x90\x00'), XLSX)).toBe(false)
    expect(bytesMatchType(new Uint8Array(0), 'application/pdf')).toBe(false)
  })

  it('refuses a type it has no rule for (a new upload type needs its signature first)', () => {
    expect(bytesMatchType(bytes('GIF89a'), 'image/gif')).toBe(false)
    expect(bytesMatchType(bytes('<svg/>'), 'image/svg+xml')).toBe(false)
    expect(bytesMatchType(bytes('<p>'), 'text/html')).toBe(false)
  })
})

describe('assertUploadedType', () => {
  const storeWith = (head: Uint8Array | null) => ({ firstBytes: async () => head }) as unknown as FileStore

  it('passes a real file and refuses a disguised or missing one with 400', async () => {
    await expect(assertUploadedType(storeWith(bytes('%PDF-1.4 x')), 'k', 'application/pdf')).resolves.toBeUndefined()
    const refused = assertUploadedType(storeWith(bytes('<svg/>')), 'k', 'image/png')
    await expect(refused).rejects.toBeInstanceOf(AppError)
    await expect(assertUploadedType(storeWith(bytes('<svg/>')), 'k', 'image/png')).rejects.toMatchObject({
      code: 'bad_request',
    })
    await expect(assertUploadedType(storeWith(null), 'k', 'application/pdf')).rejects.toMatchObject({
      code: 'bad_request',
    })
  })
})

describe('S3FileStore.firstBytes', () => {
  const requests: { url: string; headers: Record<string, string> }[] = []
  const answer = { status: 206, body: new Uint8Array(4096).fill(0x41) }
  const store = new S3FileStore({
    bucket: 'school-os-staging-documents',
    region: 'ap-south-1',
    clock: fixedClock('2026-10-02T04:30:00.000Z'),
    credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' },
    fetch: async (url: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(url), headers: init?.headers as Record<string, string> })
      return new Response(answer.status === 416 ? null : answer.body, { status: answer.status })
    },
  })

  it('asks for a signed range of the first bytes, and keeps no more than that even if sent the whole file', async () => {
    answer.status = 200
    const got = await store.firstBytes('schools/x/a.pdf', SNIFF_BYTES)
    expect(got?.byteLength).toBe(SNIFF_BYTES)
    const sent = requests.at(-1)!
    expect(sent.headers.range).toBe(`bytes=0-${SNIFF_BYTES - 1}`)
    expect(sent.headers.authorization).toMatch(/SignedHeaders=[^,]*range/)
  })

  it('an empty file is no bytes; a missing one is null', async () => {
    answer.status = 416
    expect(await store.firstBytes('schools/x/a.pdf', SNIFF_BYTES)).toEqual(new Uint8Array(0))
    answer.status = 404
    expect(await store.firstBytes('schools/x/a.pdf', SNIFF_BYTES)).toBeNull()
  })
})
