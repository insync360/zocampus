import { Link, useLocation } from 'react-router-dom'
import { formatDate } from '@/lib/format'
import { academicYears, school, TODAY } from '@/mock'
import { ROLE_PROFILES, useDataStore, useSession, type AppRole } from '@/store'
import { useT } from '@/i18n'
import { toast, UserMenu } from '@/components/app'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { GlobalSearch } from './GlobalSearch'
import { Notifications } from './Notifications'
import { ChildSwitcher } from './Sidebar'
import { findActiveItem, visibleNav } from './nav'

/**
 * 60px top bar. On phones (Prompt 34) it carries only the page title — or, for a parent, the child
 * switcher — plus the bell and the avatar; the year select, search and date return from `md` up.
 */
export function TopBar({ role }: { role: AppRole }) {
  const t = useT('shell')
  const year = useSession((s) => s.academicYear)
  const setYear = useSession((s) => s.setAcademicYear)
  const activeModules = useSession((s) => s.activeModules)
  const { pathname } = useLocation()
  // Settings → School profile edits the name and logo shown here.
  const profile = useDataStore((s) => s.schoolProfile)

  const active = findActiveItem(visibleNav(role, activeModules), pathname)
  const pageTitle = active ? (active.labelKey ? t(active.labelKey) : active.label) : profile.name

  return (
    <header className="flex h-[60px] shrink-0 items-center gap-2 border-b border-line bg-paper px-3 md:gap-4 md:px-4">
      <div className="flex shrink-0 items-center gap-3">
        <Link to={ROLE_PROFILES[role].home} className="flex items-center gap-2.5 rounded-control">
          <img src={profile.logoUrl} alt="" className="size-8 object-contain" />
          <span className="hidden text-sm font-bold whitespace-nowrap text-ink md:inline">{profile.name}</span>
        </Link>
        <div className="hidden md:block">
          <Select
            value={year}
            onValueChange={(v) => {
              setYear(v)
              toast.info(t('viewingYear', { year: v }), v === school.academicYear ? undefined : { description: t('demoYearOnly', { year: school.academicYear }) })
            }}
          >
            <SelectTrigger size="sm" aria-label={t('academicYear')} className="bg-paper font-semibold text-ink2">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {academicYears.map((y) => (
                <SelectItem key={y} value={y}>
                  {y}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Phones: the child switcher for parents, otherwise the page name. */}
      {role === 'parent' ? (
        <div className="min-w-0 flex-1 md:hidden">
          <ChildSwitcher compact />
        </div>
      ) : (
        <h2 className="min-w-0 flex-1 truncate text-base font-bold text-ink md:hidden">{pageTitle}</h2>
      )}

      <div className="hidden min-w-0 flex-1 justify-center md:flex">
        <GlobalSearch role={role} />
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <span className="hidden px-2 text-sm font-medium whitespace-nowrap text-ink2 lg:inline">{formatDate(TODAY, { year: true })}</span>
        <Notifications role={role} />
        <UserMenu />
      </div>
    </header>
  )
}
