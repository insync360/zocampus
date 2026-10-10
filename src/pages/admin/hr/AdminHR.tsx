import { formatMonthYear } from '@/lib/format'
import { canSeeSalaries, getAllClaims, getAllStaff, getPayrollRun, getPendingStaffLeave, payrollOpenMonth } from '@/mock'
import { useLiveData, useSession } from '@/store'
import { PageHeader, StatusPill, Tabs, TabsContent, TabsList, TabsTrigger, useTabParam } from '@/components/app'
import { LeaveTab } from './LeaveTab'
import { PayrollTab } from './PayrollTab'
import { StructuresTab } from './StructuresTab'
import { ClaimsTab } from './ClaimsTab'
import { StatutoryTab } from './StatutoryTab'
import { HolidaysTab } from './HolidaysTab'
import { SalariesHidden } from './SalariesHidden'
import { LoadGate } from '@/data/LoadGate'
import { useHrConsoleLoader } from '@/data/hr/loaders'
import { combineLoaders } from '@/data/loader'
import { usePayrollConsoleLoader } from '@/data/payroll/loaders'
import { useCan } from '@/lib/permissions'

const TABS = ['leave', 'payroll', 'structures', 'claims', 'statutory', 'holidays']

/** /admin/hr (menu: Payroll): leave, payroll run, salary structures, claims, statutory filings and holidays. Tabs live in ?tab=. */
export default function AdminHR() {
  // Prompt 28: the staff directory, everyone's leave balances, every leave request and claim, and the holiday list.
  const loader = useHrConsoleLoader()
  // Prompt 29: payroll runs, salary templates and structures, only for a role that may see pay (the others get
  // "Salary figures are hidden" and nothing is fetched); the masked salary accounts for the office that runs payroll.
  const salaries = canSeeSalaries(useSession((s) => s.currentRole))
  const payroll = usePayrollConsoleLoader(salaries, useCan('payroll.manage'))
  return (
    <LoadGate loader={combineLoaders(loader, payroll)}>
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
  const OPEN_MONTH = payrollOpenMonth()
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
