import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { formatDateLong } from '@/lib/format'
import { getAllAttendanceCorrections, TODAY } from '@/mock'
import { useLiveData } from '@/store'
import { PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { CorrectionsTab } from './CorrectionsTab'
import { MonthlyRegisterTab } from './MonthlyRegisterTab'
import { RegisterPanel } from './RegisterPanel'
import { StaffAttendanceTab } from './StaffAttendanceTab'
import { TodayTab } from './TodayTab'

/**
 * /admin/attendance: Today | Monthly register | Corrections | Staff (?tab=).
 * ?section=<id> opens that section's register in the marking panel; ?filter=unmarked shows only unmarked sections.
 */
export default function AdminAttendance() {
  useLiveData()
  const [tab, setTab] = useTabParam('today')
  const [params, setParams] = useSearchParams()
  const sectionParam = params.get('section')
  const unmarkedOnly = params.get('filter') === 'unmarked'
  const [panel, setPanel] = useState<{ sectionId: string; period?: number } | null>(null)

  // ?section= (dashboard "Mark now") opens the register straight away.
  useEffect(() => {
    if (sectionParam) setPanel({ sectionId: sectionParam })
  }, [sectionParam])

  const setParam = (key: string, value?: string) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        if (value) next.set(key, value)
        else next.delete(key)
        return next
      },
      { replace: true },
    )

  function closePanel() {
    setPanel(null)
    if (sectionParam) setParam('section')
  }

  return (
    <>
      <PageHeader title="Attendance" module="att" subtitle={`${formatDateLong(TODAY)} · registers, corrections and staff check-ins`} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="today">Today</TabsTrigger>
          <TabsTrigger value="register">Monthly register</TabsTrigger>
          <TabsTrigger value="corrections" count={getAllAttendanceCorrections().length}>
            Corrections
          </TabsTrigger>
          <TabsTrigger value="staff">Staff</TabsTrigger>
        </TabsList>
        <TabsContent value="today">
          <TodayTab unmarkedOnly={unmarkedOnly} onUnmarkedOnly={(on) => setParam('filter', on ? 'unmarked' : undefined)} onOpen={(sectionId, period) => setPanel({ sectionId, period })} />
        </TabsContent>
        <TabsContent value="register">
          <MonthlyRegisterTab />
        </TabsContent>
        <TabsContent value="corrections">
          <CorrectionsTab />
        </TabsContent>
        <TabsContent value="staff">
          <StaffAttendanceTab />
        </TabsContent>
      </Tabs>
      <RegisterPanel open={panel !== null} sectionId={panel?.sectionId ?? ''} period={panel?.period} onClose={closePanel} />
    </>
  )
}
