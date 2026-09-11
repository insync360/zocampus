import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { formatDateLong } from '@/lib/format'
import { getSubject, sectionLabel, TODAY } from '@/mock'
import { ROLE_PROFILES, useSession } from '@/store'
import { EmptyState, PageHeader } from '@/components/app'
import { visibleNav } from '@/components/shell/nav'

/** Stand-in for every portal route until its screen is built. Routes outside the role's menu go home. */
export default function PlaceholderPage() {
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
    ? [`For ${sectionLabel(section)}`, subject && getSubject(subject)?.name, params.get('tab'), params.get('compose') && 'new'].filter(Boolean).join(' · ')
    : undefined

  const groups = visibleNav(role, activeModules)
  const items = groups.flatMap((g) => g.items)
  const item = items.find((i) => i.to === pathname.replace(/\/+$/, ''))
  // Fall back to the first visible item, not the profile home: the home itself may be hidden (e.g. Fees with Finance off).
  if (!item) return <Navigate to={items[0]?.to ?? ROLE_PROFILES[role].home} replace />

  const home = items[0]
  const isHome = item.to === home.to

  return (
    <>
      <PageHeader title={item.label} subtitle={isHome ? formatDateLong(TODAY) : context} module={item.module} />
      <EmptyState
        icon={item.icon}
        module={item.module}
        title="Coming in the next step"
        description={isHome ? `${item.label} is built in the next prompt. Use the sidebar to look around.` : `The ${item.label} screen is built in a later prompt.`}
        action={isHome ? { label: 'Open the design system', onClick: () => navigate('/styleguide') } : { label: `Back to ${home.label}`, onClick: () => navigate(home.to) }}
      />
    </>
  )
}
