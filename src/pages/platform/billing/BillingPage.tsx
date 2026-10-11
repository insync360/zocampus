import { useOutletContext } from 'react-router-dom'
import { PageHeader, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import type { PlatformOutletContext } from '../PlatformShell'
import { BillingMonthTab } from './BillingMonthTab'
import { InvoicesTab } from './InvoicesTab'
import { SupplierSettingsTab } from './SupplierSettingsTab'

type Tab = 'month' | 'invoices' | 'supplier'

/**
 * /platform/billing (Prompt 32; BILL-3, BILL-4): the platform's GST invoices to schools. `?tab=month|invoices|supplier`;
 * the Month tab also reads `?month=YYYY-MM`. Owners issue, record payments and edit; support reads.
 */
export default function BillingPage() {
  const { user } = useOutletContext<PlatformOutletContext>()
  const owner = user.role === 'owner'
  const [tab, setTab] = useTabParam<Tab>('month')
  return (
    <>
      <PageHeader title="Billing" subtitle="GST invoices to schools, month by month (India time)" />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="month">Month</TabsTrigger>
          <TabsTrigger value="invoices">All invoices</TabsTrigger>
          <TabsTrigger value="supplier">Supplier details</TabsTrigger>
        </TabsList>
        <TabsContent value="month">
          <BillingMonthTab owner={owner} onOpenSupplier={() => setTab('supplier')} />
        </TabsContent>
        <TabsContent value="invoices">
          <InvoicesTab />
        </TabsContent>
        <TabsContent value="supplier">
          <SupplierSettingsTab owner={owner} />
        </TabsContent>
      </Tabs>
    </>
  )
}
