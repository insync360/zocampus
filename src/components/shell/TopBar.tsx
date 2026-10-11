import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Menu, XIcon } from 'lucide-react'
import { formatDate } from '@/lib/format'
import { useServerSchoolName } from '@/lib/schoolStatus'
import { academicYears, school } from '@/mock'
import { schoolTodayDate } from '@/data/attendance/today'
import { useDataSource } from '@/data/source'
import { useAcademicYears } from '@/data/years/loaders'
import { selectYear } from '@/data/years/select'
import { ROLE_PROFILES, useDataStore, useSession, type AppRole } from '@/store'
import { isConsoleRole, useT } from '@/i18n'
import { toast, UserMenu } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { GlobalSearch } from './GlobalSearch'
import { Notifications } from './Notifications'
import { ChildSwitcher, SidebarNav } from './Sidebar'
import { findActiveItem, visibleNav } from './nav'

/**
 * 60px top bar. On phones (Prompt 34) it carries only the page title — or, for a parent, the child
 * switcher — plus the bell and the avatar; the year select, search and date return from `md` up.
 * The console has too many menu items for bottom tabs, so on a phone it gets a menu button here that
 * opens the sidebar as a slide-over drawer (Prompt 35).
 */
export function TopBar({ role }: { role: AppRole }) {
  const t = useT('shell')
  const c = useT('common')
  const year = useSession((s) => s.academicYear)
  const setYear = useSession((s) => s.setAcademicYear)
  // Prompt 34: signed in, the select lists the school's own years (never the mock's) and choosing one reloads every
  // screen for that year; the dev switcher keeps the mock's list and its toast.
  const fromApi = useDataSource() === 'api'
  const schoolYears = useAcademicYears()
  const activeModules = useSession((s) => s.activeModules)
  const { pathname } = useLocation()
  const [menuOpen, setMenuOpen] = useState(false)
  // Settings → School profile edits the name and logo shown here.
  const profile = useDataStore((s) => s.schoolProfile)
  // Signed in, the school is the server's (never the demo profile's name); the dev switcher keeps the profile's.
  const serverName = useServerSchoolName()
  const schoolName = serverName ?? profile.name

  const active = findActiveItem(visibleNav(role, activeModules), pathname)
  const pageTitle = active ? (active.labelKey ? t(active.labelKey) : active.label) : schoolName
  const console = isConsoleRole(role)

  // A redirect (a switched-off module, say) changes the route without a click on a menu item.
  useEffect(() => setMenuOpen(false), [pathname])

  return (
    <header className="flex h-[60px] shrink-0 items-center gap-2 border-b border-line bg-paper px-3 md:gap-4 md:px-4">
      {console && (
        <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('openMenu')}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(true)}
            className="-ml-1 shrink-0 text-ink2 md:hidden"
          >
            <Menu className="size-5" />
          </Button>
          <SheetContent
            side="left"
            aria-describedby={undefined}
            showCloseButton={false}
            className="w-[280px] max-w-[85vw] gap-0 p-0 sm:max-w-[280px]"
          >
            <SheetHeader className="border-b border-line px-4 py-3 pr-12">
              <SheetTitle className="truncate text-sm font-bold text-ink">{schoolName}</SheetTitle>
            </SheetHeader>
            <SidebarNav role={role} onNavigate={() => setMenuOpen(false)} />
            <SheetClose className="absolute top-3 right-3 rounded-xs opacity-70 transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden">
              <XIcon className="size-4" />
              <span className="sr-only">{c('close')}</span>
            </SheetClose>
          </SheetContent>
        </Sheet>
      )}

      <div className="flex shrink-0 items-center gap-3">
        <Link to={ROLE_PROFILES[role].home} className="flex items-center gap-2.5 rounded-control">
          <img src={profile.logoUrl} alt="" className="size-8 object-contain" />
          <span className="hidden text-sm font-bold whitespace-nowrap text-ink md:inline">{schoolName}</span>
        </Link>
        {fromApi ? (
          schoolYears.loaded &&
          schoolYears.current &&
          (schoolYears.years.length < 2 ? (
            // One year to look at (other years are the office's): nothing to choose, so no menu to open.
            <span aria-label={t('academicYear')} className="hidden rounded-control border border-line px-3 py-1.5 text-sm font-semibold whitespace-nowrap text-ink2 md:inline">
              {schoolYears.current}
            </span>
          ) : (
            <div className="hidden md:block">
              <Select
                value={schoolYears.viewing?.label ?? schoolYears.current}
                onValueChange={(v) => {
                  selectYear(v === schoolYears.current ? null : v)
                  toast.info(t('viewingYear', { year: v }))
                }}
              >
                <SelectTrigger size="sm" aria-label={t('academicYear')} className="bg-paper font-semibold text-ink2">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {schoolYears.years.map((y) => (
                    <SelectItem key={y.id} value={y.label}>
                      {y.label} · {t(`year.${y.state}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ))
        ) : (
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
        )}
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
        <span className="hidden px-2 text-sm font-medium whitespace-nowrap text-ink2 lg:inline">{formatDate(schoolTodayDate(), { year: true })}</span>
        <Notifications role={role} />
        <UserMenu />
      </div>
    </header>
  )
}
