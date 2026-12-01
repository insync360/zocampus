import { ArrowRight, ChevronDown, Plus } from 'lucide-react'
import { formatDate, parseISODate, resultCount } from '@/lib/format'
import { cn } from '@/lib/utils'
import { getSyllabusPlan } from '@/mock'
import type { ClassGroup, ClassSubject } from '@/data/learning/classGroups'
import { StatusDot, StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'
import { gapStatus } from '@/pages/staff/class/syllabus'
import { agoText, Facts } from './academicsUi'

interface Props {
  group: ClassGroup
  open: boolean
  onToggle: (open: boolean) => void
  /** The subject whose progress is showing; the first one when nothing is picked. */
  selectedId?: string
  onSelect: (subjectId: string) => void
  onOpenPlan: (planId: string) => void
  /** Absent: the person may look but not create plans. */
  onCreatePlan?: (subjectId: string) => void
}

/** Finished at 100%, otherwise "14% behind", "On track", "3% ahead". */
function progressOf(s: ClassSubject) {
  if (!s.plan) return null
  if (s.plan.actualPct >= 100) return { variant: 'good' as const, label: 'Finished' }
  return gapStatus(s.plan.actualPct, s.plan.expectedPct)
}

/** One class-section on Academics: closed it sums up its subjects; open it lists them all, with the picked one's progress. */
export function ClassSyllabusCard({ group, open, onToggle, selectedId, onSelect, onOpenPlan, onCreatePlan }: Props) {
  const current = group.subjects.find((s) => s.subjectId === selectedId) ?? group.subjects[0]
  const bodyId = `class-${group.sectionId}`
  return (
    <li className="overflow-hidden rounded-card border border-line bg-paper" data-section={group.sectionId}>
      <h2>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          onClick={() => onToggle(!open)}
          className="flex w-full cursor-pointer flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3.5 text-left hover:bg-paper2"
        >
          <ChevronDown className={cn('size-4 shrink-0 text-ink3 transition-transform', !open && '-rotate-90')} aria-hidden />
          <span className="text-base font-bold text-ink">Class {group.label}</span>
          <span className="text-sm text-ink3 tabular-nums">
            {resultCount(group.subjects.length, group.total, 'subject', 'subjects')} · {group.tracked ? `${group.tracked} with a plan` : 'no plans yet'}
          </span>
          <span className="ml-auto flex flex-wrap items-center gap-2">
            {group.stale > 0 && (
              <StatusPill size="sm" variant="warn">
                {group.stale} not updated
              </StatusPill>
            )}
            {group.behind > 0 ? (
              <StatusPill size="sm" variant="bad">
                {group.behind} behind
              </StatusPill>
            ) : (
              group.tracked > 0 && (
                <StatusPill size="sm" variant="good">
                  None behind
                </StatusPill>
              )
            )}
          </span>
        </button>
      </h2>

      {open && (
        <div id={bodyId} className="border-t border-line">
          {current ? (
            <div className="grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <ul className="max-h-96 overflow-y-auto border-line p-2 max-lg:border-b lg:border-r" aria-label={`Class ${group.label} subjects`}>
                {group.subjects.map((s) => {
                  const p = progressOf(s)
                  const on = s.subjectId === current.subjectId
                  return (
                    <li key={s.subjectId}>
                      <button
                        type="button"
                        aria-pressed={on}
                        onClick={() => onSelect(s.subjectId)}
                        className={cn(
                          'flex w-full cursor-pointer items-center justify-between gap-3 rounded-control px-3 py-2 text-left text-sm',
                          on ? 'bg-role-tint font-bold text-role' : 'font-semibold text-ink hover:bg-paper2',
                        )}
                      >
                        <span className="truncate">{s.subject}</span>
                        {p ? (
                          <StatusPill size="sm" variant={p.variant}>
                            {p.label}
                          </StatusPill>
                        ) : (
                          <span className="text-xs font-normal text-ink3">No plan</span>
                        )}
                      </button>
                    </li>
                  )
                })}
              </ul>
              <SubjectProgress subject={current} label={group.label} onOpenPlan={onOpenPlan} onCreatePlan={onCreatePlan} />
            </div>
          ) : (
            <p className="px-5 py-4 text-sm text-ink3">No subjects are set up for this class yet. Add them in Timetable → Settings.</p>
          )}
        </div>
      )}
    </li>
  )
}

function SubjectProgress({ subject: s, label, onOpenPlan, onCreatePlan }: { subject: ClassSubject; label: string; onOpenPlan: (id: string) => void; onCreatePlan?: (subjectId: string) => void }) {
  const p = progressOf(s)
  const plan = s.plan
  const chapters = plan ? getSyllabusPlan(plan.id)?.chapters : undefined
  return (
    <section className="p-5" aria-label={`${label} ${s.subject} progress`} aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-bold text-ink">
          {label} {s.subject}
        </h3>
        {p && <StatusPill variant={p.variant}>{p.label}</StatusPill>}
        {s.stale && <StatusPill variant="warn">Not updated this week</StatusPill>}
      </div>
      {plan ? (
        <>
          <dl className="mt-4 grid grid-cols-3 gap-3">
            <Figure label="Finished" value={`${plan.actualPct}%`} />
            <Figure label="Expected by now" value={`${plan.expectedPct}%`} />
            <Figure label="Still to teach" value={`${Math.max(0, 100 - plan.actualPct)}%`} />
          </dl>
          <div
            className="relative mt-4 h-2.5 rounded-full bg-paper2 ring-1 ring-line ring-inset"
            role="img"
            aria-label={`${plan.actualPct}% finished against ${plan.expectedPct}% expected`}
          >
            <div className="h-full rounded-full bg-aca" style={{ width: `${Math.min(100, plan.actualPct)}%` }} />
            <span className="absolute -top-1 h-4.5 w-0.5 rounded-full bg-ink" style={{ left: `min(${Math.min(100, plan.expectedPct)}%, calc(100% - 2px))` }} aria-hidden />
          </div>
          <p className="mt-1.5 text-xs text-ink3">The line marks where the plan expects the class to be today.</p>
          <Facts
            items={[
              ['Teacher', s.teacher],
              ['Chapters', chapters?.length ? `${chapters.filter((c) => c.status === 'completed').length} of ${chapters.length} completed` : 'Tracked from the weekly update'],
              [
                'Last update',
                plan.lastUpdated ? (
                  <span key="updated" className="inline-flex items-center gap-1.5">
                    {s.stale && <StatusDot variant="warn" />}
                    {formatDate(parseISODate(plan.lastUpdated))} · {agoText(plan.lastUpdated)}
                  </span>
                ) : (
                  'Never'
                ),
              ],
            ]}
          />
          <Button variant="outline" className="mt-4" onClick={() => onOpenPlan(plan.id)}>
            Open plan
            <ArrowRight />
          </Button>
        </>
      ) : (
        <>
          <p className="mt-2 text-sm text-ink2">No syllabus plan yet, so there is no progress to show.</p>
          <Facts items={[['Teacher', s.teacher]]} />
          {onCreatePlan && (
            <Button className="mt-4" onClick={() => onCreatePlan(s.subjectId)}>
              <Plus />
              Create plan
            </Button>
          )}
        </>
      )}
    </section>
  )
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-control bg-aca-tint px-3 py-2">
      <dt className="text-xs text-ink2">{label}</dt>
      <dd className="text-xl font-extrabold text-ink tabular-nums">{value}</dd>
    </div>
  )
}
