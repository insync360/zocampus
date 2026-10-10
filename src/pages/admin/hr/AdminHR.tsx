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
import type { Loader } from '@/data/loader'
import { useDataSource } from '@/data/source'
import { payrollRunsLoaded } from '@/data/payroll/read'
import { usePayrollConsoleLoader } from '@/data/payroll/loaders'
import { useCan } from '@/lib/permissions'

const TABS = ['leave', 'payroll', 'structures', 'claims', 'statutory', 'holidays']

/** /admin/hr (menu: Payroll): leave, payroll run, salary structures, claims, statutory filings and holidays. Tabs live in ?tab=. */
export default function AdminHR() {
  // Prompt 28: the staff directory, everyone's leave balances, every leave request and claim, and the holiday list.
  const loader = useHrConsoleLoader()
  // Prompt 29: payroll runs, salary templates and structures, only for a role that may see pay (the others get
  // "Salary figures are hidden" and nothing is fetched); the masked salary accounts for the office that runs payroll.
  // Not part of the page's gate: a payroll load that fails must not take Leave, Claims and Holidays with it. Only
  // the two pay tabs wait on it (below).
  const salaries = canSeeSalaries(useSession((s) => s.currentRole))
  const payroll = usePayrollConsoleLoader(salaries, useCan('payroll.manage'))
  return (
    <LoadGate loader={loader}>
      <AdminHRScreen payroll={payroll} />
    </LoadGate>
  )
}

function AdminHRScreen({ payroll }: { payroll: Loader }) {
  useLiveData()
  const apiSession = useDataSource() === 'api'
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
          // A real session says nothing about the month until the runs are known (and nothing to a role without pay).
          apiSession && (!salaries || !payrollRunsLoaded()) ? undefined : run?.status === 'processed' ? (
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
        <TabsContent value="payroll">
          {salaries ? (
            <LoadGate loader={payroll}>
              <PayrollTab />
            </LoadGate>
          ) : (
            <SalariesHidden />
          )}
        </TabsContent>
        <TabsContent value="structures">
          {salaries ? (
            <LoadGate loader={payroll}>
              <StructuresTab />
            </LoadGate>
          ) : (
            <SalariesHidden />
          )}
        </TabsContent>
        <TabsContent value="claims">
          <ClaimsTab />
        </TabsContent>
        {/* The statutory figures are pay: a real session shows them only to a role that may see salaries. */}
        <TabsContent value="statutory">{apiSession && !salaries ? <SalariesHidden /> : <StatutoryTab />}</TabsContent>
        <TabsContent value="holidays">
          <HolidaysTab />
        </TabsContent>
      </Tabs>
    </>
  )
}
