import { useNavigate } from 'react-router-dom'
import { Lock } from 'lucide-react'
import { useSession } from '@/store'
import { EmptyState } from '@/components/app'
import { visibleNav } from '@/components/shell/nav'

/**
 * Shown in place of pay figures (HR payroll and salary structures, a staff profile's Payroll tab) while Settings → Roles &
 * permissions → "HM can see salaries" is off. See canSeeSalaries in '@/mock'; the accountant always sees pay.
 */
export function SalariesHidden() {
  const navigate = useNavigate()
  const role = useSession((s) => s.currentRole)
  const activeModules = useSession((s) => s.activeModules)
  const canOpenSettings = role ? visibleNav(role, activeModules).some((g) => g.items.some((i) => i.to === '/admin/settings')) : false
  return (
    <EmptyState
      module="hr"
      icon={Lock}
      title="Salary figures are hidden"
      description={
        canOpenSettings
          ? '"HM can see salaries" is switched off in Roles & permissions. Switch it on to see pay here; the accountant still sees payroll.'
          : 'Salary figures are limited to the accountant. Ask the office administrator if you need them.'
      }
      action={canOpenSettings ? { label: 'Open Roles & permissions', onClick: () => navigate('/admin/settings?section=roles') } : undefined}
    />
  )
}
