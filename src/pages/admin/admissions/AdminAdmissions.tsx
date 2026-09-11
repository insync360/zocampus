import { useState } from 'react'
import { Plus } from 'lucide-react'
import { getEnquiries, school } from '@/mock'
import { useLiveData } from '@/store'
import { PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { Button } from '@/components/ui/button'
import { PipelineTab } from './PipelineTab'
import { EnquiriesTab } from './EnquiriesTab'
import { SeatsTab } from './SeatsTab'
import { AnalyticsTab } from './AnalyticsTab'
import { EnquiryPanel } from './EnquiryPanel'
import { AdmitDialog } from './AdmitDialog'
import { LostDialog } from './LostDialog'
import { NewEnquiryPanel } from './NewEnquiryPanel'

const TABS = ['pipeline', 'enquiries', 'seats', 'analytics']
type Target = { id?: string; open: boolean }

/**
 * /admin/admissions, the admissions CRM. Tabs live in ?tab=; ?stage=<stage> highlights that pipeline column
 * (the dashboard's admissions funnel links here).
 */
export default function AdminAdmissions() {
  useLiveData()
  const [param, setTab] = useTabParam('pipeline')
  const tab = TABS.includes(param) ? param : 'pipeline'
  const [detail, setDetail] = useState<Target>({ open: false })
  const [admit, setAdmit] = useState<Target>({ open: false })
  const [lose, setLose] = useState<Target>({ open: false })
  const [adding, setAdding] = useState(false)

  const all = getEnquiries()
  const open = all.filter((e) => e.stage !== 'admitted' && e.stage !== 'lost').length
  const openDetail = (id: string) => setDetail({ id, open: true })
  const openAdmit = (id: string) => setAdmit({ id, open: true })
  const openLose = (id: string) => setLose({ id, open: true })

  return (
    <>
      <PageHeader
        title="Admissions"
        subtitle={`Admission season ${school.academicYear} · ${open} open enquiries`}
        actions={
          <Button onClick={() => setAdding(true)}>
            <Plus />
            New enquiry
          </Button>
        }
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="pipeline" count={open}>
            Pipeline
          </TabsTrigger>
          <TabsTrigger value="enquiries" count={all.length}>
            Enquiries
          </TabsTrigger>
          <TabsTrigger value="seats">Seats</TabsTrigger>
          <TabsTrigger value="analytics">Analytics</TabsTrigger>
        </TabsList>
        <TabsContent value="pipeline">
          <PipelineTab onOpen={openDetail} onAdmit={openAdmit} onLose={openLose} />
        </TabsContent>
        <TabsContent value="enquiries">
          <EnquiriesTab onOpen={openDetail} onNew={() => setAdding(true)} />
        </TabsContent>
        <TabsContent value="seats">
          <SeatsTab />
        </TabsContent>
        <TabsContent value="analytics">
          <AnalyticsTab />
        </TabsContent>
      </Tabs>

      <EnquiryPanel
        enquiryId={detail.id}
        open={detail.open}
        onOpenChange={(o) => setDetail((d) => ({ ...d, open: o }))}
        onAdmit={openAdmit}
        onLose={openLose}
      />
      <AdmitDialog enquiryId={admit.id} open={admit.open} onOpenChange={(o) => setAdmit((a) => ({ ...a, open: o }))} />
      <LostDialog enquiryId={lose.id} open={lose.open} onOpenChange={(o) => setLose((l) => ({ ...l, open: o }))} />
      <NewEnquiryPanel open={adding} onOpenChange={setAdding} />
    </>
  )
}
