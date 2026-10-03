// The Import dialog's state machine (Prompt 10), outside React so it can be tested with a stub API.
//
// The batch on the server is the source of truth. Every answer the API gives (or a refresh after a refusal) goes
// through track(): the controller keeps it, and while the batch is busy (inspecting, validating, committing) it polls
// until the step is done, whichever action started it (a first dry run, a check after an undo, a commit, a retry). When a
// step settles, the screen follows the batch's status:
//
//   uploading / inspecting / failed   → upload        (the file card; Next once the file has been read)
//   mapped                            → match         (after a refused commit: results, with "Check again")
//   validated                         → results       Preview: "Import N"
//   committed                         → results       Done: counts, report, Undo while allowed, Close
//   undone                            → results       Undone: "Check again" re-runs the dry run, then Import
//
// A refusal (409: the batch isn't at that step, it changed, it's still working) reloads the batch and shows its real
// state, never a dead end.
import type { ApiImportBatch, ApiImportRow, ImportKind, ImportMapping } from '@shared/imports'
import { IMPORT_BUSY_STATUSES, IMPORT_KIND_DEFS, IMPORT_LIMITS, importContentTypeOf } from '@shared/imports'
import { ApiError } from '@/lib/api'
import { putSheet, type ImportsApi } from './api'

export type ImportScreen = 'upload' | 'match' | 'results'
/** What started the step being followed (how its outcome is shown); undefined for a refresh. */
type Intent = 'inspect' | 'validate' | 'commit' | 'undo' | undefined

export interface ImportFlowState {
  screen: ImportScreen
  batch: ApiImportBatch | null
  fileName: string | null
  mapping: ImportMapping
  /** What is running, for the button ("Checking rows"); null when idle. */
  working: string | null
  error: string | null
  rows: { items: ApiImportRow[]; total: number }
  errorsOnly: boolean
  /** The session ended (401, e.g. signed out in another tab): nothing more is sent or polled until sign-in. */
  signedOut: boolean
}

export interface ImportFlowDeps {
  api: ImportsApi
  kind: ImportKind
  /** Waits between polls (tests pass one that resolves at once). */
  wait?: (ms: number) => Promise<void>
  /** PUTs the file to the signed link (tests stub it). */
  put?: typeof putSheet
  /** After a commit or an undo: refresh the list behind the dialog. */
  onChanged?: (batch: ApiImportBatch) => void | Promise<void>
  /** After a commit: the toast (with its Undo). */
  onCommitted?: (batch: ApiImportBatch) => void
}

export const PREVIEW_LIMIT = 500
const POLL_MS = 1000
/** About 20 minutes: past the point where the server treats a step as stuck, so trying again restarts it. */
const MAX_POLLS = 1200

const initial = (): ImportFlowState => ({
  screen: 'upload',
  batch: null,
  fileName: null,
  mapping: {},
  working: null,
  error: null,
  rows: { items: [], total: 0 },
  errorsOnly: false,
  signedOut: false,
})

export const SIGNED_OUT_MESSAGE = 'Your session has ended. Sign in again to continue.'
const isSignedOut = (error: unknown) => error instanceof ApiError && error.status === 401

const busy = (b: ApiImportBatch | null) => Boolean(b && IMPORT_BUSY_STATUSES.includes(b.status))
const message = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong. Try again.')
const WORKING: Record<string, string> = { inspecting: 'Reading the file', validating: 'Checking rows', committing: 'Importing' }
/** The step a busy status belongs to: a batch picked up by a refresh is settled as that step (toast, list refresh). */
const INTENT_OF: Record<string, Intent> = { inspecting: 'inspect', validating: 'validate', committing: 'commit' }

export class ImportFlow {
  private state: ImportFlowState = initial()
  private listeners = new Set<() => void>()
  /** Bumped by reset(): a poll or answer from before it is dropped. */
  private generation = 0
  private polling = false
  private readonly wait: (ms: number) => Promise<void>

  constructor(private readonly deps: ImportFlowDeps) {
    this.wait = deps.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  }

  // ── store plumbing (useSyncExternalStore) ──
  get = (): ImportFlowState => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  private set(patch: Partial<ImportFlowState>) {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  /** Back to an empty Upload step (the dialog opening, or "remove file"). Outstanding answers are ignored. */
  reset() {
    this.generation++
    this.polling = false
    this.state = initial()
    for (const listener of this.listeners) listener()
  }

  setMapping(field: string, column: number | null) {
    this.set({ mapping: { ...this.state.mapping, [field]: column } })
  }
  goTo(screen: ImportScreen) {
    this.set({ screen, error: null })
  }

  /**
   * Shows a failure. A 401 (the session ended) is the same everywhere: one message with a way to sign in, polling stops
   * and nothing more is sent until the person signs in again. Returns true for a 401.
   */
  private fail(error: unknown, patch: Partial<ImportFlowState> = {}): boolean {
    if (isSignedOut(error)) {
      this.polling = false
      this.set({ ...patch, working: null, error: SIGNED_OUT_MESSAGE, signedOut: true })
      return true
    }
    this.set({ ...patch, working: null, error: message(error) })
    return false
  }

  /** Runs an API call that answers with the batch; a refusal reloads the batch so the dialog shows its real state. */
  private async act(label: string, intent: Intent, call: () => Promise<ApiImportBatch>): Promise<void> {
    const generation = this.generation
    this.set({ working: label, error: null, signedOut: false })
    try {
      const batch = await call()
      if (generation !== this.generation) return
      await this.track(batch, intent)
    } catch (error) {
      if (generation !== this.generation) return
      if (this.fail(error)) return
      if (error instanceof ApiError && error.status === 409) await this.refresh(message(error))
    }
  }

  /** Reloads the batch (after a refusal, or when a step seems stuck) and follows it. */
  async refresh(keepError?: string): Promise<void> {
    const batch = this.state.batch
    if (!batch) return
    const generation = this.generation
    try {
      const fresh = await this.deps.api.get(this.deps.kind, batch.id)
      if (generation !== this.generation) return
      await this.track(fresh, undefined, keepError)
    } catch (error) {
      if (generation === this.generation && !this.fail(error) && keepError) this.set({ error: keepError })
    }
  }

  /** Takes a batch from the server, polls while it is busy, then shows the screen its status calls for. */
  private async track(batch: ApiImportBatch, intent: Intent, keepError?: string): Promise<void> {
    const generation = this.generation
    this.set({ batch, working: busy(batch) ? WORKING[batch.status]! : null })
    let current = batch
    if (busy(current)) {
      if (this.polling) return // a poll is already following this batch; it will settle it
      this.polling = true
      this.pollIntent = intent ?? INTENT_OF[batch.status]
      try {
        for (let polls = 0; busy(current) && polls < MAX_POLLS; polls++) {
          await this.wait(POLL_MS)
          if (generation !== this.generation) return
          current = await this.deps.api.get(this.deps.kind, current.id)
          if (generation !== this.generation) return
          this.set({ batch: current })
        }
      } catch (error) {
        if (generation === this.generation) this.fail(error)
        return
      } finally {
        if (generation === this.generation) this.polling = false
      }
      if (busy(current)) {
        this.set({ working: null, error: 'This is taking longer than usual. Try again in a few minutes.' })
        return
      }
    }
    await this.settle(current, intent ?? this.pollIntent, keepError)
  }

  /** The intent of the step the running poll follows (a refresh during it settles nothing itself). */
  private pollIntent: Intent = undefined

  private async settle(batch: ApiImportBatch, intent: Intent, keepError?: string) {
    const problem = keepError ?? batch.problem ?? null
    this.set({ batch, working: null })
    switch (batch.status) {
      case 'failed':
        this.set({ screen: 'upload', error: batch.problem ?? 'The file couldn’t be read.' })
        return
      case 'mapped':
        // Just read: Upload shows the file and Next moves on. A dry run that failed: Match columns with the reason.
        // A refused commit (records changed since the check): the results, whose button checks again.
        if (intent === 'inspect') this.set({ mapping: batch.mapping ?? {}, error: keepError ?? null })
        else if (intent === 'commit') this.set({ screen: 'results', error: problem })
        else if (intent === 'validate') this.set({ screen: 'match', error: problem })
        else this.set({ screen: this.state.screen === 'upload' ? 'upload' : 'match', error: problem })
        return
      case 'validated':
        await this.loadRows(batch, false)
        this.set({ screen: 'results', mapping: batch.mapping ?? this.state.mapping, error: problem })
        return
      case 'committed':
        // A refusal that lands here ("already committed") isn't a problem worth showing in red.
        this.set({ screen: 'results', error: null })
        if (intent === 'commit') {
          await this.deps.onChanged?.(batch)
          this.deps.onCommitted?.(batch)
        }
        return
      case 'undone':
        this.set({ screen: 'results', error: null })
        return
      default:
        this.set({ error: problem })
    }
  }

  async loadRows(batch: ApiImportBatch, errorsOnly: boolean) {
    const generation = this.generation
    try {
      const rows = await this.deps.api.rows(this.deps.kind, batch.id, { filter: errorsOnly ? 'errors' : 'all', limit: PREVIEW_LIMIT })
      if (generation === this.generation) this.set({ rows, errorsOnly })
    } catch (error) {
      if (generation === this.generation) this.fail(error)
    }
  }

  /** A step is running on the server but nothing here is following it (a poll gave up, or an error): follow it again. */
  get stalled(): boolean {
    return busy(this.state.batch) && !this.state.working && !this.state.signedOut
  }

  // ── actions ──

  /** Describes the file, PUTs it, says it's up; the server reads it (a job for large files). */
  async upload(file: File): Promise<void> {
    if (this.state.working) return
    const contentType = importContentTypeOf(file.name)
    if (!contentType) {
      return this.set({ error: /\.xls$/i.test(file.name) ? 'Old Excel files (.xls) can’t be read. Save it as .xlsx or CSV.' : 'Choose a .xlsx or .csv file.' })
    }
    if (file.size === 0) return this.set({ error: 'The file is empty.' })
    if (file.size > IMPORT_LIMITS.maxBytes) return this.set({ error: 'The file is larger than 5 MB. Split it into smaller files.' })
    const generation = this.generation
    this.set({ fileName: file.name, working: 'Uploading', error: null, batch: null, signedOut: false })
    try {
      const ticket = await this.deps.api.create(this.deps.kind, { fileName: file.name, contentType, sizeBytes: file.size })
      if (generation !== this.generation) return
      this.set({ batch: ticket.batch })
      await (this.deps.put ?? putSheet)(ticket, file)
      if (generation !== this.generation) return
      await this.track(await this.deps.api.uploaded(this.deps.kind, ticket.batch.id), 'inspect')
    } catch (error) {
      if (generation !== this.generation) return
      this.fail(error, { fileName: null, batch: null })
    }
  }

  /** The dry run with the current mapping (first time, after Back, after an undo, or after a refused commit). */
  check(): Promise<void> {
    const batch = this.state.batch
    if (!batch || this.state.working) return Promise.resolve()
    const full = Object.fromEntries(IMPORT_KIND_DEFS[this.deps.kind].fields.map((f) => [f.key, this.state.mapping[f.key] ?? null]))
    this.set({ rows: { items: [], total: 0 }, errorsOnly: false })
    return this.act('Checking rows', 'validate', () => this.deps.api.validate(this.deps.kind, batch.id, full))
  }

  commit(): Promise<void> {
    const batch = this.state.batch
    if (!batch || this.state.working) return Promise.resolve()
    return this.act('Importing', 'commit', () => this.deps.api.commit(this.deps.kind, batch.id))
  }

  /**
   * Undoes a committed batch: the dialog's own (Done screen) or another (the toast's Undo, the last import). The open
   * dialog follows if it shows that batch. Throws the API's refusal for the caller's toast.
   */
  undo(target: ApiImportBatch = this.state.batch!): Promise<ApiImportBatch> {
    // A second click (the toast's Undo and the dialog's together) shares the first request.
    let pending = this.undoing.get(target.id)
    if (!pending) {
      pending = this.runUndo(target).finally(() => this.undoing.delete(target.id))
      this.undoing.set(target.id, pending)
    }
    return pending
  }

  private undoing = new Map<string, Promise<ApiImportBatch>>()

  private async runUndo(target: ApiImportBatch): Promise<ApiImportBatch> {
    const mine = this.state.batch?.id === target.id
    const generation = this.generation
    if (mine) this.set({ working: 'Undoing', error: null, signedOut: false })
    try {
      const undone = await this.deps.api.undo(this.deps.kind, target.id)
      await this.deps.onChanged?.(undone)
      if (mine && generation === this.generation) await this.track(undone, 'undo')
      return undone
    } catch (error) {
      if (mine && generation === this.generation) {
        if (!this.fail(error) && error instanceof ApiError && error.status === 409) await this.refresh(message(error))
      }
      throw isSignedOut(error) ? new Error(SIGNED_OUT_MESSAGE) : error
    }
  }
}
