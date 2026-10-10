import { formatMonthYear } from '@/lib/format'
import { canSeeSalaries, getAllClaims, getAllStaff, getPayrollRun, getPendingStaffLeave } from '@/mock'
import { useLiveData, useSession } from '@/store'
import { PageHeader, StatusPill, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { LeaveTab } from './LeaveTab'
import { PayrollTab } from './PayrollTab'
import { StructuresTab } from './StructuresTab'
import { ClaimsTab } from './ClaimsTab'
import { StatutoryTab } from './StatutoryTab'
import { HolidaysTab } from './HolidaysTab'
import { SalariesHidden } from './SalariesHidden'
import { OPEN_MONTH } from './meta'
import { LoadGate } from '@/data/LoadGate'
import { useHrConsoleLoader } from '@/data/hr/loaders'

const TABS = ['leave', 'payroll', 'structures', 'claims', 'statutory', 'holidays']

/** /admin/hr (menu: Payroll): leave, payroll run, salary structures, claims, statutory filings and holidays. Tabs live in ?tab=. */
export default function AdminHR() {
  // Prompt 28: the staff directory, everyone's leave balances, every leave request and claim, and the holiday list.
  const loader = useHrConsoleLoader()
  return (
    <LoadGate loader={loader}>
      <AdminHRScreen />
    </LoadGate>
  )
}

function AdminHRScreen() {
  useLiveData()
  const [param, setTab] = useTabParam('leave')
  const tab = TABS.includes(param) ? param : 'leave'
  const pendingLeave = getPendingStaffLeave().length
  const waitingClaims = getAllClaims().filter((c) => c.status === 'submitted').length
  const run = getPayrollRun(OPEN_MONTH)
  // Settings → Roles & permissions → "HM can see salaries" (the accountant always sees pay).
  const salaries = canSeeSalaries(useSession((s) => s.currentRole))

  return (
    <>
      <PageHeader
        module="hr"
        title="HR and payroll"
        subtitle={`${getAllStaff().length} staff · ${formatMonthYear(OPEN_MONTH)} payroll`}
        actions={
          run?.status === 'processed' ? (
            <StatusPill variant="good">{formatMonthYear(OPEN_MONTH)} locked</StatusPill>
          ) : (
            <StatusPill variant="warn">{formatMonthYear(OPEN_MONTH)} to run</StatusPill>
          )
        }
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="leave" count={pendingLeave || undefined}>
            Leave
          </TabsTrigger>
          <TabsTrigger value="payroll">Payroll run</TabsTrigger>
          <TabsTrigger value="structures">Salary structures</TabsTrigger>
          <TabsTrigger value="claims" count={waitingClaims || undefined}>
            Claims
          </TabsTrigger>
          <TabsTrigger value="statutory">Statutory</TabsTrigger>
          <TabsTrigger value="holidays">Holidays</TabsTrigger>
        </TabsList>
        <TabsContent value="leave">
          <LeaveTab />
        </TabsContent>
        <TabsContent value="payroll">{salaries ? <PayrollTab /> : <SalariesHidden />}</TabsContent>
        <TabsContent value="structures">{salaries ? <StructuresTab /> : <SalariesHidden />}</TabsContent>
        <TabsContent value="claims">
          <ClaimsTab />
        </TabsContent>
        <TabsContent value="statutory">
          <StatutoryTab />
        </TabsContent>
        <TabsContent value="holidays">
          <HolidaysTab />
        </TabsContent>
      </Tabs>
    </>
  )
}
