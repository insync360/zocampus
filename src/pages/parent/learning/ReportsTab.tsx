import { useState } from 'react'
import { Download, FileText } from 'lucide-react'
import { useT } from '@/i18n'
import { formatDate, formatMonthYear, monthName, parseISODate } from '@/lib/format'
import {
  attendancePctOf,
  fullName,
  getAttendance,
  getReportRemark,
  getReportsFor,
  getSection,
  getStaff,
  sectionLabel,
  TODAY_ISO,
  type Student,
} from '@/mock'
import { Avatar, EmptyState, MasterDetail, MasterListItem, StatusPill, toast } from '@/components/app'
import { Button } from '@/components/ui/button'

const daysBetween = (a: string, b: string) => Math.round((parseISODate(b).getTime() - parseISODate(a).getTime()) / 86_400_000)

/** Monthly progress reports: list on the left, the selected report on the right. */
export function ReportsTab({ child }: { child: Student }) {
  const t = useT('parentLearn')
  const c = useT('common')
  const reports = getReportsFor(child.id)
  const [selectedId, setSelectedId] = useState(reports[0]?.id)
  const report = reports.find((r) => r.id === selectedId) ?? reports[0]

  if (!report) {
    return <EmptyState module="stu" title={t('reports.empty.title')} description={t('reports.empty.description')} />
  }

  const teacher = getStaff(getSection(child.sectionId)?.classTeacherId ?? '')
  const remark = getReportRemark(report.id, child.id)
  const records = getAttendance(child.id, '').filter((r) => !r.period && r.status !== 'holiday')
  const monthPct = attendancePctOf(records.filter((r) => r.date.startsWith(report.month)))
  const termPct = attendancePctOf(records.filter((r) => r.date.slice(0, 7) <= report.month))

  // Remark values are the class teacher's own words (mock data) and stay as written.
  const fields: [string, string, string?][] = [
    [c('attendance'), `${monthPct}%`, t('reports.termToDate', { pct: termPct })],
    [t('reports.academics'), remark.academics],
    [t('reports.behaviour'), remark.behaviour],
    [t('reports.sports'), remark.sports],
    [t('reports.interest'), remark.interest],
  ]

  return (
    <MasterDetail
      className="min-h-[520px]"
      listTitle={t('reports.listTitle')}
      list={reports.map((r) => (
        <MasterListItem key={r.id} selected={r.id === report.id} onClick={() => setSelectedId(r.id)}>
          <span className="flex size-10 shrink-0 items-center justify-center rounded-control bg-stu-tint text-stu">
            <FileText className="size-5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-ink">{formatMonthYear(r.month)}</span>
            <span className="block text-xs text-ink3">{t('reports.publishedOn', { date: formatDate(parseISODate(r.publishedOn)) })}</span>
          </span>
          {daysBetween(r.publishedOn, TODAY_ISO) <= 7 && <StatusPill size="sm">{t('reports.new')}</StatusPill>}
        </MasterListItem>
      ))}
      detail={
        <article className="flex flex-col gap-6 p-6">
          <header className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5">
            <div className="flex min-w-0 items-center gap-4">
              <Avatar name={fullName(child)} size="lg" />
              <div className="min-w-0">
                <p className="text-xs font-bold tracking-wide text-stu uppercase">{t('reports.progressReport')}</p>
                <h3 className="text-xl font-bold text-ink">{fullName(child)}</h3>
                <p className="text-sm text-ink3">
                  {t('reports.meta', { class: sectionLabel(child.sectionId), roll: child.rollNo, month: formatMonthYear(report.month) })}
                </p>
              </div>
            </div>
            <Button
              onClick={() =>
                toast.success(t('reports.downloaded'), {
                  description: t('reports.downloadedDesc', { month: monthName(Number(report.month.slice(5, 7)) - 1, 'long'), name: fullName(child) }),
                })
              }
            >
              <Download />
              {t('reports.downloadPdf')}
            </Button>
          </header>

          <dl className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3">
            {fields.map(([label, value, sub]) => (
              <div key={label} className="rounded-card bg-paper2 p-4">
                <dt className="text-xs font-semibold text-ink3">{label}</dt>
                <dd className="mt-1 text-lg font-bold text-ink">{value}</dd>
                {sub && <dd className="text-xs text-ink3">{sub}</dd>}
              </div>
            ))}
          </dl>

          <section>
            <h4 className="mb-2 text-sm font-bold text-ink">{t('reports.observation')}</h4>
            <blockquote className="rounded-card border-l-4 border-stu bg-stu-tint px-4 py-3 text-sm text-ink2">“{remark.observation}”</blockquote>
          </section>

          {teacher && (
            <footer className="flex items-center gap-3 border-t border-line pt-4">
              <Avatar name={teacher.name} size="sm" />
              <div>
                <p className="text-sm font-semibold text-ink">{t('reports.classTeacher', { name: teacher.name })}</p>
                <p className="text-xs text-ink3">{t('reports.signed', { date: formatDate(parseISODate(report.publishedOn)) })}</p>
              </div>
            </footer>
          )}
        </article>
      }
    />
  )
}
