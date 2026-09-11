import { Link } from 'react-router-dom'
import { formatDate } from '@/lib/format'
import { academicYears, school, TODAY } from '@/mock'
import { ROLE_PROFILES, useDataStore, useSession, type AppRole } from '@/store'
import { useT } from '@/i18n'
import { toast, UserMenu } from '@/components/app'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { GlobalSearch } from './GlobalSearch'
import { Notifications } from './Notifications'

export function TopBar({ role }: { role: AppRole }) {
  const t = useT('shell')
  const year = useSession((s) => s.academicYear)
  const setYear = useSession((s) => s.setAcademicYear)
  // Settings → School profile edits the name and logo shown here.
  const profile = useDataStore((s) => s.schoolProfile)

  return (
    <header className="flex h-[60px] shrink-0 items-center gap-4 border-b border-line bg-paper px-4">
      <div className="flex shrink-0 items-center gap-3">
        <Link to={ROLE_PROFILES[role].home} className="flex items-center gap-2.5 rounded-control">
          <img src={profile.logoUrl} alt="" className="size-8 object-contain" />
          <span className="text-sm font-bold whitespace-nowrap text-ink">{profile.name}</span>
        </Link>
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

      <div className="flex min-w-0 flex-1 justify-center">
        <GlobalSearch role={role} />
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <span className="px-2 text-sm font-medium whitespace-nowrap text-ink2">{formatDate(TODAY, { year: true })}</span>
        <Notifications role={role} />
        <UserMenu />
      </div>
    </header>
  )
}
