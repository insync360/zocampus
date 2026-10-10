import { useNavigate } from 'react-router-dom'
import { ArrowRight, Mail } from 'lucide-react'
import { cn } from '@/lib/utils'
import { MODULES } from '@/lib/design'
import { useDataStore, useLiveData } from '@/store'
import { ModuleChip, PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { Button } from '@/components/ui/button'
import { REPORT_GROUPS, REPORTS, reportAvailability } from './catalog'
import { useDataSource } from '@/data/source'
import { useIsRealSchool } from '@/lib/schoolStatus'
import { StatusPill } from '@/components/app'
import { ComplianceTab } from './ComplianceTab'

const TABS = ['library', 'compliance']

/** /admin/reports: the report library (grouped by module) and the compliance filings. ?tab=library|compliance. */
export default function AdminReports() {
  useLiveData()
  const navigate = useNavigate()
  const schedules = useDataStore((s) => s.reportSchedules)
  const [param, setTab] = useTabParam('library')
  const tab = TABS.includes(param) ? param : 'library'
  const fromApi = useDataSource() === 'api'
  const realSchool = useIsRealSchool()

  return (
    <>
      <PageHeader title="Reports" subtitle={fromApi ? 'Every report reads the same data as the screen it summarises. Exports are CSV files, and each one is recorded in the audit log.' : 'Every report reads the same data as the screen it summarises. Exports and emails are mocked.'} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="library" count={REPORTS.filter((r) => !r.hidden).length}>
            Library
          </TabsTrigger>
          <TabsTrigger value="compliance">Compliance</TabsTrigger>
        </TabsList>
        <TabsContent value="library">
          <div className="flex flex-col gap-6">
            {REPORT_GROUPS.map((g) => {
              const items = REPORTS.filter((r) => r.module === g.module && !r.hidden)
              return (
                <section key={g.module} aria-labelledby={`group-${g.module}`}>
                  <h2 id={`group-${g.module}`} className="mb-2 text-sm font-bold tracking-wide text-ink3 uppercase">
                    {g.label}
                  </h2>
                  <ul className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4">
                    {items.map((r) => {
                      const m = MODULES[r.module]
                      const schedule = realSchool ? undefined : schedules.find((s) => s.reportId === r.id)
                      const availability = realSchool ? reportAvailability(r.id) : { state: 'live' as const }
                      return (
                        <li key={r.id} data-report={r.id} className={cn('flex flex-col rounded-card p-4 ring-1 ring-inset', m.tint, m.ring)}>
                          <div className="flex items-start gap-3">
                            <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-control', m.bg)} aria-hidden>
                              <m.icon className="size-5 text-white" />
                            </span>
                            <div className="min-w-0">
                              <h3 className="text-sm font-bold text-ink">{r.title}</h3>
                              <p className="mt-0.5 text-xs text-ink2">{r.description}</p>
                            </div>
                          </div>
                          <div className="mt-auto flex items-center justify-between gap-2 pt-4">
                            {schedule ? (
                              <span className="flex items-center gap-1 text-xs text-ink2">
                                <Mail className="size-3.5" aria-hidden />
                                Emailed {schedule.frequency}
                              </span>
                            ) : availability.state !== 'live' ? (
                              <StatusPill variant="neutral" size="sm">
                                {availability.state === 'v1.1' ? 'Coming in v1.1' : 'Not available yet'}
                              </StatusPill>
                            ) : (
                              <ModuleChip module={r.module} />
                            )}
                            <Button size="sm" variant="outline" className="bg-paper" onClick={() => navigate(`/admin/reports/${r.id}`)} aria-label={`Open ${r.title}`}>
                              Open
                              <ArrowRight />
                            </Button>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                </section>
              )
            })}
          </div>
        </TabsContent>
        <TabsContent value="compliance">
          <ComplianceTab />
        </TabsContent>
      </Tabs>
    </>
  )
}
