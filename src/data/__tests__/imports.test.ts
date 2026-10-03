// The imports data layer (Prompt 10): the calls the Import dialogs make, the polling while a step runs in the
// background, and the PUT to the signed link. The API client is a stub, so no server is needed.
import { describe, expect, it } from 'vitest'
import type { ApiImportBatch, ImportUploadTicket } from '@shared/imports'
import type { ApiClient } from '@/lib/api'
import { createImportsApi, putSheet, settleBatch } from '@/data/imports/api'

const batch = (over: Partial<ApiImportBatch> = {}): ApiImportBatch => ({
  id: '0199a000-0000-7000-8000-000000000001',
  kind: 'students',
  status: 'validating',
  fileName: 'students.csv',
  sizeBytes: 100_000,
  columns: null,
  mapping: null,
  counts: null,
  progress: null,
  problem: null,
  created: null,
  createdAt: '2026-10-02T04:30:00.000Z',
  validatedAt: null,
  committedAt: null,
  undoneAt: null,
  undo: null,
  ...over,
})

function stubClient(answers: unknown[]) {
  const calls: { method: string; path: string; body?: unknown; query?: unknown }[] = []
  const reply = async (method: string, path: string, body?: unknown, options?: { query?: unknown }) => {
    calls.push({ method, path, body, query: options?.query })
    return answers.shift()
  }
  const client = {
    get: (path: string, options?: { query?: unknown }) => reply('GET', path, undefined, options),
    post: (path: string, body?: unknown) => reply('POST', path, body),
    put: (path: string, body?: unknown) => reply('PUT', path, body),
    patch: (path: string, body?: unknown) => reply('PATCH', path, body),
    delete: (path: string) => reply('DELETE', path),
  } as unknown as ApiClient
  return { client, calls }
}

describe('imports API', () => {
  it('calls the kind’s endpoints with the bodies the server expects', async () => {
    const { client, calls } = stubClient([{}, {}, {}, {}, {}])
    const api = createImportsApi(client)
    await api.create('staff', { fileName: 'staff.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', sizeBytes: 9 })
    await api.validate('students', 'b1', { firstName: 1, lastName: null })
    await api.rows('students', 'b1', { filter: 'errors', limit: 500 })
    await api.commit('students', 'b1')
    await api.undo('staff', 'b2')
    expect(calls).toEqual([
      { method: 'POST', path: '/v1/imports/staff', body: { fileName: 'staff.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', sizeBytes: 9 }, query: undefined },
      { method: 'POST', path: '/v1/imports/students/b1/validate', body: { mapping: { firstName: 1, lastName: null } }, query: undefined },
      { method: 'GET', path: '/v1/imports/students/b1/rows', body: undefined, query: { filter: 'errors', limit: 500 } },
      { method: 'POST', path: '/v1/imports/students/b1/commit', body: {}, query: undefined },
      { method: 'POST', path: '/v1/imports/staff/b2/undo', body: {}, query: undefined },
    ])
  })

  it('polls a busy batch until its step is done, passing on each answer (the dialog’s progress)', async () => {
    const progressed = batch({ progress: { phase: 'validate', done: 500, total: 1500 } })
    const done = batch({ status: 'validated', counts: { total: 1500, new: 1496, existing: 0, errors: 4 } })
    const { client, calls } = stubClient([progressed, done])
    const seen: ApiImportBatch[] = []
    const result = await settleBatch(createImportsApi(client), batch(), (b) => seen.push(b), { wait: async () => {} })
    expect(result).toBe(done)
    expect(seen).toEqual([progressed, done])
    expect(calls.map((c) => c.path)).toEqual([`/v1/imports/students/${done.id}`, `/v1/imports/students/${done.id}`])
    // A batch that isn't busy needs no polling; a closed dialog stops it.
    expect(await settleBatch(createImportsApi(client), done, () => {})).toBe(done)
    expect(await settleBatch(createImportsApi(client), batch(), () => {}, { isCancelled: () => true })).toMatchObject({ status: 'validating' })
  })

  it('PUTs the file with the signed headers, and fails loudly when storage refuses it', async () => {
    const ticket: ImportUploadTicket = {
      batch: batch({ status: 'uploading' }),
      upload: { method: 'PUT', url: '/api/dev/files/token', headers: { 'content-type': 'text/csv' }, expiresAt: '2026-10-02T04:45:00.000Z' },
    }
    const sent: RequestInit[] = []
    const ok = (async (_url: string, init: RequestInit) => {
      sent.push(init)
      return new Response(null, { status: 200 })
    }) as unknown as typeof fetch
    await putSheet(ticket, new Blob(['a,b']), ok)
    expect(sent[0]).toMatchObject({ method: 'PUT', headers: { 'content-type': 'text/csv' } })
    const refused = (async () => new Response(null, { status: 403 })) as unknown as typeof fetch
    await expect(putSheet(ticket, new Blob(['a,b']), refused)).rejects.toThrow('Upload failed (403). Try again.')
  })
})
