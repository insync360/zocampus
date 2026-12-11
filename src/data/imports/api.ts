// Calls for data imports (Prompt 10). The contract is shared/imports.ts; the server is server/src/routes/imports.ts.
// Writes carry an Idempotency-Key and the CSRF header (src/lib/api.ts). Only API sessions import: the mock keeps its
// sample-file dialog.
import type {
  ApiImportBatch,
  ApiImportRow,
  ImportKind,
  ImportMapping,
  ImportReport,
  ImportRowsQuery,
  ImportUploadTicket,
  NewImportBody,
} from '@shared/imports'
import { IMPORT_BUSY_STATUSES } from '@shared/imports'
import { api, type ApiClient, type Query } from '@/lib/api'

export function createImportsApi(client: ApiClient = api) {
  const base = (kind: ImportKind) => `/v1/imports/${kind}`
  return {
    list: (kind: ImportKind) => client.get<ApiImportBatch[]>(base(kind)),
    create: (kind: ImportKind, body: NewImportBody) => client.post<ImportUploadTicket>(base(kind), body),
    get: (kind: ImportKind, id: string) => client.get<ApiImportBatch>(`${base(kind)}/${id}`),
    uploaded: (kind: ImportKind, id: string) => client.post<ApiImportBatch>(`${base(kind)}/${id}/uploaded`, {}),
    validate: (kind: ImportKind, id: string, mapping: ImportMapping) => client.post<ApiImportBatch>(`${base(kind)}/${id}/validate`, { mapping }),
    rows: (kind: ImportKind, id: string, query: ImportRowsQuery = {}) =>
      client.get<{ items: ApiImportRow[]; total: number }>(`${base(kind)}/${id}/rows`, { query: { ...query } as Query }),
    report: (kind: ImportKind, id: string) => client.get<ImportReport>(`${base(kind)}/${id}/report`),
    commit: (kind: ImportKind, id: string) => client.post<ApiImportBatch>(`${base(kind)}/${id}/commit`, {}),
    undo: (kind: ImportKind, id: string) => client.post<ApiImportBatch>(`${base(kind)}/${id}/undo`, {}),
  }
}

export type ImportsApi = ReturnType<typeof createImportsApi>

export const importsApi: ImportsApi = createImportsApi()

/** PUTs the sheet to the upload ticket's signed link (S3, or the local store in development). */
export async function putSheet(ticket: ImportUploadTicket, file: Blob, fetchImpl: typeof fetch = globalThis.fetch): Promise<void> {
  const response = await fetchImpl(ticket.upload.url, { method: ticket.upload.method, headers: ticket.upload.headers, body: file })
  if (!response.ok) throw new Error(`Upload failed (${response.status}). Try again.`)
}

/**
 * Polls a batch while its step runs in the background, calling onUpdate with each answer (progress for the dialog).
 * Resolves with the batch once it is no longer busy. `wait` is the pause between polls.
 */
export async function settleBatch(
  importsApi: ImportsApi,
  batch: ApiImportBatch,
  onUpdate: (batch: ApiImportBatch) => void,
  options: { wait?: (ms: number) => Promise<void>; isCancelled?: () => boolean; maxPolls?: number } = {},
): Promise<ApiImportBatch> {
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  // About 20 minutes: past the point where the server treats the step as stuck, so trying again restarts it.
  let polls = options.maxPolls ?? 1200
  let current = batch
  while (IMPORT_BUSY_STATUSES.includes(current.status) && !options.isCancelled?.() && polls-- > 0) {
    await wait(1000)
    current = await importsApi.get(current.kind, current.id)
    onUpdate(current)
  }
  return current
}

/** Saves text as a file (the template and the validation report). */
export function downloadText(fileName: string, text: string, type = 'text/csv;charset=utf-8'): void {
  // A byte-order mark, so Excel opens the CSV as UTF-8 (names in Hindi, Kannada or Telugu stay readable).
  const blob = new Blob([String.fromCharCode(0xfeff), text], { type })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
