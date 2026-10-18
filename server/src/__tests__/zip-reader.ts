// A small ZIP reader for tests: the entries of an archive written by src/privacy/zip.ts, read the way any unzip tool
// does (from the central directory at the end), with each entry's CRC checked.
import { crc32, inflateRawSync } from 'node:zlib'

export function readZip(data: Uint8Array): Map<string, Buffer> {
  const buf = Buffer.from(data)
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (end < 0) throw new Error('not a zip: no end of central directory')
  const count = buf.readUInt16LE(end + 10)
  let at = buf.readUInt32LE(end + 16)
  const entries = new Map<string, Buffer>()
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('not a zip: bad central directory entry')
    const method = buf.readUInt16LE(at + 10)
    const crc = buf.readUInt32LE(at + 16)
    const compressed = buf.readUInt32LE(at + 20)
    const size = buf.readUInt32LE(at + 24)
    const nameLength = buf.readUInt16LE(at + 28)
    const extraLength = buf.readUInt16LE(at + 30)
    const commentLength = buf.readUInt16LE(at + 32)
    const local = buf.readUInt32LE(at + 42)
    const name = buf.subarray(at + 46, at + 46 + nameLength).toString('utf8')
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`not a zip: bad local header for ${name}`)
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const body = buf.subarray(start, start + compressed)
    const raw = method === 8 ? inflateRawSync(body) : Buffer.from(body)
    if (raw.length !== size || crc32(raw) !== crc) throw new Error(`zip entry ${name} is damaged`)
    entries.set(name, raw)
    at += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

/** A CSV file's rows as objects keyed by its header (enough for the exports' own files: quotes, commas, CRLF). */
export function readCsv(data: Buffer | string): Record<string, string>[] {
  const text = (typeof data === 'string' ? data : data.toString('utf8')).replace(/^﻿/, '')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
      i++
    } else cell += ch
  }
  const [header, ...rest] = rows
  if (!header) return []
  return rest.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])))
}
