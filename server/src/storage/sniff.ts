// What an uploaded file really is (Prompt 36, ASVS 12.2.1). An upload's type is declared by the client, signed into
// its upload link, and checked against S3's record of it on completion; none of that looks at the bytes, so an HTML
// page or an SVG could be uploaded "as" a PDF. On completion the server reads the file's first bytes and checks them
// against the declared type's signature (its "magic number"), and refuses the upload when they don't match.
// (Downloads are always attachments with the recorded type, so even a file that slipped through never renders.)
// Imports are not checked here: the importer reads every uploaded sheet itself and marks one it cannot read as
// failed, with the reason (imports/steps.ts).
import { AppError } from '../lib/errors'
import type { FileStore } from './files'

/** How many leading bytes the checks read. */
export const SNIFF_BYTES = 16

const SIGNATURES: Readonly<Record<string, readonly (readonly number[])[]>> = {
  'application/pdf': [[0x25, 0x50, 0x44, 0x46, 0x2d]], // %PDF-
  'image/png': [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  'image/jpeg': [[0xff, 0xd8, 0xff]],
  // An .xlsx is a ZIP; the sheet reader checks the rest (imports/xlsx.ts).
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': [[0x50, 0x4b, 0x03, 0x04]],
}

const startsWith = (bytes: Uint8Array, signature: readonly number[]) =>
  bytes.length >= signature.length && signature.every((byte, i) => bytes[i] === byte)

/**
 * Whether `head` (a file's first bytes) can be a file of `contentType`. A CSV is text: no NUL byte and not markup.
 * A type with no rule here is refused, so a type added to an upload schema later needs its own signature first.
 */
export function bytesMatchType(head: Uint8Array, contentType: string): boolean {
  if (contentType === 'text/csv') {
    if (head.includes(0)) return false
    const text = new TextDecoder('utf-8', { fatal: false }).decode(head).replace(/^﻿/, '').trimStart()
    return !text.startsWith('<')
  }
  const signatures = SIGNATURES[contentType]
  return Boolean(signatures?.some((signature) => startsWith(head, signature)))
}

/** On completing an upload: 400 unless the stored file's bytes are what its type says. */
export async function assertUploadedType(files: FileStore, key: string, contentType: string): Promise<void> {
  const head = await files.firstBytes(key, SNIFF_BYTES)
  if (!head || !bytesMatchType(head, contentType)) {
    throw new AppError('bad_request', 'The uploaded file is not the kind of file it says it is.')
  }
}
