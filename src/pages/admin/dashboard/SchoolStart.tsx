import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { WandSparkles } from 'lucide-react'
import { formatINR, formatINRShort, formatNumber } from '@/lib/format'
import type { SetupProgress } from '@shared/onboarding'
import { EmptyState, SectionCard, StatTileLight } from '@/components/app'
import { Button } from '@/components/ui/button'

/** "Setup n of 7 complete · Continue": the store's count for the demo, the server's for a signed-in school. */
export function SetupBanner({ done, total }: { done: number; total: number }) {
  const navigate = useNavigate()
  return (
    <section aria-label="Setup progress" className="flex flex-wrap items-center gap-4 rounded-card bg-role-tint px-5 py-3.5 ring-1 ring-role/20 ring-inset">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-paper text-role">
        <WandSparkles className="size-5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold text-ink">
          Setup {done} of {total} complete
        </p>
        <p className="text-xs text-ink3">Finish the setup wizard so every module is ready for the term.</p>
      </div>
      <div
        role="progressbar"
        aria-label="Setup progress"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        className="h-2 w-40 overflow-hidden rounded-full bg-paper ring-1 ring-line ring-inset"
      >
        <div className="h-full rounded-full bg-role" style={{ width: `${(done / total) * 100}%` }} />
      </div>
      <Button onClick={() => navigate('/admin/setup')}>Continue</Button>
    </section>
  )
}

/**
 * The dashboard's body for a real (non-demo) school in a signed-in session (Prompt 8). The demo school's widgets read
 * mock data, so here they say honestly what will appear once it is recorded on School OS. The student and section
 * counts are the school's own (from GET /api/v1/setup) when this person may read it.
 */
export function NewSchoolBody({
  structure,
  canOpen,
  fees,
  feeCard,
}: {
  structure: SetupProgress['structure'] | null
  canOpen: (to: string) => boolean
  /** Prompt 20: the school's own fee figures (from its ledger), once loaded for a role that may see them. */
  fees?: { collectedToday: number; collectedThisMonth: number; outstanding: number; outstandingStudents: number; duesShown: boolean } | null
  /** The 30-day collection card, once the school has collected anything. */
  feeCard?: ReactNode
}) {
  const navigate = useNavigate()
  const go = (to: string) => (canOpen(to) ? () => navigate(to) : undefined)
  const sections = structure ? structure.classes.reduce((n, c) => n + c.sections.length, 0) : null
  const setupAction = canOpen('/admin/setup') ? { label: 'Continue setup', onClick: () => navigate('/admin/setup') } : undefined
  const notYet = 'Not recorded yet'

  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        <StatTileLight
          module="stu"
          label="Students"
          value={structure ? formatNumber(structure.students) : '—'}
          sub={sections === null ? 'On School OS' : `${formatNumber(sections)} sections`}
          onClick={go('/admin/students')}
        />
        <StatTileLight module="att" label="Attendance today" value="—" sub={notYet} />
        <StatTileLight module="hr" label="Staff present" value="—" sub={notYet} />
        {fees ? (
          <>
            <StatTileLight module="fin" label="Collected today" value={formatINR(fees.collectedToday)} sub={`${formatINRShort(fees.collectedThisMonth)} this month`} onClick={go('/admin/fees')} />
            <StatTileLight module="fin" label="Outstanding" value={fees.duesShown ? formatINR(fees.outstanding) : '—'} sub={fees.duesShown ? `${fees.outstandingStudents} students` : 'Not shown for your role'} onClick={go('/admin/fees')} />
          </>
        ) : (
          <>
            <StatTileLight module="fin" label="Collected today" value="—" sub={notYet} />
            <StatTileLight module="fin" label="Outstanding" value="—" sub={notYet} />
          </>
        )}
        <StatTileLight module="aca" label="Syllabus" value="—" sub={notYet} />
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <SectionCard title="Attendance by class">
          <EmptyState compact module="att" title="No registers yet" description="Shows here once attendance is recorded on School OS." action={setupAction} />
        </SectionCard>
        <SectionCard title="Needs attention">
          <EmptyState compact title="Nothing needs attention yet" description="Alerts for syllabus, attendance, progress updates and fees appear here once the school is running on School OS." />
        </SectionCard>
      </div>

      <div className="grid items-start gap-6 lg:grid-cols-2">
        {feeCard ?? (
          <SectionCard title="Fee collection, last 30 days">
            <EmptyState compact module="fin" title="No collections yet" description="Shows here once fees are collected on School OS." action={setupAction} />
          </SectionCard>
        )}
        <SectionCard title="Syllabus behind schedule">
          <EmptyState compact module="aca" title="No syllabus plans yet" description="Classes that fall behind their syllabus plan appear here once plans are on School OS." action={setupAction} />
        </SectionCard>
      </div>

      <SectionCard title="Recent circulars">
        <EmptyState compact module="com" title="No circulars sent yet" description="Circulars sent from School OS and their delivery show here." />
      </SectionCard>
    </>
  )
}
