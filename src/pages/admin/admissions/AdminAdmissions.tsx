import { useState } from 'react'
import { Plus } from 'lucide-react'
import { school } from '@/mock'
import { useLiveData } from '@/store'
import { LoadGate } from '@/data/LoadGate'
import { admissionsTabs, admitAvailable, type AdmissionsTab } from '@/data/admissions/view'
import { EmptyState, PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { Button } from '@/components/ui/button'
import { PipelineTab } from './PipelineTab'
import { EnquiriesTab } from './EnquiriesTab'
import { SeatsTab } from './SeatsTab'
import { AnalyticsTab } from './AnalyticsTab'
import { VisitsTab } from './VisitsTab'
import { ScoreboardTab } from './ScoreboardTab'
import { EnquiryPanel } from './EnquiryPanel'
import { AdmitDialog } from './AdmitDialog'
import { LostDialog } from './LostDialog'
import { NewEnquiryPanel } from './NewEnquiryPanel'
import { AdmissionsProvider, useAdmissions } from './source'

type Target = { id?: string; open: boolean }

const TAB_LABEL: Record<AdmissionsTab, string> = {
  pipeline: 'Pipeline',
  enquiries: 'Enquiries',
  visits: 'Visits',
  scoreboard: 'Scoreboard',
  seats: 'Seats',
  analytics: 'Analytics',
}

/**
 * /admin/admissions, the admissions CRM. Tabs live in ?tab=; ?stage=<stage> highlights that pipeline column
 * (the dashboard's admissions funnel links here). A real school's leads come from the API (Phase 4: field visits);
 * the demo school stays on the mock (./source.tsx).
 */
export default function AdminAdmissions() {
  return <AdmissionsProvider render={(loader) => <LoadGate loader={loader}>{<AdmissionsScreen />}</LoadGate>} />
}

function AdmissionsScreen() {
  useLiveData()
  const view = useAdmissions()
  const { real } = view
  const tabs = admissionsTabs(view)
  const [param, setTab] = useTabParam('pipeline')
  const tab = (tabs as string[]).includes(param) ? (param as AdmissionsTab) : 'pipeline'
  const [detail, setDetail] = useState<Target>({ open: false })
  const [admit, setAdmit] = useState<Target>({ open: false })
  const [lose, setLose] = useState<Target>({ open: false })
  const [adding, setAdding] = useState(false)

  const all = view.getEnquiries()
  const open = all.filter((e) => e.stage !== 'admitted' && e.stage !== 'lost').length
  const openDetail = (id: string) => setDetail({ id, open: true })
  const openAdmit = (id: string) => setAdmit({ id, open: true })
  const openLose = (id: string) => setLose({ id, open: true })

  return (
    <>
      <PageHeader
        title="Admissions"
        subtitle={real ? `${open} open enquiries` : `Admission season ${school.academicYear} · ${open} open enquiries`}
        actions={
          <Button onClick={() => setAdding(true)}>
            <Plus />
            New enquiry
          </Button>
        }
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          {tabs.map((t) => (
            <TabsTrigger key={t} value={t} count={t === 'pipeline' ? open : t === 'enquiries' ? all.length : undefined}>
              {TAB_LABEL[t]}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="pipeline">
          <PipelineTab onOpen={openDetail} onAdmit={openAdmit} onLose={openLose} />
        </TabsContent>
        <TabsContent value="enquiries">
          <EnquiriesTab onOpen={openDetail} onNew={() => setAdding(true)} />
        </TabsContent>
        {tabs.includes('visits') && (
          <TabsContent value="visits">
            <VisitsTab onOpenLead={openDetail} />
          </TabsContent>
        )}
        {tabs.includes('scoreboard') && (
          <TabsContent value="scoreboard">
            <ScoreboardTab />
          </TabsContent>
        )}
        <TabsContent value="seats">{real ? <ComingSoon what="Seats" /> : <SeatsTab />}</TabsContent>
        <TabsContent value="analytics">{real ? <ComingSoon what="Analytics" /> : <AnalyticsTab />}</TabsContent>
      </Tabs>

      <EnquiryPanel
        enquiryId={detail.id}
        open={detail.open}
        onOpenChange={(o) => setDetail((d) => ({ ...d, open: o }))}
        onAdmit={openAdmit}
        onLose={openLose}
      />
      {admitAvailable(real) && <AdmitDialog enquiryId={admit.id} open={admit.open} onOpenChange={(o) => setAdmit((a) => ({ ...a, open: o }))} />}
      <LostDialog enquiryId={lose.id} open={lose.open} onOpenChange={(o) => setLose((l) => ({ ...l, open: o }))} />
      <NewEnquiryPanel open={adding} onOpenChange={setAdding} />
    </>
  )
}

/** Seats and Analytics for a real school until v1.1. */
function ComingSoon({ what }: { what: string }) {
  return (
    <EmptyState
      module="adm"
      title={`${what} is coming soon`}
      description="Seats by class and the admissions analytics come in the next Admissions update. Pipeline, Enquiries, Visits and Scoreboard work now."
    />
  )
}
