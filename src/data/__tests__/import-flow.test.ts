// The Import dialog's state machine (Prompt 10; Chrome check fixes): commit → Done, undo → Undone → check again →
// validated → commit, a refusal (409) reloads the batch, and polling follows any busy answer (a check after Back too).
import { describe, expect, it, vi } from 'vitest'
import type { ApiImportBatch, ImportUploadTicket } from '@shared/imports'
import { ApiError } from '@/lib/api'
import type { ImportsApi } from '@/data/imports/api'
import { ImportFlow, SIGNED_OUT_MESSAGE } from '@/data/imports/flow'

const ID = '0199a000-0000-7000-8000-000000000001'
const batch = (status: ApiImportBatch['status'], over: Partial<ApiImportBatch> = {}): ApiImportBatch => ({
  id: ID,
  kind: 'students',
  status,
  fileName: 'students.xlsx',
  sizeBytes: 80_000,
  columns: [{ index: 0, header: 'Name', sample: 'Asha' }],
  mapping: { fullName: 0 },
  counts: { total: 1200, new: 1190, existing: 0, errors: 10 },
  progress: null,
  problem: null,
  created: status === 'committed' ? { students: 1190 } : null,
  createdAt: '2026-10-03T04:30:00.000Z',
  validatedAt: null,
  committedAt: null,
  undoneAt: null,
  undo: status === 'committed' ? { allowed: true, reasons: [] } : null,
  ...over,
})

/** A stub API: each method answers from a queue (or a fixed answer), and records its calls. */
function stub(answers: Partial<Record<keyof ImportsApi, unknown[]>>) {
  const calls: string[] = []
  const api = {} as Record<string, unknown>
  for (const name of ['list', 'create', 'get', 'uploaded', 'validate', 'rows', 'report', 'commit', 'undo'] as const) {
    api[name] = vi.fn(async () => {
      calls.push(name)
      const queue = answers[name] ?? []
      const next = queue.length > 1 ? queue.shift() : queue[0]
      if (next instanceof Error) throw next
      if (next === undefined && name === 'rows') return { items: [], total: 0 }
      return next
    })
  }
  return { api: api as unknown as ImportsApi, calls }
}

const conflict = (message: string) => new ApiError({ code: 'conflict', status: 409, message })
const flowWith = (answers: Parameters<typeof stub>[0], extra: { onCommitted?: (b: ApiImportBatch) => void; onChanged?: () => void } = {}) => {
  const { api, calls } = stub(answers)
  const flow = new ImportFlow({ api, kind: 'students', wait: async () => {}, put: async () => {}, ...extra })
  return { flow, calls, api }
}

/** A flow already showing a validated batch on the results screen. */
async function validatedFlow(answers: Parameters<typeof stub>[0], extra = {}) {
  const ticket: ImportUploadTicket = { batch: batch('uploading'), upload: { method: 'PUT', url: '/x', headers: {}, expiresAt: '' } }
  const f = flowWith({ create: [ticket], uploaded: [batch('mapped')], validate: [batch('validated')], ...answers }, extra)
  await f.flow.upload(new File(['x'], 'students.xlsx'))
  f.flow.goTo('match')
  await f.flow.check()
  return f
}

describe('the import flow', () => {
  it('reads the file, then checks and shows the results', async () => {
    const { flow } = await validatedFlow({})
    expect(flow.get()).toMatchObject({ screen: 'results', working: null, error: null, batch: { status: 'validated' } })
  })

  it('a commit ends on Done (no Import offered), refreshing the list and toasting once, also when it runs as a job', async () => {
    const onCommitted = vi.fn()
    const onChanged = vi.fn()
    const { flow, calls } = await validatedFlow(
      { commit: [batch('committing')], get: [batch('committing', { progress: { phase: 'commit', done: 500, total: 1190 } }), batch('committed')] },
      { onCommitted, onChanged },
    )
    await flow.commit()
    expect(flow.get()).toMatchObject({ screen: 'results', working: null, error: null, batch: { status: 'committed', undo: { allowed: true } } })
    expect(calls.filter((c) => c === 'get')).toHaveLength(2)
    expect(onCommitted).toHaveBeenCalledTimes(1)
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('undo → Undone → check again → validated → commit', async () => {
    const { flow } = await validatedFlow({
      commit: [batch('committed'), batch('committed')],
      undo: [batch('undone')],
      validate: [batch('validated'), batch('validating'), batch('validated')],
      get: [batch('validated')],
    })
    await flow.commit()
    const undone = await flow.undo()
    expect(undone.status).toBe('undone')
    expect(flow.get()).toMatchObject({ screen: 'results', batch: { status: 'undone' }, working: null })
    await flow.check() // "Check again": 202 validating, then polled to validated
    expect(flow.get()).toMatchObject({ screen: 'results', batch: { status: 'validated' }, working: null })
    await flow.commit()
    expect(flow.get().batch!.status).toBe('committed')
  })

  it('the toast’s Undo moves the open dialog to Undone', async () => {
    const { flow } = await validatedFlow({ commit: [batch('committed')], undo: [batch('undone')] })
    await flow.commit()
    const shown = flow.get().batch!
    await flow.undo(shown)
    expect(flow.get()).toMatchObject({ screen: 'results', batch: { status: 'undone' } })
  })

  it('a check started after Back polls a 202 to the end, whatever the batch was before (undone)', async () => {
    const { flow, calls } = await validatedFlow({
      commit: [batch('committed')],
      undo: [batch('undone')],
      validate: [batch('validated'), batch('validating')],
      get: [batch('validating'), batch('validating'), batch('validated')],
    })
    await flow.commit()
    await flow.undo()
    flow.goTo('match') // Back
    await flow.check()
    expect(calls.filter((c) => c === 'get')).toHaveLength(3)
    expect(flow.get()).toMatchObject({ screen: 'results', batch: { status: 'validated' }, working: null })
  })

  it('a refusal (409) reloads the batch and shows its real state, not a dead end', async () => {
    const { flow, calls } = await validatedFlow({
      commit: [conflict('This import isn’t at that step.')],
      get: [batch('committed')],
    })
    await flow.commit()
    expect(calls).toContain('get')
    expect(flow.get()).toMatchObject({ screen: 'results', batch: { status: 'committed' }, working: null, error: null })
  })

  it('a refused commit (records changed since the check) shows the results with the reason, ready to check again', async () => {
    const problem = 'Records changed since the check, so row 3 no longer passes. Check the file again.'
    const { flow } = await validatedFlow({ commit: [batch('committing')], get: [batch('mapped', { problem })] })
    await flow.commit()
    expect(flow.get()).toMatchObject({ screen: 'results', batch: { status: 'mapped' }, error: problem })
  })

  it('a dry run that fails stays on Match columns with the reason', async () => {
    const { flow } = await validatedFlow({ validate: [batch('mapped', { problem: 'Bad mapping.' })] }).catch(() => ({ flow: null }))
    expect(flow!.get()).toMatchObject({ screen: 'match', error: 'Bad mapping.' })
  })

  it('reset drops answers that arrive after the dialog closed', async () => {
    let release: (b: ApiImportBatch) => void = () => {}
    const { flow, api } = await validatedFlow({})
    ;(api.commit as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise<ApiImportBatch>((r) => (release = r)))
    const pending = flow.commit()
    flow.reset()
    release(batch('committed'))
    await pending
    expect(flow.get()).toMatchObject({ screen: 'upload', batch: null, working: null })
  })

  it('a commit picked up by a refresh (the poll had stopped) still refreshes the list and toasts', async () => {
    const onCommitted = vi.fn()
    const onChanged = vi.fn()
    const { flow } = await validatedFlow(
      {
        commit: [batch('committing')],
        // The poll fails once (network), then the refresh finds it still committing, then committed.
        get: [new Error('offline'), batch('committing'), batch('committed')],
      },
      { onCommitted, onChanged },
    )
    await flow.commit()
    expect(flow.get()).toMatchObject({ working: null, error: 'offline', batch: { status: 'committing' } })
    expect(flow.stalled).toBe(true)
    await flow.refresh()
    expect(flow.get()).toMatchObject({ screen: 'results', batch: { status: 'committed' }, error: null })
    expect(onCommitted).toHaveBeenCalledTimes(1)
    expect(onChanged).toHaveBeenCalledTimes(1)
  })

  it('a refusal that lands on Done is not shown as an error', async () => {
    const { flow } = await validatedFlow({ commit: [conflict('This import is already committed.')], get: [batch('committed')] })
    await flow.commit()
    expect(flow.get()).toMatchObject({ batch: { status: 'committed' }, error: null })
  })

  it('two Undo clicks send one request', async () => {
    const { flow, calls } = await validatedFlow({ commit: [batch('committed')], undo: [batch('undone')] })
    await flow.commit()
    const target = flow.get().batch!
    const [a, b] = await Promise.all([flow.undo(target), flow.undo(target)])
    expect(a).toBe(b)
    expect(calls.filter((c) => c === 'undo')).toHaveLength(1)
  })

  it('a new check clears the previous rows while it runs', async () => {
    const { flow, api } = await validatedFlow({ rows: [{ items: [{ rowNo: 2, status: 'new', cells: {}, errors: [], notes: [] }], total: 1 }] })
    expect(flow.get().rows.total).toBe(1)
    let release: (b: ApiImportBatch) => void = () => {}
    ;(api.validate as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise<ApiImportBatch>((r) => (release = r)))
    const pending = flow.check()
    expect(flow.get().rows).toEqual({ items: [], total: 0 })
    release(batch('validated'))
    await pending
  })

  describe('a session that ended (401) shows one sign-in message on every step and stops', () => {
    const signedOut = () => new ApiError({ code: 'unauthorized', status: 401, message: 'Sign in to continue.' })

    it('upload', async () => {
      const { flow } = flowWith({ create: [signedOut()] })
      await flow.upload(new File(['x'], 'students.xlsx'))
      expect(flow.get()).toMatchObject({ signedOut: true, error: SIGNED_OUT_MESSAGE, working: null, screen: 'upload' })
    })

    it('validate (after Back, from Match columns), and a later success clears it', async () => {
      const { flow } = await validatedFlow({ validate: [batch('validated'), signedOut(), batch('validated')] })
      flow.goTo('match')
      await flow.check()
      expect(flow.get()).toMatchObject({ signedOut: true, error: SIGNED_OUT_MESSAGE, working: null, screen: 'match' })
      expect(flow.stalled).toBe(false)
      await flow.check() // signed in again in another tab
      expect(flow.get()).toMatchObject({ signedOut: false, error: null, screen: 'results' })
    })

    it('commit', async () => {
      const { flow } = await validatedFlow({ commit: [signedOut()] })
      await flow.commit()
      expect(flow.get()).toMatchObject({ signedOut: true, error: SIGNED_OUT_MESSAGE, working: null })
    })

    it('polling stops at the first 401', async () => {
      const { flow, calls } = await validatedFlow({ commit: [batch('committing')], get: [batch('committing'), signedOut(), batch('committed')] })
      await flow.commit()
      expect(calls.filter((c) => c === 'get')).toHaveLength(2)
      expect(flow.get()).toMatchObject({ signedOut: true, error: SIGNED_OUT_MESSAGE, working: null, batch: { status: 'committing' } })
    })

    it('undo (the caller’s toast gets the same message)', async () => {
      const { flow } = await validatedFlow({ commit: [batch('committed')], undo: [signedOut()] })
      await flow.commit()
      await expect(flow.undo()).rejects.toThrow(SIGNED_OUT_MESSAGE)
      expect(flow.get()).toMatchObject({ signedOut: true, error: SIGNED_OUT_MESSAGE, working: null })
    })
  })
})
