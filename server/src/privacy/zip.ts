// Zip files for data exports (Prompt 35: "zip of CSV and files"), written straight to the server's disk and cut into
// parts, so an export of a whole school never sits in memory and never needs one file larger than the store takes.
//
// Plain ZIP (no zip64): each part stays under MAX_PART_BYTES and MAX_PART_ENTRIES, far below the format's 4 GB and
// 65,535-entry limits, so any unzip tool opens it. Entries are deflated one at a time (a CSV chunk or one document:
// at most a few megabytes each). node:zlib only, like the import reader (src/imports/xlsx.ts): no new dependency.
import { open, rm, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'

export const MAX_PART_BYTES = 512 * 1024 * 1024
export const MAX_PART_ENTRIES = 20_000

export interface ZipPartFile {
  /** Where the part is on disk (the caller uploads and then removes it). */
  path: string
  name: string
  sizeBytes: number
  entries: number
}

const u16 = (n: number) => Buffer.from([n & 0xff, (n >>> 8) & 0xff])
const u32 = (n: number) => {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(n >>> 0)
  return b
}

/** A date as ZIP stores it (MS-DOS time and date, in UTC). */
function dosStamp(at: Date): { time: number; date: number } {
  return {
    time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | (at.getUTCSeconds() >> 1),
    date: ((Math.max(at.getUTCFullYear(), 1980) - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
  }
}

/** Entry names are plain paths: forward slashes, no leading slash, no "..", nothing a tool would refuse or misplace. */
export function safeEntryName(name: string): string {
  const parts = name
    .split('/')
    .map((p) =>
      p
        .normalize('NFKD')
        .replace(/[^A-Za-z0-9._-]+/g, '-')
        .replace(/^\.+/, '')
        .slice(0, 100),
    )
    .filter((p) => p !== '')
  return parts.join('/') || 'file'
}

export interface PartedZipOptions {
  /** The directory the parts are written in (a temp directory of the caller's). */
  dir: string
  /** File names are <baseName>.zip, or <baseName>-part-01.zip ... when there is more than one part. */
  baseName: string
  now: Date
  maxPartBytes?: number
  maxPartEntries?: number
}

/**
 * Writes entries into one or more zip files. add() in any order; finish() closes the last part and returns them all.
 * A name used twice gets a numbered suffix, so nothing is silently overwritten inside the archive.
 */
export class PartedZip {
  private readonly parts: ZipPartFile[] = []
  private readonly names = new Set<string>()
  private handle: FileHandle | undefined
  private path = ''
  private offset = 0
  private centrals: Buffer[] = []
  private readonly stamp: { time: number; date: number }
  private readonly maxBytes: number
  private readonly maxEntries: number

  constructor(private readonly options: PartedZipOptions) {
    this.stamp = dosStamp(options.now)
    this.maxBytes = options.maxPartBytes ?? MAX_PART_BYTES
    this.maxEntries = options.maxPartEntries ?? MAX_PART_ENTRIES
  }

  private uniqueName(wanted: string): string {
    const clean = safeEntryName(wanted)
    if (!this.names.has(clean)) {
      this.names.add(clean)
      return clean
    }
    const dot = clean.lastIndexOf('.')
    const slash = clean.lastIndexOf('/')
    const [stem, ext] = dot > slash ? [clean.slice(0, dot), clean.slice(dot)] : [clean, '']
    for (let n = 2; ; n++) {
      const candidate = `${stem}-${n}${ext}`
      if (!this.names.has(candidate)) {
        this.names.add(candidate)
        return candidate
      }
    }
  }

  private async openPart(): Promise<void> {
    this.path = join(this.options.dir, `part-${String(this.parts.length + 1).padStart(2, '0')}.zip`)
    this.handle = await open(this.path, 'w')
    this.offset = 0
    this.centrals = []
  }

  private async closePart(): Promise<void> {
    if (!this.handle) return
    const directory = Buffer.concat(this.centrals)
    const end = Buffer.concat([
      u32(0x06054b50),
      u16(0),
      u16(0),
      u16(this.centrals.length),
      u16(this.centrals.length),
      u32(directory.length),
      u32(this.offset),
      u16(0),
    ])
    await this.handle.write(directory)
    await this.handle.write(end)
    await this.handle.close()
    this.parts.push({
      path: this.path,
      name: '',
      sizeBytes: this.offset + directory.length + end.length,
      entries: this.centrals.length,
    })
    this.handle = undefined
  }

  /** Adds one file. Returns the name it got inside the archive. */
  async add(name: string, data: Uint8Array | string): Promise<string> {
    const raw = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
    const body = deflateRawSync(raw)
    const entryName = this.uniqueName(name)
    const nameBytes = Buffer.from(entryName, 'utf8')
    const size = 30 + nameBytes.length + body.length
    if (this.handle && (this.offset + size > this.maxBytes || this.centrals.length >= this.maxEntries)) {
      await this.closePart()
    }
    if (!this.handle) await this.openPart()
    const crc = crc32(raw)
    // Flag bit 11: the name is UTF-8 (it is ASCII after safeEntryName, but say so).
    const common = [
      u16(0x0800),
      u16(8),
      u16(this.stamp.time),
      u16(this.stamp.date),
      u32(crc),
      u32(body.length),
      u32(raw.length),
    ]
    const local = Buffer.concat([u32(0x04034b50), u16(20), ...common, u16(nameBytes.length), u16(0), nameBytes])
    this.centrals.push(
      Buffer.concat([
        u32(0x02014b50),
        u16(20),
        u16(20),
        ...common,
        u16(nameBytes.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(this.offset),
        nameBytes,
      ]),
    )
    await this.handle!.write(local)
    await this.handle!.write(body)
    this.offset += local.length + body.length
    return entryName
  }

  /** Closes the archive. An export with nothing in it still gets one (empty, valid) zip. */
  async finish(): Promise<ZipPartFile[]> {
    if (!this.handle && this.parts.length === 0) await this.openPart()
    await this.closePart()
    const many = this.parts.length > 1
    this.parts.forEach((part, i) => {
      part.name = many
        ? `${this.options.baseName}-part-${String(i + 1).padStart(2, '0')}-of-${String(this.parts.length).padStart(2, '0')}.zip`
        : `${this.options.baseName}.zip`
    })
    return this.parts
  }

  /** Removes whatever was written (after an upload, or when the export failed). */
  async discard(): Promise<void> {
    if (this.handle) await this.handle.close().catch(() => undefined)
    this.handle = undefined
    await Promise.all(
      [...this.parts.map((p) => p.path), this.path]
        .filter(Boolean)
        .map((p) => rm(p, { force: true, maxRetries: 5, retryDelay: 100 })),
    )
  }
}
