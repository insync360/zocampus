import { useEffect, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft, Printer } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDateLong, formatTime } from '@/lib/format'
import { useT } from '@/i18n'
import { schoolNowTime, schoolTodayDate } from '@/data/attendance/today'
import { useIsRealSchool, useServerSchoolName } from '@/lib/schoolStatus'
import { useDataStore } from '@/store'
import { EmptyState } from '@/components/app'
import { Button } from '@/components/ui/button'

// Shared pieces for the printable documents (/print/*, Prompt 32). No app shell: a screen-only toolbar with
// Print and Back, one paper sheet, the school header from Settings → School profile, and a generated footer.
// The clock is fixed (TODAY + NOW_TIME), so a document printed twice carries the same timestamp.

export type PageSize = 'a4' | 'a4-landscape'

interface PrintPageProps {
  /** Browser tab title, which the print dialogue also offers as the PDF file name. */
  docTitle: string
  /** Shown in the screen-only toolbar. */
  title: string
  size?: PageSize
  /** Extra screen-only controls beside Print (e.g. "Print whole class"). */
  actions?: ReactNode
  children: ReactNode
}

/** A printable page: toolbar (screen only) + one A4 sheet. */
export function PrintPage({ docTitle, title, size = 'a4', actions, children }: PrintPageProps) {
  const t = useT('print')
  const c = useT('common')
  const navigate = useNavigate()
  const landscape = size === 'a4-landscape'

  useEffect(() => {
    const previous = document.title
    document.title = docTitle
    return () => {
      document.title = previous
    }
  }, [docTitle])

  return (
    <div className="min-h-screen bg-paper2 print:bg-paper">
      {/* Real page setup: Chrome's print preview uses this, so the preview matches the sheet on screen. */}
      <style>{`@page { size: A4 ${landscape ? 'landscape' : 'portrait'}; margin: ${landscape ? '10mm' : '12mm'}; }`}</style>

      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 border-b border-line bg-paper px-6 py-3 print:hidden">
        <Button variant="ghost" onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/switch'))}>
          <ArrowLeft />
          {c('back')}
        </Button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold text-ink">{title}</p>
          <p className="truncate text-xs text-ink3">{t('hint')}</p>
        </div>
        {actions}
        <Button onClick={() => window.print()}>
          <Printer />
          {c('print')}
        </Button>
      </div>

      <div className="flex justify-center px-6 py-8 print:block print:p-0">
        <main
          className={cn(
            'w-full bg-paper text-ink shadow-sm ring-1 ring-line print:max-w-none print:p-0 print:shadow-none print:ring-0',
            landscape ? 'max-w-[297mm] p-8' : 'max-w-[210mm] p-10',
          )}
        >
          {children}
        </main>
      </div>
    </div>
  )
}

/**
 * The school a document is printed for. A real (signed-in, non-demo) school is named by its own session and never
 * borrows the demo school's letterhead: the store's profile (address, board, phone, logo) is the demo's, so a real
 * school prints its name alone until its own profile is on the print pages. The demo school and the dev switcher
 * print the store's profile, as before.
 */
export function usePrintSchool(): { name: string; real: boolean } {
  const profile = useDataStore((s) => s.schoolProfile)
  const real = useIsRealSchool()
  const serverName = useServerSchoolName()
  return real ? { name: serverName ?? '', real: true } : { name: profile.name, real: false }
}

/** The school letterhead, from the store's school profile, so Settings edits show on every print. */
export function SchoolHeader({ document: docLabel, meta, compact }: { document: string; meta?: string; compact?: boolean }) {
  const t = useT('print')
  const profile = useDataStore((s) => s.schoolProfile)
  const school = usePrintSchool()
  if (school.real) {
    return (
      <header className={cn('border-b-2 border-ink text-center', compact ? 'pb-2' : 'pb-3')}>
        <p className={cn('font-extrabold tracking-wide uppercase', compact ? 'text-base' : 'text-lg')}>{school.name}</p>
        <p className="sr-only">
          {docLabel}
          {meta ? ` · ${meta}` : ''}
        </p>
      </header>
    )
  }
  return (
    <header className={cn('flex items-center gap-4 border-b-2 border-ink', compact ? 'pb-2' : 'pb-3')}>
      <img src={profile.logoUrl} alt="" className={cn('shrink-0', compact ? 'size-10' : 'size-14')} />
      <div className="min-w-0 flex-1 text-center">
        <p className={cn('font-extrabold tracking-wide uppercase', compact ? 'text-base' : 'text-lg')}>{profile.name}</p>
        <p className="text-ink2">{profile.address}</p>
        <p className="text-ink3">{t('affiliated', { board: profile.board, year: profile.academicYear })}</p>
        {!compact && (
          <p className="text-ink3">
            {profile.phone} · {profile.email} · {profile.website}
          </p>
        )}
      </div>
      <div className={cn('shrink-0', compact ? 'size-10' : 'size-14')} aria-hidden />
      <p className="sr-only">
        {docLabel}
        {meta ? ` · ${meta}` : ''}
      </p>
    </header>
  )
}

/** The document's own title band, under the letterhead. */
export function DocumentTitle({ children, module = 'rep' }: { children: ReactNode; module?: 'rep' | 'fin' | 'hr' | 'att' | 'aca' | 'stu' }) {
  const tint = {
    rep: 'bg-rep-tint text-rep',
    fin: 'bg-fin-tint text-fin',
    hr: 'bg-hr-tint text-hr',
    att: 'bg-att-tint text-att',
    aca: 'bg-aca-tint text-aca',
    stu: 'bg-stu-tint text-stu',
  }[module]
  return <p className={cn('mt-3 rounded-sm py-1.5 text-center text-[12.5px] font-bold tracking-wide uppercase', tint)}>{children}</p>
}

/**
 * Generated-on line at the foot of every document. The school's clock: the mock's fixed day and time for the demo
 * school and the dev switcher (a document printed twice carries the same timestamp), the real day and time in India
 * for a real school.
 */
export function PrintFooter({ note }: { note?: string }) {
  const t = useT('print')
  return (
    <footer className="mt-6 flex flex-wrap items-end justify-between gap-2 border-t border-line pt-2 text-[10px] text-ink3">
      <span>{t('generated', { date: formatDateLong(schoolTodayDate()), time: formatTime(schoolNowTime()) })}</span>
      <span className="text-right">{note ?? t('computerGenerated')}</span>
    </footer>
  )
}

/** Nothing to print: the record isn't in this session (the store resets on a full reload). */
export function NothingToPrint({ description }: { description: string }) {
  const t = useT('print')
  const navigate = useNavigate()
  return (
    <div className="min-h-screen bg-paper px-6 py-16">
      <div className="mx-auto max-w-xl">
        <EmptyState
          icon={Printer}
          title={t('missing.title')}
          description={description}
          action={{ label: t('missing.action'), onClick: () => (window.history.length > 1 ? navigate(-1) : navigate('/switch')) }}
        />
      </div>
    </div>
  )
}

/** Label + value, the layout every document uses for its details block. */
export function DetailRow({ label, value, strong }: { label: string; value: ReactNode; strong?: boolean }) {
  return (
    <div className="flex gap-2 border-b border-dotted border-ink/25 py-0.5">
      <dt className="w-32 shrink-0 text-ink3">{label}</dt>
      <dd className={cn('min-w-0 flex-1', strong ? 'font-bold' : 'font-semibold')}>{value}</dd>
    </div>
  )
}

/** A signature block: a rule to sign above, a role and an optional name. */
export function SignatureLine({ role, name, className }: { role: string; name?: string; className?: string }) {
  return (
    <div className={cn('text-center', className)}>
      <div className="h-8 border-b border-ink/60" />
      <p className="mt-1 font-semibold">{role}</p>
      <p className="text-ink3">{name || ' '}</p>
    </div>
  )
}
