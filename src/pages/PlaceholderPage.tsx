import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { formatDateLong } from '@/lib/format'
import { getSubject, sectionLabel, TODAY } from '@/mock'
import { ROLE_PROFILES, useSession } from '@/store'
import { useT, type ShellKey } from '@/i18n'
import { EmptyState, PageHeader } from '@/components/app'
import { visibleNav } from '@/components/shell/nav'

/** Stand-in for every portal route until its screen is built. Routes outside the role's menu go home. */
export default function PlaceholderPage() {
  const t = useT('ui')
  const s = useT('shell')
  const role = useSession((s) => s.currentRole)
  const activeModules = useSession((s) => s.activeModules)
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  if (!role) return <Navigate to="/switch" replace />

  // Deep links preselect a class, e.g. ?section=sec-10a&subject=sub-mat&tab=syllabus.
  const section = params.get('section')
  const subject = params.get('subject')
  const context = section
    ? [
        t('placeholder.for', { section: sectionLabel(section) }),
        subject && getSubject(subject)?.name,
        params.get('tab'),
        params.get('compose') && t('placeholder.new'),
      ]
        .filter(Boolean)
        .join(' · ')
    : undefined

  const groups = visibleNav(role, activeModules)
  const items = groups.flatMap((g) => g.items)
  const item = items.find((i) => i.to === pathname.replace(/\/+$/, ''))
  // Fall back to the first visible item, not the profile home: the home itself may be hidden (e.g. Fees with Finance off).
  if (!item) return <Navigate to={items[0]?.to ?? ROLE_PROFILES[role].home} replace />

  // Menu labels come from the shell namespace, like the sidebar.
  const labelOf = (i: { label: string; labelKey?: ShellKey }) => (i.labelKey ? s(i.labelKey) : i.label)
  const home = items[0]
  const isHome = item.to === home.to
  const label = labelOf(item)

  return (
    <>
      <PageHeader title={label} subtitle={isHome ? formatDateLong(TODAY) : context} module={item.module} />
      <EmptyState
        icon={item.icon}
        module={item.module}
        title={t('placeholder.title')}
        description={isHome ? t('placeholder.homeBody', { label }) : t('placeholder.body', { label })}
        action={
          isHome
            ? { label: t('placeholder.styleguide'), onClick: () => navigate('/styleguide') }
            : { label: t('placeholder.backTo', { label: labelOf(home) }), onClick: () => navigate(home.to) }
        }
      />
    </>
  )
}
