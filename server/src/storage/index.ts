// Picks the file store from the configuration (storage/files.ts).
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Config } from '../config'
import type { Clock } from '../lib/clock'
import { AppError } from '../lib/errors'
import type { FileStore } from './files'
import { LocalFileStore } from './local'
import { S3FileStore } from './s3'

export function createFileStore(config: Config, clock: Clock): FileStore {
  const files = config.files
  if (files.kind === 's3') return new S3FileStore({ bucket: files.bucket, region: files.region, clock })
  if (files.kind === 'none') return unavailableFileStore
  // Tests get a fresh directory each, removed when the runtime closes.
  if (config.nodeEnv === 'test' && !files.dir) {
    return new LocalFileStore(mkdtempSync(join(tmpdir(), 'school-os-files-')), clock, { removeOnClose: true })
  }
  return new LocalFileStore(localFilesDir(files.dir), clock)
}

/** Where the local store keeps files: FILES_DIR, or school-os-files in the system temp directory. */
export function localFilesDir(dir: string | undefined): string {
  return dir || join(tmpdir(), 'school-os-files')
}

const unavailable = () =>
  Promise.reject(new AppError('service_unavailable', 'Document storage is not set up yet. Try again later.'))

/** Production without a bucket (FILES_BUCKET): the server runs, documents answer 503. */
export const unavailableFileStore: FileStore = {
  kind: 's3',
  presignPut: unavailable,
  presignGet: unavailable,
  head: unavailable,
  getBytes: unavailable,
  firstBytes: unavailable,
  putFile: unavailable,
  delete: unavailable,
  list: () => ({
    [Symbol.asyncIterator]: () => ({ next: unavailable }),
  }),
}

export type { FileStore } from './files'
