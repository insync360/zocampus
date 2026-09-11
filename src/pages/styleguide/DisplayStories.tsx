import { BookOpen, CalendarCheck, Download, MessageSquare, Plus, Receipt, Sparkles, Trash2 } from 'lucide-react'
import { MODULE_KEYS, type ModuleKey, type StatusKey } from '@/lib/design'
import { formatDate, formatDateLong, formatINR, formatINRShort, formatNumber, parseISODate, pct } from '@/lib/format'
import { fullName, getFeeAccount, getGuardiansOf, getSection, getStaff, getStudent, schoolStats, sectionLabel, styleguideSamples, TODAY } from '@/mock'
import {
  AlertRow,
  Avatar,
  EmptyState,
  ErrorFallback,
  ModuleChip,
  PageSkeleton,
  Skeleton,
  MoneyText,
  PageHeader,
  StatTile,
  StatTileLight,
  StatusPill,
  toast,
  type MoneyTone,
} from '@/components/app'
import { Button } from '@/components/ui/button'
import { Code, Section, Story } from './Story'

const rahulStudent = getStudent('stu-rahul')!
const rahulAccount = getFeeAccount('stu-rahul')!
const rahul = {
  name: fullName(rahulStudent),
  className: sectionLabel(rahulStudent.sectionId),
  roll: rahulStudent.rollNo,
  attendance: rahulStudent.attendancePct / 100,
}
const rahulFees = {
  due: rahulAccount.due,
  dueDate: rahulAccount.instalments.find((i) => i.status !== 'paid')?.dueDate ?? rahulAccount.instalments[0].dueDate,
  annual: rahulAccount.annualFee,
}
const principal = getStaff('stf-meera')!
const guardianNames = getGuardiansOf('stu-rahul').map((g) => g.name)
const { fees, staffAttendance, academicProgress } = schoolStats

const TILES: { module: ModuleKey; label: string; value: string; sub: string }[] = [
  { module: 'stu', label: 'Students', value: formatNumber(schoolStats.students), sub: `${formatNumber(schoolStats.teachers)} teachers` },
  { module: 'att', label: 'Attendance today', value: pct(schoolStats.studentAttendance), sub: 'Students present' },
  { module: 'fin', label: 'Collected today', value: formatINR(fees.collectedToday), sub: `${formatINRShort(fees.collectedThisMonth)} this month` },
  { module: 'hr', label: 'Staff present', value: `${staffAttendance.present} of ${staffAttendance.total}`, sub: pct(staffAttendance.rate) },
  { module: 'aca', label: 'Academic progress', value: pct(academicProgress.actual), sub: `Expected ${pct(academicProgress.expected)}` },
  { module: 'adm', label: 'New enquiries', value: formatNumber(styleguideSamples.newEnquiries), sub: 'This week' },
  { module: 'com', label: 'Unread messages', value: formatNumber(styleguideSamples.unreadMessages), sub: 'From parents' },
  { module: 'ops', label: 'Buses on route', value: formatNumber(styleguideSamples.busesOnRoute), sub: 'All on time' },
  { module: 'rep', label: 'Reports ready', value: formatNumber(styleguideSamples.reportsReady), sub: 'To download' },
  { module: 'ai', label: 'Questions answered', value: formatNumber(styleguideSamples.aiQuestions), sub: 'By Ask AI this week' },
]

export function ButtonsSection() {
  return (
    <Section id="buttons" title="Buttons" description="shadcn Button. The primary button follows the role accent (switch it at the top). Buttons name the action; the toast repeats it.">
      <Story title="Variants">
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => toast.success('Attendance marked')}>
            <CalendarCheck />
            Mark attendance
          </Button>
          <Button variant="secondary" onClick={() => toast.info('Draft saved')}>
            Save draft
          </Button>
          <Button variant="outline" onClick={() => toast.success('Export ready')}>
            <Download />
            Export
          </Button>
          <Button variant="ghost" onClick={() => toast.info('Changes discarded')}>
            Discard changes
          </Button>
          <Button variant="destructive" onClick={() => toast.success('Homework deleted')}>
            <Trash2 />
            Delete homework
          </Button>
          <Button variant="link" onClick={() => toast.info('Showing all alerts')}>
            View all alerts
          </Button>
          <Button className="bg-ai text-white hover:opacity-90" onClick={() => toast.info('Ask AI opens in the principal portal')}>
            <Sparkles />
            Ask AI
          </Button>
        </div>
      </Story>
      <Story title="Sizes and states">
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" onClick={() => toast.success('Reminder sent')}>
            Send reminder
          </Button>
          <Button onClick={() => toast.success('Fee collected')}>Collect fee</Button>
          <Button size="lg" onClick={() => toast.success('Payment started')}>
            Pay {formatINR(rahulFees.due)}
          </Button>
          <Button size="icon" aria-label="Add student" onClick={() => toast.info('Add student')}>
            <Plus />
          </Button>
          <Button variant="outline" size="icon" aria-label="Print receipt" onClick={() => toast.info('Receipt sent to printer')}>
            <Receipt />
          </Button>
          <Button disabled>Publish marks</Button>
        </div>
      </Story>
    </Section>
  )
}

export function StatTileSection() {
  return (
    <Section id="stat-tile" title="StatTile" description="Solid module background with a big value for headline numbers. StatTileLight is tinted with a coloured value, for dense grids.">
      <Story title="StatTile · every module">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-4">
          {TILES.map((t) => (
            <StatTile key={t.module} {...t} />
          ))}
        </div>
      </Story>
      <Story title="StatTileLight · every module">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
          {TILES.map((t) => (
            <StatTileLight key={t.module} {...t} />
          ))}
        </div>
      </Story>
      <Story title="Clickable (drill-down) and without icon">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-4">
          <StatTile module="fin" label="Outstanding" value={formatINRShort(fees.outstanding)} sub={`${formatNumber(fees.outstandingStudents)} students · ${pct(fees.collectionRate)} collected`} onClick={() => toast.info('Opening outstanding fees')} />
          <StatTileLight module="fin" label="Outstanding" value={formatINRShort(fees.outstanding)} sub={`${formatNumber(fees.outstandingStudents)} students`} onClick={() => toast.info('Opening outstanding fees')} />
          <StatTileLight module="att" label="Rahul's attendance" value={pct(rahul.attendance ?? 0)} sub="This term" icon={false} />
        </div>
      </Story>
    </Section>
  )
}

export function StatusPillSection() {
  const variants: StatusKey[] = ['good', 'warn', 'bad', 'neutral']
  return (
    <Section id="status-pill" title="StatusPill" description="Dot + label. Status colours (good, attention, action) appear only in pills and dots.">
      <Story title="Variants">
        <div className="flex flex-wrap gap-3">
          {variants.map((v) => (
            <StatusPill key={v} variant={v} />
          ))}
        </div>
      </Story>
      <Story title="Custom labels · small">
        <div className="flex flex-wrap gap-3">
          <StatusPill variant="good">Present</StatusPill>
          <StatusPill variant="warn">Late</StatusPill>
          <StatusPill variant="bad">Absent</StatusPill>
          <StatusPill variant="neutral">Holiday</StatusPill>
          <StatusPill variant="good" size="sm">Paid</StatusPill>
          <StatusPill variant="warn" size="sm">Due {formatDate(parseISODate(rahulFees.dueDate))}</StatusPill>
          <StatusPill variant="bad" size="sm">Overdue</StatusPill>
          <StatusPill variant="neutral" size="sm">Draft</StatusPill>
        </div>
      </Story>
    </Section>
  )
}

export function ModuleChipSection() {
  return (
    <Section id="module-chip" title="ModuleChip" description="The module name in its colour. AI Copilot uses the gradient.">
      <Story title="Every module">
        <div className="flex flex-wrap gap-2">
          {MODULE_KEYS.map((k) => (
            <ModuleChip key={k} module={k} />
          ))}
        </div>
      </Story>
      <Story title="Without icon · custom label">
        <div className="flex flex-wrap gap-2">
          {MODULE_KEYS.map((k) => (
            <ModuleChip key={k} module={k} icon={false} />
          ))}
          <ModuleChip module="fin" label="Fee due" />
          <ModuleChip module="aca" label="Homework" />
        </div>
      </Story>
    </Section>
  )
}

export function AlertRowSection() {
  const classTeacher = getStaff(getSection('sec-10a')!.classTeacherId)!
  return (
    <Section id="alert-row" title="AlertRow" description="Status dot, text, optional right-side action. The whole row is clickable for drill-down (Enter works too).">
      <Story title="Principal alerts" className="p-2">
        <div className="divide-y divide-line">
          <AlertRow
            status="bad"
            title={`${styleguideSamples.absentStreakStudents} students absent 3 days in a row`}
            meta={`10-A · Class teacher ${classTeacher.name}`}
            module="att"
            action={{ label: 'Call parents', onClick: () => toast.success('Calls scheduled') }}
            onClick={() => toast.info('Opening 10-A attendance')}
          />
          <AlertRow
            status="warn"
            title={`Fee of ${formatINR(rahulFees.due)} due for ${rahul.name}`}
            meta={`Due ${formatDate(parseISODate(rahulFees.dueDate))}`}
            module="fin"
            action={{ label: 'Send reminder', onClick: () => toast.success('Reminder sent') }}
            onClick={() => toast.info(`Opening ${rahul.name}'s fees`)}
          />
          <AlertRow
            status="warn"
            title="Academic progress is behind plan"
            meta={`${pct(academicProgress.actual)} covered vs ${pct(academicProgress.expected)} expected`}
            module="aca"
            onClick={() => toast.info('Opening syllabus progress')}
          />
          <AlertRow status="good" title={`Staff attendance ${pct(staffAttendance.rate)}`} meta={`${staffAttendance.present} of ${staffAttendance.total} present`} module="hr" />
          <AlertRow status="neutral" title="Timetable published for next week" meta={formatDate(TODAY)} />
        </div>
      </Story>
    </Section>
  )
}

export function PageHeaderSection() {
  return (
    <Section id="page-header" title="PageHeader" description="Title, subtitle, optional back link and module chip, actions on the right (primary last).">
      <Story title="Default">
        <PageHeader
          className="pb-0"
          title="Today"
          subtitle={formatDateLong(TODAY)}
          actions={
            <>
              <Button variant="outline" onClick={() => toast.success('Report downloaded')}>
                <Download />
                Download report
              </Button>
              <Button onClick={() => toast.success('Attendance marked')}>Mark attendance</Button>
            </>
          }
        />
      </Story>
      <Story title="With back link and module">
        <PageHeader
          className="pb-0"
          back={{ to: '/styleguide', label: 'All students' }}
          module="stu"
          title={rahul.name}
          subtitle={`${rahul.className} · Roll ${rahul.roll} · ${guardianNames.join(', ')}`}
          actions={
            <>
              <Button variant="outline" onClick={() => toast.success('Message sent')}>
                <MessageSquare />
                Message parent
              </Button>
              <Button onClick={() => toast.success('Fee collected')}>Collect fee</Button>
            </>
          }
        />
      </Story>
    </Section>
  )
}

export function MoneyTextSection() {
  const tones: MoneyTone[] = ['default', 'muted', 'fin', 'good', 'warn', 'bad']
  return (
    <Section id="money-text" title="MoneyText" description="formatINR with an optional short form (full amount on hover) and colour.">
      <Story title="Full and short">
        <div className="flex flex-wrap items-baseline gap-8">
          <div>
            <p className="text-xs text-ink3">Outstanding, full</p>
            <MoneyText amount={fees.outstanding} className="text-2xl" />
          </div>
          <div>
            <p className="text-xs text-ink3">Outstanding, short</p>
            <MoneyText amount={fees.outstanding} short className="text-2xl" />
          </div>
          <div>
            <p className="text-xs text-ink3">This month, short</p>
            <MoneyText amount={fees.collectedThisMonth} short tone="fin" className="text-2xl" />
          </div>
          <div>
            <p className="text-xs text-ink3">Rahul's annual fee</p>
            <MoneyText amount={rahulFees.annual} className="text-2xl" />
          </div>
        </div>
      </Story>
      <Story title="Tones">
        <div className="flex flex-wrap gap-6">
          {tones.map((t) => (
            <div key={t}>
              <p className="text-xs text-ink3">
                <Code>{t}</Code>
              </p>
              <MoneyText amount={rahulFees.due} tone={t} className="text-lg" />
            </div>
          ))}
        </div>
      </Story>
    </Section>
  )
}

export function AvatarSection() {
  const people = [
    ...['stf-meera', 'stf-priya', 'stf-ravi', 'stf-anitha'].map((id) => getStaff(id)!.name),
    ...guardianNames,
    rahul.name,
    fullName(getStudent('stu-ananya')!),
  ]
  return (
    <Section id="avatar" title="Avatar" description="Initials with a colour derived from the name, so the same person always looks the same.">
      <Story title="Sizes">
        <div className="flex items-end gap-4">
          {(['sm', 'md', 'lg', 'xl'] as const).map((s) => (
            <div key={s} className="flex flex-col items-center gap-1">
              <Avatar name={principal.name} size={s} />
              <Code>{s}</Code>
            </div>
          ))}
        </div>
      </Story>
      <Story title="People">
        <div className="flex flex-wrap gap-5">
          {people.map((name) => (
            <div key={name} className="flex items-center gap-2">
              <Avatar name={name} />
              <span className="text-sm font-semibold">{name}</span>
            </div>
          ))}
        </div>
      </Story>
    </Section>
  )
}

export function EmptyStateSection() {
  return (
    <Section id="empty-state" title="EmptyState" description="Says what to do next, with the action to do it. Never just an illustration.">
      <div className="grid gap-6 lg:grid-cols-3">
        <Story title="Default" className="p-0">
          <EmptyState
            className="border-0"
            icon={BookOpen}
            title="No homework posted today"
            description="Post homework and parents of 10-A see it straight away."
            action={{ label: 'Post homework', icon: Plus, onClick: () => toast.success('Homework posted') }}
          />
        </Story>
        <Story title="Module coloured" className="p-0">
          <EmptyState
            className="border-0"
            module="fin"
            title="No payments today"
            description="Collect a fee at the counter to see it listed here."
            action={{ label: 'Collect fee', onClick: () => toast.success('Fee collected') }}
          />
        </Story>
        <Story title="Compact (inside tables and panels)" className="p-0">
          <EmptyState
            compact
            module="com"
            title="No messages yet"
            description="Write to a class or a parent to start a conversation."
            action={{ label: 'Write message', onClick: () => toast.success('Message sent') }}
          />
        </Story>
        <Story title="No search results" className="p-0">
          <EmptyState
            compact
            module="stu"
            title={'No students match "xyz"'}
            description="Clear the filters or search for a different name."
            action={{ label: 'Clear filters', onClick: () => toast.info('Filters cleared') }}
          />
        </Story>
      </div>
    </Section>
  )
}

export function LoadingErrorSection() {
  return (
    <Section
      id="loading-error"
      title="Skeleton and ErrorBoundary"
      description="AppShell shows PageSkeleton for 400ms the first time each page opens in a session, and wraps every page in ErrorBoundary: “Something went wrong” with Try again."
    >
      <div className="grid gap-6 lg:grid-cols-2">
        <Story title="Skeleton blocks">
          <div className="flex flex-col gap-3">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-4 w-72 max-w-full" />
            <Skeleton className="h-row w-full" />
          </div>
        </Story>
        <Story title="ErrorFallback (the boundary's page)" className="p-0">
          <ErrorFallback homeHref="/styleguide" onRetry={() => toast.info('Trying again')} />
        </Story>
      </div>
      <Story title="PageSkeleton" surface="paper2">
        <PageSkeleton rows={3} />
      </Story>
    </Section>
  )
}
