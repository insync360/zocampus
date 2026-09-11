import { useState } from 'react'
import { Download, FileText } from 'lucide-react'
import { formatDate, formatMonthYear, parseISODate } from '@/lib/format'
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
  const reports = getReportsFor(child.id)
  const [selectedId, setSelectedId] = useState(reports[0]?.id)
  const report = reports.find((r) => r.id === selectedId) ?? reports[0]

  if (!report) {
    return <EmptyState module="stu" title="No reports yet" description="Monthly progress reports appear here when the class teacher publishes them." />
  }

  const teacher = getStaff(getSection(child.sectionId)?.classTeacherId ?? '')
  const remark = getReportRemark(report.id, child.id)
  const records = getAttendance(child.id, '').filter((r) => !r.period && r.status !== 'holiday')
  const monthPct = attendancePctOf(records.filter((r) => r.date.startsWith(report.month)))
  const termPct = attendancePctOf(records.filter((r) => r.date.slice(0, 7) <= report.month))

  const fields: [string, string, string?][] = [
    ['Attendance', `${monthPct}%`, `Term to date ${termPct}%`],
    ['Academics', remark.academics],
    ['Behaviour', remark.behaviour],
    ['Sports', remark.sports],
    ['Interest', remark.interest],
  ]

  return (
    <MasterDetail
      className="min-h-[520px]"
      listTitle="Monthly reports"
      list={reports.map((r) => (
        <MasterListItem key={r.id} selected={r.id === report.id} onClick={() => setSelectedId(r.id)}>
          <span className="flex size-10 shrink-0 items-center justify-center rounded-control bg-stu-tint text-stu">
            <FileText className="size-5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-ink">{formatMonthYear(r.month)}</span>
            <span className="block text-xs text-ink3">Published {formatDate(parseISODate(r.publishedOn))}</span>
          </span>
          {daysBetween(r.publishedOn, TODAY_ISO) <= 7 && <StatusPill size="sm">New</StatusPill>}
        </MasterListItem>
      ))}
      detail={
        <article className="flex flex-col gap-6 p-6">
          <header className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5">
            <div className="flex items-center gap-4">
              <Avatar name={fullName(child)} size="lg" />
              <div>
                <p className="text-xs font-bold tracking-wide text-stu uppercase">Progress report</p>
                <h3 className="text-xl font-bold text-ink">{fullName(child)}</h3>
                <p className="text-sm text-ink3">
                  Class {sectionLabel(child.sectionId)} · Roll {child.rollNo} · {formatMonthYear(report.month)}
                </p>
              </div>
            </div>
            <Button onClick={() => toast.success('Report downloaded', { description: `${report.title}, ${fullName(child)} (PDF)` })}>
              <Download />
              Download PDF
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
            <h4 className="mb-2 text-sm font-bold text-ink">Teacher observation</h4>
            <blockquote className="rounded-card border-l-4 border-stu bg-stu-tint px-4 py-3 text-sm text-ink2">“{remark.observation}”</blockquote>
          </section>

          {teacher && (
            <footer className="flex items-center gap-3 border-t border-line pt-4">
              <Avatar name={teacher.name} size="sm" />
              <div>
                <p className="text-sm font-semibold text-ink">{teacher.name}, Class teacher</p>
                <p className="text-xs text-ink3">Signed {formatDate(parseISODate(report.publishedOn))}</p>
              </div>
            </footer>
          )}
        </article>
      }
    />
  )
}
