import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { LoaderCircle, Sparkles, Undo2 } from 'lucide-react'
import { MAX_DRAFT_PROMPT, MIN_DRAFT_PROMPT, type DraftLanguage, type DraftSource, type DraftTone } from '@shared/circular-draft'
import { MAX_CIRCULAR_BODY, MAX_CIRCULAR_TITLE } from '@shared/circulars'
import { useDraftCircular } from '@/data/comms/draft'
import { actionErrorMessage } from '@/data/people/actions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { LANGS } from './commsUi'

interface Draft {
  title: string
  body: string
}

interface Props {
  writer: DraftSource
  languages: DraftLanguage[]
  /** The audience as Compose shows it. */
  audience: string
  current: Draft
  onDraft: (draft: Draft) => void
}

const EXAMPLES = ['Holiday today because of rain', 'Remind parents about fees', 'Parent-teacher meeting tomorrow']
const CHANGES: { tone: DraftTone; label: string }[] = [
  { tone: 'shorter', label: 'Shorter' },
  { tone: 'formal', label: 'More formal' },
  { tone: 'friendly', label: 'Friendlier' },
]

/** The box above a new circular: say what it is about and the title and message are written into the form. Never sends. */
export function WriteWithAi({ writer, languages, audience, current, onDraft }: Props) {
  const draftCircular = useDraftCircular()
  const [prompt, setPrompt] = useState('')
  const [language, setLanguage] = useState<DraftLanguage>('en')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  /** What was asked for last and what the form held before it. */
  const [written, setWritten] = useState<{ prompt: string; before: Draft } | null>(null)
  // Only the newest request may fill the form.
  const latest = useRef(0)
  // A circular sent meanwhile starts a new form: a late draft must not land in it.
  useEffect(() => {
    const requests = latest
    return () => {
      requests.current++
    }
  }, [])
  const currentRef = useRef(current)
  currentRef.current = current

  async function write(ask: string, tone: DraftTone = 'standard', change = false) {
    const request = ask.trim()
    if (request.length < MIN_DRAFT_PROMPT) {
      setError('Say what the message is about, e.g. "Holiday today because of rain".')
      return
    }
    const id = ++latest.current
    setBusy(true)
    setError('')
    try {
      const before = { title: currentRef.current.title.slice(0, MAX_CIRCULAR_TITLE), body: currentRef.current.body.slice(0, MAX_CIRCULAR_BODY) }
      const draft = await draftCircular({ prompt: request, tone, language, audience: audience || undefined, ...(change ? { current: before } : {}) })
      if (id !== latest.current) return
      setWritten({ prompt: request, before: currentRef.current })
      onDraft({ title: draft.title, body: draft.body })
    } catch (e) {
      if (id === latest.current) setError(actionErrorMessage(e))
    } finally {
      if (id === latest.current) setBusy(false)
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    if (!busy) void write(prompt)
  }

  return (
    <section aria-label="Write with AI" className="rounded-card bg-ai p-[2px]">
      <div className="rounded-[10px] bg-paper p-4">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <span className="flex size-7 items-center justify-center rounded-full bg-ai text-white" aria-hidden>
            <Sparkles className="size-4" />
          </span>
          <h3 className="text-sm font-bold text-ink">Write with AI</h3>
          <span className="text-xs text-ink3">{writer === 'sample' ? 'Demo: sample wording, no AI connected' : 'Leave out names and phone numbers · check the facts before you send'}</span>
        </div>
        <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
          <Input
            value={prompt}
            maxLength={MAX_DRAFT_PROMPT}
            onChange={(e) => setPrompt(e.target.value)}
            aria-label="What should the message say?"
            aria-invalid={Boolean(error) || undefined}
            aria-describedby={error ? 'ai-error' : undefined}
            placeholder="e.g. Write a holiday today because of rain"
            className="min-w-56 flex-1"
          />
          {writer === 'ai' && languages.length > 1 && (
            <Select value={language} onValueChange={(v) => setLanguage(v as DraftLanguage)}>
              <SelectTrigger aria-label="Write in" className="w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LANGS.filter((l) => languages.includes(l.id)).map((l) => (
                  <SelectItem key={l.id} value={l.id}>
                    {l.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Button type="submit" disabled={busy}>
            {busy ? <LoaderCircle className="animate-spin" /> : <Sparkles />}
            {busy ? 'Writing…' : 'Write message'}
          </Button>
        </form>
        <div className="mt-2 flex flex-wrap items-center gap-1.5" aria-live="polite">
          {error ? (
            <p id="ai-error" className="text-xs font-medium text-bad">
              {error}
            </p>
          ) : written ? (
            <>
              <span className="text-xs text-ink3">Written below.</span>
              {CHANGES.map((c) => (
                <Chip key={c.tone} disabled={busy} onClick={() => void write(written.prompt, c.tone, true)}>
                  {c.label}
                </Chip>
              ))}
              <Chip
                disabled={busy}
                onClick={() => {
                  onDraft(written.before)
                  setWritten(null)
                }}
              >
                <Undo2 className="size-3" aria-hidden />
                Undo
              </Chip>
            </>
          ) : (
            <>
              <span className="text-xs text-ink3">Try:</span>
              {EXAMPLES.map((x) => (
                <Chip
                  key={x}
                  disabled={busy}
                  onClick={() => {
                    setPrompt(x)
                    void write(x)
                  }}
                >
                  {x}
                </Chip>
              ))}
            </>
          )}
        </div>
      </div>
    </section>
  )
}

function Chip({ disabled, onClick, children }: { disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-full bg-paper2 px-2.5 text-xs font-semibold text-ink2 ring-1 ring-line ring-inset hover:text-ink disabled:cursor-not-allowed disabled:opacity-60"
    >
      {children}
    </button>
  )
}
