import { useEffect, useMemo, useState } from 'react'
import { isChildPurpose, type ConsentPurpose, type MyPrivacy } from '@shared/privacy'
import { currentNotice, noticeLanguage } from '@shared/privacy-notice'
import { useLang, useT } from '@/i18n'
import { ApiError, newIdempotencyKey } from '@/lib/api'
import { privacyApi } from '@/lib/privacyApi'
import { useIsRealParent, useMyPrivacy, useSetMyPrivacy } from '@/data/privacy'
import { Dialog, toast } from '@/components/app'
import { Button } from '@/components/ui/button'

type Choice = 'yes' | 'no'

/** One question: the purpose's wording from the notice, and a yes / no pair that says which is chosen in words. */
function Question({
  id,
  label,
  body,
  value,
  onChange,
  missing,
}: {
  id: string
  label: string
  body: string
  value: Choice | undefined
  onChange: (next: Choice) => void
  missing: boolean
}) {
  const t = useT('privacy')
  return (
    <fieldset className="rounded-card border border-line p-3" aria-describedby={`${id}-body`}>
      <legend className="px-1 text-sm font-bold text-ink">{label}</legend>
      <p id={`${id}-body`} className="text-sm text-ink2">
        {body}
      </p>
      <div className="mt-2 flex flex-wrap gap-2" role="radiogroup" aria-label={label}>
        {(['yes', 'no'] as const).map((choice) => (
          <Button
            key={choice}
            type="button"
            size="sm"
            role="radio"
            aria-checked={value === choice}
            variant={value === choice ? 'default' : 'outline'}
            onClick={() => onChange(choice)}
          >
            {/* The chosen answer is marked in text too, not by colour alone. */}
            {value === choice ? '✓ ' : ''}
            {choice === 'yes' ? t('gate.yes') : t('gate.no')}
          </Button>
        ))}
      </div>
      {missing && <p className="mt-1.5 text-xs font-medium text-bad">{t('gate.choose')}</p>}
    </fieldset>
  )
}

/** The questions still to answer: `purpose` alone for the parent's own channels, with a child for the rest. */
function pendingQuestions(me: MyPrivacy): { key: string; purpose: ConsentPurpose; studentId?: string; child?: string }[] {
  const version = me.notice.version
  const open = (s: { decision: unknown; noticeVersion: string | null } | undefined) =>
    !s || s.decision === null || s.noticeVersion !== version
  const out: { key: string; purpose: ConsentPurpose; studentId?: string; child?: string }[] = []
  for (const child of me.children) {
    for (const purpose of me.purposes.filter(isChildPurpose)) {
      if (open(child.consents[purpose])) out.push({ key: `${purpose}:${child.studentId}`, purpose, studentId: child.studentId, child: child.name })
    }
  }
  for (const purpose of me.purposes.filter((p) => !isChildPurpose(p))) {
    if (open(me.mine[purpose])) out.push({ key: purpose, purpose })
  }
  return out
}

/**
 * Prompt 35 (CMP-1): the first thing a parent sees after signing in, until every optional use has an answer under
 * the current notice. The notice is shown in the parent's language with its "draft" label; each use is a separate
 * yes or no, none is pre-selected, and "no" is as easy as "yes". It can't be dismissed, but saying no to everything
 * is a complete answer: nothing else in the app depends on a yes.
 */
export function ConsentGate() {
  const t = useT('privacy')
  const lang = useLang()
  const real = useIsRealParent()
  const { data: me } = useMyPrivacy()
  const setMe = useSetMyPrivacy()
  const [choices, setChoices] = useState<Record<string, Choice>>({})
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  // A save that failed (the school is read-only for now, the network is down) must not lock the parent out of the
  // app: "no answer" already means no, so the questions can wait until the next visit.
  const [failed, setFailed] = useState(false)
  const [later, setLater] = useState(false)
  const [key, setKey] = useState(() => newIdempotencyKey())
  const questions = useMemo(() => (me ? pendingQuestions(me) : []), [me])
  const text = currentNotice().text[noticeLanguage(lang)]

  // A fresh set of questions (another child added, a new notice) starts unanswered.
  useEffect(() => {
    setChoices({})
    setTried(false)
  }, [me?.notice.version, questions.length])

  if (!real || !me || !me.pending || questions.length === 0 || later) return null

  const save = async () => {
    setTried(true)
    if (questions.some((q) => !choices[q.key])) return
    setBusy(true)
    try {
      const next = await privacyApi.answer(
        {
          noticeVersion: me.notice.version,
          language: noticeLanguage(lang),
          answers: questions.map((q) => ({
            purpose: q.purpose,
            ...(q.studentId ? { studentId: q.studentId } : {}),
            granted: choices[q.key] === 'yes',
          })),
        },
        key,
      )
      setMe(next)
      setKey(newIdempotencyKey())
      toast.success(t('gate.saved'))
    } catch (e) {
      setFailed(true)
      toast.error(e instanceof ApiError && e.status === 409 ? t('gate.changed') : t('gate.failed'))
    } finally {
      setBusy(false)
    }
  }

  const children = [...new Set(questions.filter((q) => q.child).map((q) => q.studentId!))]
  const mine = questions.filter((q) => !q.studentId)

  return (
    <Dialog
      open
      // Not dismissable: the answers are the way forward (and "no" to everything is one).
      onOpenChange={() => undefined}
      size="lg"
      title={t('gate.title')}
      description={text.title}
      footer={
        <>
          {failed && (
            <Button variant="outline" onClick={() => setLater(true)}>
              {t('gate.later')}
            </Button>
          )}
          <Button onClick={save} disabled={busy}>
            {t('gate.save')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {me.notice.status === 'draft' && (
          <p className="rounded-control border border-warn bg-paper2 px-3 py-2 text-xs font-bold text-ink">{text.draftLabel}</p>
        )}
        <p className="text-sm text-ink2">{text.intro}</p>
        <p className="text-sm text-ink2">{text.always}</p>
        <h3 className="text-sm font-bold text-ink">{text.optionalHeading}</h3>
        {children.map((studentId) => {
          const forChild = questions.filter((q) => q.studentId === studentId)
          return (
            <section key={studentId} className="space-y-2">
              <h4 className="text-xs font-bold tracking-wide text-ink3 uppercase">{t('gate.child', { name: forChild[0]!.child! })}</h4>
              {forChild.map((q) => (
                <Question
                  key={q.key}
                  id={`consent-${q.key}`}
                  label={text.purposes[q.purpose].label}
                  body={text.purposes[q.purpose].body}
                  value={choices[q.key]}
                  onChange={(v) => setChoices((c) => ({ ...c, [q.key]: v }))}
                  missing={tried && !choices[q.key]}
                />
              ))}
            </section>
          )
        })}
        {mine.length > 0 && (
          <section className="space-y-2">
            <h4 className="text-xs font-bold tracking-wide text-ink3 uppercase">{t('gate.you')}</h4>
            {mine.map((q) => (
              <Question
                key={q.key}
                id={`consent-${q.key}`}
                label={text.purposes[q.purpose].label}
                body={text.purposes[q.purpose].body}
                value={choices[q.key]}
                onChange={(v) => setChoices((c) => ({ ...c, [q.key]: v }))}
                missing={tried && !choices[q.key]}
              />
            ))}
          </section>
        )}
        <p className="text-sm text-ink2">{text.rights}</p>
        <p className="text-sm text-ink2">{text.withdraw}</p>
      </div>
    </Dialog>
  )
}
