import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, Bell, RefreshCw } from 'lucide-react'
import { formatDate, parseISODate } from '@/lib/format'
import type { ChapterEditBody } from '@shared/learning'
import { getSchoolSyllabus, getSyllabusPlan, getSyllabusProgress, isStaleSyllabus, learningToday, sectionLabel, subjectShort, type Chapter, type SyllabusPlan } from '@/mock'
import { useLiveData } from '@/store'
import { useLearningActions } from '@/data/learning/actions'
import { actionErrorMessage } from '@/data/people/actions'
import { PlansGate } from './AdminAcademics'
import { ConfirmDialog, DataTable, EmptyState, PageHeader, StatusPill, toast, type Column, ViewOnlyNote } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { CHAPTER_STATUS, isOverdue, statusFor } from '@/pages/staff/class/syllabus'
import { gapStatus } from '@/pages/staff/class/syllabus'
import { AdminOnly, agoText, Facts, spreadDates, teacherName } from './academicsUi'

/** /admin/academics/:planId: one plan's chapters, editable by the exam cell. Snapshot rows (no chapter plan) show their figures. */
export default function SyllabusPlanPage() {
  return (
    <AdminOnly>
      <PlansGate>
        <PlanPage />
      </PlansGate>
    </AdminOnly>
  )
}

function PlanPage() {
  useLiveData()
  const { planId = '' } = useParams()
  const navigate = useNavigate()
  const [recalcOpen, setRecalcOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const { editChapter, recalculateExpected, nudgeTeacher } = useLearningActions()
  const row = getSchoolSyllabus().find((r) => r.id === planId)
  const plan = getSyllabusPlan(planId)
  const TODAY_ISO = learningToday()

  if (!row) {
    return (
      <>
        <PageHeader title="Plan not found" back={{ to: '/admin/academics', label: 'Academics' }} />
        <EmptyState
          module="aca"
          title="This syllabus plan isn't on School OS"
          description="The link may be wrong. Find the class and subject in the list."
          action={{ label: 'Back to academics', onClick: () => navigate('/admin/academics') }}
        />
      </>
    )
  }

  const label = `${sectionLabel(row.sectionId)} ${subjectShort(row.subjectId)}`
  const teacher = teacherName(row.teacherId)
  const g = gapStatus(row.actualPct, row.expectedPct)
  async function nudge() {
    if (busy) return
    setBusy(true)
    try {
      const result = await nudgeTeacher(row!.id)
      if (result && !result.notified) {
        toast.info(result.reason === 'no_account' ? `${teacher} hasn't signed in yet, so there's nobody to notify` : `${teacher} was already nudged about ${label} today`)
      } else toast.success('Teacher nudged', { description: `${teacher} · ${label} · ${g.label}` })
    } catch (error) {
      toast.error("The teacher wasn't nudged", { description: actionErrorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  async function recalculate(p: SyllabusPlan) {
    setBusy(true)
    try {
      const expected = await recalculateExpected(p.id, replan(p, lastEnd, TODAY_ISO))
      toast.success('Expected recalculated', { description: `${label} · ${row!.expectedPct}% → ${expected}%` })
    } catch (error) {
      toast.error("Expected wasn't recalculated", { description: actionErrorMessage(error) })
    } finally {
      setBusy(false)
    }
  }

  async function edit(p: SyllabusPlan, next: Chapter, patch: ChapterEditBody) {
    try {
      await editChapter(p.id, next, patch)
    } catch (error) {
      toast.error("The chapter wasn't saved", { description: actionErrorMessage(error) })
    }
  }

  // Recalculate expected: spread the unfinished chapters evenly from today to the plan's last target date.
  const unfinished = plan?.chapters.filter((c) => c.status !== 'completed') ?? []
  const lastEnd = plan?.chapters.reduce((m, c) => (c.targetEnd > m ? c.targetEnd : m), TODAY_ISO) ?? TODAY_ISO
  const replanned = plan ? replan(plan, lastEnd, TODAY_ISO) : []
  const after = plan ? getSyllabusProgress({ ...plan, chapters: replanned }).expectedPct : row.expectedPct

  return (
    <>
      <Link to="/admin/academics" className="mb-3 inline-flex items-center gap-1 rounded-sm text-sm font-medium text-ink3 hover:text-ink">
        <ArrowLeft className="size-4" aria-hidden />
        Academics
      </Link>

      <ViewOnlyNote action="academics.syllabus.plan" what="this plan" />
      <section aria-label="Syllabus plan" className="mb-6 flex flex-wrap items-center gap-5 rounded-card bg-aca-tint px-6 py-5 ring-1 ring-aca/20 ring-inset">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-ink">{label}</h1>
            <StatusPill variant={g.variant}>{g.label}</StatusPill>
            {isStaleSyllabus(row) && <StatusPill variant="warn">Not updated this week</StatusPill>}
          </div>
          <Facts
            items={[
              ['Teacher', teacher],
              ['Chapters', plan ? `${plan.chapters.filter((c) => c.status === 'completed').length} of ${plan.chapters.length} completed` : '—'],
              ['Expected', `${row.expectedPct}%`],
              ['Actual', `${row.actualPct}%`],
              ['Last update', row.lastUpdated ? `${formatDate(parseISODate(row.lastUpdated))} · ${agoText(row.lastUpdated)}` : 'Never'],
            ]}
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" className="bg-paper" onClick={() => void nudge()} disabled={busy}>
            <Bell />
            Nudge teacher
          </Button>
          {plan && (
            <Button onClick={() => setRecalcOpen(true)} disabled={!unfinished.length || busy} title={unfinished.length ? undefined : 'Every chapter is complete'}>
              <RefreshCw />
              Recalculate expected
            </Button>
          )}
        </div>
      </section>

      {plan ? (
        <ChapterEditor plan={plan} label={label} onEdit={(next, patch) => void edit(plan, next, patch)} />
      ) : (
        <EmptyState
          module="aca"
          title="No chapter plan on School OS for this class"
          description={`${label} is tracked from ${teacher}'s weekly update: ${row.actualPct}% done against ${row.expectedPct}% expected. Chapter plans are kept for the classes that plan their syllabus on School OS.`}
          action={{ label: 'Nudge teacher', onClick: () => void nudge(), icon: Bell }}
        />
      )}

      {plan && (
        <ConfirmDialog
          open={recalcOpen}
          onOpenChange={setRecalcOpen}
          title="Recalculate expected progress?"
          description={`Spreads the ${unfinished.length} unfinished ${unfinished.length === 1 ? 'chapter' : 'chapters'} evenly from today to ${formatDate(parseISODate(lastEnd))}, the plan's last target date. Completed chapters keep their dates. Expected goes from ${row.expectedPct}% to ${after}%.`}
          confirmLabel="Recalculate"
          onConfirm={() => void recalculate(plan)}
        />
      )}
    </>
  )
}

/** The plan with its unfinished chapters spread evenly from today to `lastEnd`. */
function replan(plan: SyllabusPlan, lastEnd: string, today: string): Chapter[] {
  const open = plan.chapters.filter((c) => c.status !== 'completed')
  const ranges = spreadDates(today, lastEnd, open.length)
  let i = 0
  return plan.chapters.map((c) => (c.status === 'completed' ? c : { ...c, ...ranges[i++] }))
}

/** Chapter table with inline target dates, completion date and progress. Changes save as you go. */
function ChapterEditor({ plan, label, onEdit }: { plan: SyllabusPlan; label: string; onEdit: (next: Chapter, patch: ChapterEditBody) => void }) {
  const TODAY_ISO = learningToday()
  const numberOf = new Map(plan.chapters.map((c, i) => [c.id, i + 1]))
  /** The chapter as edited (the mock saves it) and just the fields that changed (the API's PATCH). */
  const commit = (c: Chapter, change: Partial<Chapter>, patch: ChapterEditBody) => onEdit({ ...c, ...change }, patch)
  // Inline date errors per chapter, shown under the field the user just changed.
  const [dateErrors, setDateErrors] = useState<Record<string, { end?: string; done?: string }>>({})
  const setDateError = (id: string, key: 'end' | 'done', message?: string) => setDateErrors((e) => ({ ...e, [id]: { ...e[id], [key]: message } }))

  function setStart(c: Chapter, v: string) {
    if (!v) return
    setDateError(c.id, 'end', undefined)
    const change = v > c.targetEnd ? { targetStart: v, targetEnd: v } : { targetStart: v }
    commit(c, change, change)
  }
  function setEnd(c: Chapter, v: string) {
    if (!v) return
    if (v < c.targetStart) {
      setDateError(c.id, 'end', `Pick ${formatDate(parseISODate(c.targetStart))} or later, when it starts.`)
      return
    }
    setDateError(c.id, 'end', undefined)
    commit(c, { targetEnd: v }, { targetEnd: v })
  }
  function setDone(c: Chapter, v: string) {
    if (!v) return
    if (v > TODAY_ISO) {
      setDateError(c.id, 'done', "Can't be later than today.")
      return
    }
    setDateError(c.id, 'done', undefined)
    commit(c, { actualEnd: v }, { actualEnd: v })
  }
  function setProgress(c: Chapter, pct: number) {
    commit(c, { progressPct: pct, status: statusFor(pct), actualEnd: pct >= 100 ? (c.actualEnd ?? TODAY_ISO) : undefined }, { progressPct: pct })
  }

  const columns: Column<Chapter>[] = [
    { id: 'n', header: '#', width: '44px', align: 'right', cell: (c) => <span className="font-semibold text-ink3 tabular-nums">{numberOf.get(c.id)}</span> },
    {
      id: 'chapter',
      header: 'Chapter',
      cell: (c) => (
        <div className="py-1.5">
          <p className="font-semibold text-ink">{c.title}</p>
          <p className="mt-1 flex flex-wrap items-center gap-1.5">
            <StatusPill size="sm" variant={CHAPTER_STATUS[c.status].variant}>
              {CHAPTER_STATUS[c.status].label}
            </StatusPill>
            {isOverdue(c) && (
              <StatusPill size="sm" variant="bad">
                Overdue
              </StatusPill>
            )}
          </p>
        </div>
      ),
    },
    {
      id: 'start',
      header: 'Target start',
      width: '160px',
      cell: (c) => <Input type="date" aria-label={`Target start for ${c.title}`} className="h-9 w-[146px]" value={c.targetStart} onChange={(ev) => setStart(c, ev.target.value)} />,
    },
    {
      id: 'end',
      header: 'Target end',
      width: '160px',
      cell: (c) => (
        <div className="flex flex-col gap-0.5 py-1">
          <Input
            type="date"
            aria-label={`Target end for ${c.title}`}
            aria-invalid={Boolean(dateErrors[c.id]?.end) || undefined}
            className="h-9 w-[146px]"
            value={c.targetEnd}
            min={c.targetStart}
            onChange={(ev) => setEnd(c, ev.target.value)}
          />
          {dateErrors[c.id]?.end && <p className="w-[146px] text-xs font-medium text-bad">{dateErrors[c.id]?.end}</p>}
        </div>
      ),
    },
    {
      id: 'done',
      header: 'Completed on',
      width: '160px',
      cell: (c) => (
        <div className="flex flex-col gap-0.5 py-1">
          <Input
            type="date"
            aria-label={`Completed on for ${c.title}`}
            aria-invalid={Boolean(dateErrors[c.id]?.done) || undefined}
            className="h-9 w-[146px] disabled:bg-paper2"
            value={c.actualEnd ?? ''}
            max={TODAY_ISO}
            disabled={c.progressPct < 100}
            title={c.progressPct < 100 ? 'Set progress to 100% first' : undefined}
            onChange={(ev) => setDone(c, ev.target.value)}
          />
          {dateErrors[c.id]?.done && <p className="w-[146px] text-xs font-medium text-bad">{dateErrors[c.id]?.done}</p>}
        </div>
      ),
    },
    {
      id: 'progress',
      header: 'Progress',
      width: '170px',
      cell: (c) => <ProgressInput key={`${c.id}-${c.progressPct}`} value={c.progressPct} label={c.title} onCommit={(n) => setProgress(c, n)} />,
    },
  ]

  return (
    <>
      <DataTable label={`Chapters for ${label}`} data={plan.chapters} columns={columns} getRowId={(c) => c.id} pagination={false} controls={false} maxHeight="none" />
      <p className="mt-3 text-sm text-ink3">
        Changes save as you go. Target dates move the expected figure straight away; {teacherName(plan.teacherId)}'s last update stays as it is.
      </p>
    </>
  )
}

/** 0–100 in steps of 5; saved on Enter or when leaving the field, Escape restores it. */
function ProgressInput({ value, label, onCommit }: { value: number; label: string; onCommit: (pct: number) => void }) {
  const [draft, setDraft] = useState(String(value))
  function commit() {
    const n = Number(draft)
    if (!draft.trim() || Number.isNaN(n)) {
      setDraft(String(value))
      return
    }
    const pct = Math.min(100, Math.max(0, Math.round(n)))
    setDraft(String(pct))
    if (pct !== value) onCommit(pct)
  }
  return (
    <span className="flex items-center gap-2.5">
      <span className="relative">
        <Input
          type="number"
          inputMode="numeric"
          min={0}
          max={100}
          step={5}
          aria-label={`Progress for ${label}`}
          className="h-9 w-[88px] [appearance:textfield] pr-7 text-right tabular-nums [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          value={draft}
          onChange={(ev) => setDraft(ev.target.value)}
          onBlur={commit}
          onKeyDown={(ev) => {
            if (ev.key === 'Enter') ev.currentTarget.blur()
            if (ev.key === 'Escape') setDraft(String(value))
          }}
        />
        <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-ink3" aria-hidden>
          %
        </span>
      </span>
      <span className="h-1.5 w-12 overflow-hidden rounded-full bg-paper2 ring-1 ring-line ring-inset" aria-hidden>
        <span className="block h-full rounded-full bg-aca" style={{ width: `${value}%` }} />
      </span>
    </span>
  )
}
