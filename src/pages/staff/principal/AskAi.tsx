import { useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowRight, Mic, RotateCcw, Send, Sparkles } from 'lucide-react'
import { cn } from '@/lib/utils'
import { MODULES } from '@/lib/design'
import { formatDateTime } from '@/lib/format'
import { TODAY_ISO } from '@/mock'
import { askCopilot, COPILOT_SUGGESTIONS, type CopilotAnswer, type CopilotTable } from '@/mock/copilot'
import { useDataStore, useSession } from '@/store'
import { useExamsLoader } from '@/data/exams/loaders'
import { LANGUAGES, translate, useT } from '@/i18n'
import { DataTable, SectionCard, toast, type Column } from '@/components/app'
import { Button } from '@/components/ui/button'
import PlaceholderPage from '@/pages/PlaceholderPage'

/** How long the typing dots show before an answer. */
const TYPING_MS = 800

/**
 * /staff/ask (?q= asks on arrival): the mocked School Copilot for the principal. The chat chrome follows the app
 * language; the answers and suggested questions come from src/mock/copilot.ts (keyword matching) and stay in English.
 */
export default function AskAi() {
  const role = useSession((s) => s.currentRole)
  return role === 'principal' ? <AskPage /> : <PlaceholderPage />
}

function AskPage() {
  // Prompt 26: in a signed-in session the exams list is the API's (the demo school's answers compare its exams).
  useExamsLoader()
  const t = useT('principal')
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const questions = useDataStore((s) => s.copilotQuestions)
  const addQuestion = useDataStore((s) => s.askCopilotQuestion)
  const clearQuestions = useDataStore((s) => s.clearCopilotQuestions)
  const [draft, setDraft] = useState('')
  const [typingId, setTypingId] = useState<string | null>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const handledQuery = useRef<string | null>(null)

  function send(text: string) {
    const question = text.trim()
    if (!question) return
    const created = addQuestion(question)
    setTypingId(created.id)
    setDraft('')
  }

  // The typing dots show for 800 ms before each answer.
  useEffect(() => {
    if (!typingId) return
    const timer = window.setTimeout(() => setTypingId(null), TYPING_MS)
    return () => window.clearTimeout(timer)
  }, [typingId])

  // ?q= from Principal Today: ask it once on arrival, then drop it from the URL.
  useEffect(() => {
    const q = params.get('q')
    if (!q || handledQuery.current === q) return
    handledQuery.current = q
    send(q)
    setParams(
      (prev) => {
        const p = new URLSearchParams(prev)
        p.delete('q')
        return p
      },
      { replace: true },
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params])

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' })
  }, [questions.length, typingId])

  // Newest first, each question once.
  const recent = [...new Map([...questions].reverse().map((x) => [x.text.toLowerCase(), x])).values()].slice(0, 8)

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
      <section aria-label={t('ask.chatLabel')} className="mx-auto flex h-[calc(100vh-116px)] w-full max-w-[880px] min-w-0 flex-col">
        <header className="flex items-start justify-between gap-3 pb-4">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
              <Sparkles className={cn('size-6', MODULES.ai.iconText)} aria-hidden />
              <span className="text-ai">{t('ask.title')}</span>
            </h1>
            <p className="mt-1 text-sm text-ink3">{t('ask.subtitle')}</p>
            {/* The mocked answers and suggestions are English content, so say so rather than half-translate them. */}
            {t.lang !== 'en' && <p className="mt-1 text-xs text-ink3">{t('ask.englishNote')}</p>}
          </div>
          {questions.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                clearQuestions()
                setTypingId(null)
                toast.info(t('ask.newChatStarted'), { description: t('ask.newChatDesc') })
              }}
            >
              <RotateCcw />
              {t('ask.newChat')}
            </Button>
          )}
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto rounded-card border border-line bg-paper" aria-live="polite">
          {questions.length === 0 ? (
            <Welcome onAsk={send} />
          ) : (
            <ol className="flex flex-col gap-6 p-5" aria-label={t('ask.conversation')}>
              {questions.map((item) => (
                <li key={item.id} className="flex flex-col gap-3" data-question-id={item.id}>
                  <div className="ml-auto max-w-[80%] rounded-card rounded-br-sm bg-role-tint px-4 py-2.5">
                    <p className="text-sm text-ink">{item.text}</p>
                    <p className="mt-0.5 text-right text-[11px] text-ink3">{formatDateTime(item.at, TODAY_ISO)}</p>
                  </div>
                  {typingId === item.id ? <Typing /> : <AnswerCard answer={askCopilot(item.text)} onAsk={send} onOpen={(to) => navigate(to)} />}
                </li>
              ))}
            </ol>
          )}
          <div ref={endRef} />
        </div>

        <Composer draft={draft} onDraftChange={setDraft} onSend={() => send(draft)} />
      </section>

      <aside className="flex min-w-0 flex-col gap-4">
        <SectionCard title={t('ask.recent')} aside={recent.length ? String(recent.length) : undefined}>
          {recent.length ? (
            <ul className="divide-y divide-line">
              {recent.map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => send(r.text)} className="w-full cursor-pointer px-4 py-2.5 text-left hover:bg-paper2">
                    <span className="block text-sm text-ink2">{r.text}</span>
                    <span className="block text-[11px] text-ink3">{formatDateTime(r.at, TODAY_ISO)}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-4 py-3 text-sm text-ink3">{t('ask.recentEmpty')}</p>
          )}
        </SectionCard>
        <SectionCard title={t('ask.suggested')}>
          <ul className="flex flex-col gap-2 p-3">
            {COPILOT_SUGGESTIONS.map((s) => (
              <li key={s}>
                <button
                  type="button"
                  onClick={() => send(s)}
                  className="w-full cursor-pointer rounded-control border border-line px-3 py-2 text-left text-sm text-ink2 hover:border-brand/40 hover:text-ink"
                >
                  {s}
                </button>
              </li>
            ))}
          </ul>
        </SectionCard>
      </aside>
    </div>
  )
}

function AiAvatar() {
  return (
    <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-ai text-white" aria-hidden>
      <Sparkles className="size-4" />
    </span>
  )
}

function Welcome({ onAsk }: { onAsk: (q: string) => void }) {
  const t = useT('principal')
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 px-6 py-10 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-ai text-white" aria-hidden>
        <Sparkles className="size-6" />
      </span>
      <div>
        <h2 className="text-base font-bold text-ink">{t('ask.welcomeTitle')}</h2>
        <p className="mt-1 text-sm text-ink3">{t('ask.welcomeDesc')}</p>
      </div>
      <SuggestionChips questions={COPILOT_SUGGESTIONS} onAsk={onAsk} centered />
    </div>
  )
}

function SuggestionChips({ questions, onAsk, centered }: { questions: string[]; onAsk: (q: string) => void; centered?: boolean }) {
  return (
    <div className={cn('flex flex-wrap gap-2', centered && 'justify-center')}>
      {questions.map((s) => (
        <button
          key={s}
          type="button"
          onClick={() => onAsk(s)}
          className="cursor-pointer rounded-full border border-line bg-paper px-3 py-1.5 text-sm text-ink2 hover:border-brand/40 hover:text-ink"
        >
          {s}
        </button>
      ))}
    </div>
  )
}

function Typing() {
  const t = useT('principal')
  return (
    <div className="flex items-center gap-3" role="status" aria-label={t('ask.typing')}>
      <AiAvatar />
      <span className="flex items-center gap-1 rounded-card rounded-tl-sm border border-line bg-paper px-4 py-3.5">
        {[0, 1, 2].map((i) => (
          <span key={i} className="size-2 animate-bounce rounded-full bg-ink3/60" style={{ animationDelay: `${i * 150}ms` }} />
        ))}
      </span>
    </div>
  )
}

/** One Copilot answer. Its text, table, link label and sources line are mock content from askCopilot (English). */
function AnswerCard({ answer, onAsk, onOpen }: { answer: CopilotAnswer; onAsk: (q: string) => void; onOpen: (to: string) => void }) {
  return (
    <div className="flex gap-3" data-answer-kind={answer.kind}>
      <AiAvatar />
      <div className="min-w-0 flex-1 rounded-card rounded-tl-sm border border-line bg-paper px-4 py-3">
        <p className="text-sm leading-relaxed text-ink">{answer.text}</p>
        {answer.bars && <BarList bars={answer.bars} />}
        {answer.table && <AnswerTable table={answer.table} />}
        {answer.details && <p className="mt-3 text-sm leading-relaxed text-ink2">{answer.details.join(' ')}</p>}
        {answer.suggestions && (
          <div className="mt-3">
            <SuggestionChips questions={answer.suggestions} onAsk={onAsk} />
          </div>
        )}
        {answer.link && (
          <Button variant="outline" size="sm" className="mt-3" onClick={() => onOpen(answer.link!.to)}>
            {answer.link.label}
            <ArrowRight />
          </Button>
        )}
        <p className="mt-3 text-xs text-ink3" data-testid="sources">
          {answer.sourcesLine}
        </p>
      </div>
    </div>
  )
}

/** A horizontal bar list in Finance green (fees answers). */
function BarList({ bars }: { bars: NonNullable<CopilotAnswer['bars']> }) {
  const t = useT('principal')
  const max = Math.max(1, ...bars.map((b) => b.value))
  return (
    <ul className="mt-3 flex flex-col gap-2" aria-label={t('ask.amountByClass')}>
      {bars.map((b) => (
        <li key={b.label} className="grid grid-cols-[48px_minmax(0,1fr)_96px] items-center gap-3 text-sm">
          <span className="font-semibold text-ink2">{b.label}</span>
          <span className="h-2.5 overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset" aria-hidden>
            <span className="block h-full rounded-full bg-fin" style={{ width: `${(b.value / max) * 100}%` }} />
          </span>
          <span className="text-right font-semibold text-ink tabular-nums">{b.display}</span>
        </li>
      ))}
    </ul>
  )
}

type Row = CopilotTable['rows'][number]

function AnswerTable({ table }: { table: CopilotTable }) {
  const t = useT('principal')
  const columns: Column<Row>[] = table.columns.map((c) => ({
    id: c.id,
    header: c.header,
    align: c.align,
    sortable: true,
    accessor: (r) => r.sort?.[c.id] ?? r.cells[c.id],
    cell: (r) => <span className={cn(c.align === 'right' && 'tabular-nums', c === table.columns[0] ? 'font-semibold text-ink' : 'text-ink2')}>{r.cells[c.id]}</span>,
  }))
  return (
    <DataTable
      className="mt-3"
      label={t('ask.answerTable')}
      data={table.rows}
      columns={columns}
      getRowId={(r) => r.id}
      controls={false}
      pagination={table.rows.length > 8}
      pageSize={8}
      maxHeight="none"
      defaultDensity="dense"
    />
  )
}

function Composer({ draft, onDraftChange, onSend }: { draft: string; onDraftChange: (v: string) => void; onSend: () => void }) {
  const t = useT('principal')
  const language = useSession((s) => s.language)
  const setLanguage = useSession((s) => s.setLanguage)
  return (
    <form
      className="mt-3 flex items-center gap-2 rounded-card border border-line bg-paper p-2 focus-within:border-role"
      onSubmit={(e) => {
        e.preventDefault()
        onSend()
      }}
    >
      <input
        aria-label={t('ask.inputLabel')}
        value={draft}
        onChange={(e) => onDraftChange(e.target.value)}
        placeholder={t('ask.placeholder')}
        className="h-10 min-w-0 flex-1 bg-transparent px-2 text-sm text-ink placeholder:text-ink3 focus-visible:outline-none"
      />
      <Button type="button" variant="ghost" size="icon-sm" aria-label={t('ask.voice')} onClick={() => toast.info(t('ask.voiceSoon'), { description: t('ask.voiceSoonDesc') })}>
        <Mic />
      </Button>
      {/* Sets the one app language (as the user menu does); answers stay in English for now. */}
      <div role="radiogroup" aria-label={t('ask.answerLanguage')} className="inline-flex shrink-0 rounded-control border border-line bg-paper p-0.5">
        {LANGUAGES.map((l) => (
          <button
            key={l.value}
            type="button"
            role="radio"
            aria-checked={language === l.value}
            aria-label={l.name}
            onClick={() => {
              setLanguage(l.value)
              // Worded in the language just chosen, since the whole screen switches with it.
              if (l.value !== 'en') {
                toast.info(translate('principal', 'ask.langSoon', { language: l.name }, l.value), { description: translate('principal', 'ask.langSoonDesc', undefined, l.value) })
              }
            }}
            className={cn('h-7 min-w-8 cursor-pointer rounded-[6px] px-2 text-xs font-bold', language === l.value ? 'bg-role-tint text-role' : 'text-ink3 hover:bg-paper2')}
          >
            {l.short}
          </button>
        ))}
      </div>
      <Button type="submit" size="sm" disabled={!draft.trim()} className="shrink-0">
        <Send />
        {t('ask.send')}
      </Button>
    </form>
  )
}
