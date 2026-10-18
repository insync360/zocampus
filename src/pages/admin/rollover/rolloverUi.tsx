import type { ReactNode } from 'react'
import type { ApiRolloverCheck, ApiRolloverPlan, ApiRolloverSummary } from '@shared/rollover'
import { formatNumber } from '@/lib/format'
import { moneyOfPaise } from '@/data/lifecycle/read'
import { daysOfHalfDays } from '@/data/rollover/read'
import { StatTileLight } from '@/components/app'

// Shared pieces of the year rollover wizard (Prompt 34). Console screens: English.

/** A money figure that a role without the fee_dues rule doesn't get: "—" then, never ₹0. */
export function carried(paise: number | undefined): string {
  return paise === undefined ? '—' : moneyOfPaise(paise)
}

export const HIDDEN_MONEY_NOTE = 'Not shown for your role'

/** A warning is acknowledged as it read when it was ticked: if its count changes, it must be read again. */
export const ackKey = (check: Pick<ApiRolloverCheck, 'code' | 'count'>) => `${check.code}:${check.count}`

/** The warnings' codes the person has ticked, for the commit. */
export function acknowledgedCodes(plan: Pick<ApiRolloverPlan, 'preflight'>, ticked: ReadonlySet<string>): string[] {
  return plan.preflight.warnings.filter((w) => ticked.has(ackKey(w))).map((w) => w.code)
}

/** The names behind a check's count, as a short line. */
export function CheckItems({ items }: { items: string[] }) {
  if (!items.length) return null
  const shown = items.slice(0, 12)
  return (
    <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Affected">
      {shown.map((item) => (
        <li key={item} className="rounded-control bg-paper2 px-2 py-0.5 text-xs font-medium text-ink2 ring-1 ring-line ring-inset">
          {item}
        </li>
      ))}
      {items.length > shown.length && <li className="px-1 py-0.5 text-xs text-ink3">and {items.length - shown.length} more</li>}
    </ul>
  )
}

/** A rollover's figures (a committed one's summary), as tiles and two lines of detail. */
export function SummaryTiles({ summary }: { summary: ApiRolloverSummary }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
        <StatTileLight module="stu" label="Students" value={formatNumber(summary.students)} sub="had a class last year" icon={false} />
        <StatTileLight module="stu" label="Promoted" value={formatNumber(summary.promoted)} sub="to the next class" icon={false} />
        <StatTileLight module="stu" label="Detained" value={formatNumber(summary.detained)} sub="in the same class" icon={false} />
        <StatTileLight module="stu" label="Graduated" value={formatNumber(summary.graduated)} sub="from the last class" icon={false} />
        <StatTileLight module="stu" label="Left" value={formatNumber(summary.left)} sub="at the end of the year" icon={false} />
      </div>
      <dl className="grid gap-x-8 gap-y-2 rounded-card border border-line bg-paper p-5 text-sm md:grid-cols-2">
        <Fact label="Already placed by the office">{formatNumber(summary.placed)}</Fact>
        <Fact label="Fee accounts opened">{formatNumber(summary.feeAccounts)}</Fact>
        <Fact label="Balances brought forward">{formatNumber(summary.carriedAccounts)}</Fact>
        <Fact label="Dues carried">{carried(summary.duesPaise)}</Fact>
        <Fact label="Credit carried">{carried(summary.creditPaise)}</Fact>
        <Fact label="Bus riders continuing">{formatNumber(summary.riders)}</Fact>
        <Fact label="Leave carried forward">
          {daysOfHalfDays(summary.leaveHalfDays)} days in {formatNumber(summary.leaveEntries)} {summary.leaveEntries === 1 ? 'entry' : 'entries'}
        </Fact>
      </dl>
    </div>
  )
}

export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-dotted border-line py-1">
      <dt className="text-ink3">{label}</dt>
      <dd className="font-semibold text-ink tabular-nums">{children}</dd>
    </div>
  )
}
