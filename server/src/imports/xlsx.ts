// XLSX (Office Open XML) without a dependency: an .xlsx is a ZIP of XML parts. We read only what a sheet of values
// needs (the workbook, its relationships, the first visible sheet and the shared strings) with Node's zlib, and scan the
// XML with indexOf, never with a general parser:
//
// - zip bombs: a part is inflated with a hard output limit equal to the size it declares, which itself must be under
//   XLSX_LIMITS.maxPartBytes, and the parts read share XLSX_LIMITS.maxTotalBytes. A part that inflates to more (or
//   less) than it declares is refused as damaged. Encrypted parts, ZIP64 and more than maxEntries parts are refused.
// - XML: a DOCTYPE or ENTITY declaration is refused (no entity expansion ever happens: we only decode the five
//   predefined entities and character references). Every scan moves forward with indexOf within a bounded slice, so
//   time is linear in the input whatever its markup; an element that never closes is damage, found in one pass.
// - formulas are never evaluated: a cell's stored value (<v>) is read as text, the formula (<f>) ignored. External
//   links, macros and other parts are never opened.
import { inflateRawSync } from 'node:zlib'
import { RowSink, SheetError } from './rows'

export const XLSX_LIMITS = {
  /**
   * The most one part may unpack to. A full sheet (5,000 rows of 60 short cells) is a few MB of XML; anything near this
   * is padding meant to make the server work.
   */
  maxPartBytes: 16 * 1024 * 1024,
  /** The most the parts we read may unpack to together. */
  maxTotalBytes: 24 * 1024 * 1024,
  /** <row> elements scanned, blank ones included (blank rows don't count against the row limit). */
  maxScannedRows: 20_000,
  /** Parts in the archive. */
  maxEntries: 2_000,
} as const

const DAMAGED = 'This file is damaged or is not an Excel workbook.'
const damaged = () => new SheetError(DAMAGED)

interface ZipEntry {
  name: string
  flags: number
  method: number
  compressedSize: number
  size: number
  localOffset: number
}

function u16(data: Uint8Array, at: number): number {
  if (at + 2 > data.length) throw damaged()
  return data[at]! | (data[at + 1]! << 8)
}
function u32(data: Uint8Array, at: number): number {
  if (at + 4 > data.length) throw damaged()
  return (data[at]! | (data[at + 1]! << 8) | (data[at + 2]! << 16) | (data[at + 3]! << 24)) >>> 0
}

/** The central directory: every part's name, sizes and where its data starts. */
function readDirectory(data: Uint8Array): Map<string, ZipEntry> {
  // The end-of-central-directory record is in the last 22 bytes plus at most a 64 KB comment.
  let end = -1
  for (let at = data.length - 22; at >= Math.max(0, data.length - 22 - 0xffff); at--) {
    if (u32(data, at) === 0x06054b50) {
      end = at
      break
    }
  }
  if (end < 0) throw damaged()
  const count = u16(data, end + 10)
  const size = u32(data, end + 12)
  const offset = u32(data, end + 16)
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) throw damaged() // ZIP64: never an .xlsx we need
  if (count > XLSX_LIMITS.maxEntries) throw damaged()
  if (offset + size > end) throw damaged()
  const entries = new Map<string, ZipEntry>()
  let at = offset
  for (let i = 0; i < count; i++) {
    if (u32(data, at) !== 0x02014b50) throw damaged()
    const nameLength = u16(data, at + 28)
    const entry: ZipEntry = {
      flags: u16(data, at + 8),
      method: u16(data, at + 10),
      compressedSize: u32(data, at + 20),
      size: u32(data, at + 24),
      localOffset: u32(data, at + 42),
      name: '',
    }
    if (at + 46 + nameLength > data.length) throw damaged()
    entry.name = new TextDecoder().decode(data.subarray(at + 46, at + 46 + nameLength))
    if (entry.flags & 1)
      throw new SheetError('This workbook is password-protected. Remove the password and upload it again.')
    entries.set(entry.name, entry)
    at += 46 + nameLength + u16(data, at + 30) + u16(data, at + 32)
  }
  return entries
}

class PartReader {
  private budget: number = XLSX_LIMITS.maxTotalBytes

  constructor(
    private readonly data: Uint8Array,
    private readonly entries: Map<string, ZipEntry>,
  ) {}

  has(name: string) {
    return this.entries.has(name)
  }

  /** A part's text, or null when the archive doesn't have it. */
  text(name: string): string | null {
    const entry = this.entries.get(name)
    if (!entry) return null
    const { data } = this
    if (u32(data, entry.localOffset) !== 0x04034b50) throw damaged()
    const start = entry.localOffset + 30 + u16(data, entry.localOffset + 26) + u16(data, entry.localOffset + 28)
    if (start + entry.compressedSize > data.length) throw damaged()
    if (entry.size > XLSX_LIMITS.maxPartBytes || entry.size > this.budget) {
      throw new SheetError(
        `This workbook unpacks to more than ${XLSX_LIMITS.maxPartBytes / 1024 / 1024} MB. Upload a smaller file or a CSV.`,
      )
    }
    const packed = data.subarray(start, start + entry.compressedSize)
    let bytes: Uint8Array
    if (entry.method === 0) {
      if (entry.compressedSize !== entry.size) throw damaged()
      bytes = packed
    } else if (entry.method === 8) {
      try {
        // Never more than the part says it holds: a part that tries to unpack to more is a zip bomb (or damage).
        bytes = entry.size === 0 ? new Uint8Array(0) : inflateRawSync(packed, { maxOutputLength: entry.size })
      } catch {
        throw damaged()
      }
      if (bytes.length !== entry.size) throw damaged()
    } else throw damaged()
    this.budget -= entry.size
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      throw damaged()
    }
    // No DTDs at all: nothing in a workbook needs one, and they are how entity-expansion attacks start.
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw damaged()
    return text
  }
}

// ── XML scanning ─────────────────────────────────────────────────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

/** Decodes the predefined entities and character references; anything else stays as written. */
function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/g, (whole, name: string) => {
    if (name[0] !== '#') return ENTITIES[name]!
    const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole
  })
}

/** An attribute of an opening tag's text ('<c r="A1" t="s">'), or undefined. */
const ATTRIBUTES = new Map<string, RegExp>()
function attr(tag: string, name: string): string | undefined {
  let pattern = ATTRIBUTES.get(name)
  if (!pattern) ATTRIBUTES.set(name, (pattern = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)))
  const match = pattern.exec(tag)
  return match ? decodeXml(match[1] ?? match[2] ?? '') : undefined
}

interface Element {
  /** The opening tag, '<c r="A1">'. */
  tag: string
  /** What is between the opening and closing tags ('' for a self-closing element). */
  body: string
  /** Where scanning continues. */
  next: number
}

/**
 * The next <name ...> element at or after `from` in `xml`, or null when there is none. Matches the name exactly (so
 * looking for "c" never finds <cols>), and finds the matching close without nesting (worksheet elements we read never
 * nest an element of their own name).
 */
function nextElement(xml: string, name: string, from: number): Element | null {
  let at = from
  for (;;) {
    at = xml.indexOf(`<${name}`, at)
    if (at < 0) return null
    const after = xml[at + name.length + 1]
    if (after === '>' || after === '/' || after === ' ' || after === '\t' || after === '\n' || after === '\r') break
    at += name.length + 1
  }
  const tagEnd = xml.indexOf('>', at)
  if (tagEnd < 0) throw damaged()
  const tag = xml.slice(at, tagEnd + 1)
  if (xml[tagEnd - 1] === '/') return { tag, body: '', next: tagEnd + 1 }
  const close = xml.indexOf(`</${name}>`, tagEnd + 1)
  if (close < 0) throw damaged()
  return { tag, body: xml.slice(tagEnd + 1, close), next: close + name.length + 3 }
}

/** Every <t> text inside an element (a shared string or an inline string), phonetic runs (<rPh>) left out. */
function textOf(xml: string): string {
  let out = ''
  let at = 0
  for (;;) {
    const rph = xml.indexOf('<rPh', at)
    const segment = rph < 0 ? xml.slice(at) : xml.slice(at, rph)
    for (let t = nextElement(segment, 't', 0); t; t = nextElement(segment, 't', t.next)) out += decodeXml(t.body)
    if (rph < 0) return out
    const close = xml.indexOf('</rPh>', rph)
    if (close < 0) throw damaged()
    at = close + 6
  }
}

/** "BZ12" → 77 (0-based column); NaN when it isn't a cell reference. */
function columnOf(ref: string): number {
  const letters = /^([A-Z]{1,3})\d+$/.exec(ref)?.[1]
  if (!letters) return NaN
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

/** The workbook's first visible sheet's part name, and whether it counts dates from 1904. */
function firstSheet(parts: PartReader): { path: string; date1904: boolean } {
  const workbook = parts.text('xl/workbook.xml')
  const rels = parts.text('xl/_rels/workbook.xml.rels')
  if (!workbook || !rels) throw damaged()
  const pr = nextElement(workbook, 'workbookPr', 0)
  const date1904 = pr ? ['1', 'true'].includes(attr(pr.tag, 'date1904') ?? '') : false
  let id: string | undefined
  for (let s = nextElement(workbook, 'sheet', 0); s; s = nextElement(workbook, 'sheet', s.next)) {
    const state = attr(s.tag, 'state')
    if (state === 'hidden' || state === 'veryHidden') continue
    id = /\s[A-Za-z0-9_]+:id\s*=\s*"([^"]*)"/.exec(s.tag)?.[1]
    break
  }
  if (!id) throw new SheetError('This workbook has no sheet to read.')
  for (let r = nextElement(rels, 'Relationship', 0); r; r = nextElement(rels, 'Relationship', r.next)) {
    if (attr(r.tag, 'Id') !== id) continue
    const target = attr(r.tag, 'Target') ?? ''
    const path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`
    if (path.split('/').some((p) => p === '..' || p === '') || !parts.has(path)) throw damaged()
    return { path, date1904 }
  }
  throw damaged()
}

function sharedStrings(parts: PartReader): string[] {
  const xml = parts.text('xl/sharedStrings.xml')
  if (!xml) return []
  const strings: string[] = []
  for (let si = nextElement(xml, 'si', 0); si; si = nextElement(xml, 'si', si.next)) strings.push(textOf(si.body))
  return strings
}

/** Reads the first visible sheet's rows into the sink. */
export function readXlsxRows(data: Uint8Array, sink: RowSink): { date1904: boolean } {
  if (data[0] === 0xd0 && data[1] === 0xcf && data[2] === 0x11 && data[3] === 0xe0) {
    throw new SheetError('This is an old Excel file (.xls). Save it as .xlsx or CSV and upload it again.')
  }
  if (data[0] !== 0x50 || data[1] !== 0x4b) throw damaged()
  const parts = new PartReader(data, readDirectory(data))
  const { path, date1904 } = firstSheet(parts)
  const strings = sharedStrings(parts)
  const xml = parts.text(path) ?? ''
  const sheetData = nextElement(xml, 'sheetData', 0)
  if (!sheetData) return { date1904 }
  const rows = sheetData.body
  let rowNo = 0
  let scanned = 0
  for (let row = nextElement(rows, 'row', 0); row; row = nextElement(rows, 'row', row.next)) {
    if (++scanned > XLSX_LIMITS.maxScannedRows) {
      throw new SheetError('The sheet has too many rows, most of them empty. Copy the filled rows to a new sheet.')
    }
    const r = Number(attr(row.tag, 'r'))
    rowNo = Number.isInteger(r) && r > rowNo ? r : rowNo + 1
    const cells: string[] = []
    let column = -1
    for (let c = nextElement(row.body, 'c', 0); c; c = nextElement(row.body, 'c', c.next)) {
      const ref = attr(c.tag, 'r')
      const at = ref ? columnOf(ref) : column + 1
      if (!Number.isInteger(at) || at <= column) throw damaged()
      column = at
      const type = attr(c.tag, 't')
      let value: string
      if (type === 'inlineStr') {
        const inline = nextElement(c.body, 'is', 0)
        value = inline ? textOf(inline.body) : ''
      } else {
        const v = nextElement(c.body, 'v', 0)
        const raw = v ? decodeXml(v.body) : ''
        if (type === 's') {
          const index = Number(raw)
          if (raw === '' || !Number.isInteger(index) || index < 0 || index >= strings.length) throw damaged()
          value = strings[index]!
        } else if (type === 'b') value = raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : raw
        else value = raw
      }
      // An empty cell (formatting only) far to the right doesn't count against the column limit.
      if (value === '') continue
      // Sparse cells: fill the gaps (bounded, since RowSink refuses columns past the limit as they arrive).
      if (at >= 1_000) throw new SheetError(`Row ${rowNo} has more than 60 columns.`)
      while (cells.length < at) cells.push('')
      cells[at] = value
    }
    sink.add(rowNo, cells)
  }
  return { date1904 }
}
