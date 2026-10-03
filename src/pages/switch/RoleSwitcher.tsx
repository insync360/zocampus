import type { CSSProperties } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { ArrowRight, Bell, BookOpen, IdCard, IndianRupee, Settings2, Users, type LucideIcon } from 'lucide-react'
import { ROLE_ACCENTS } from '@/lib/design'
import { isDevMode } from '@/lib/dev'
import { formatDateLong } from '@/lib/format'
import { school, TODAY } from '@/mock'
import { accentOf, ROLE_PROFILES, useSession, type AppRole } from '@/store'
import { StatusPill, toast } from '@/components/app'

const ORDER: AppRole[] = ['parent', 'teacher', 'principal', 'admin', 'accountant']
const ICONS: Record<AppRole, LucideIcon> = { parent: Users, teacher: BookOpen, principal: Bell, staff: IdCard, admin: Settings2, accountant: IndianRupee }

export default function RoleSwitcher() {
  const navigate = useNavigate()
  const signInAs = useSession((s) => s.signInAs)
  const currentRole = useSession((s) => s.currentRole)

  // Switching to any role is a development tool (Prompt 33): a production build shows it only with ?dev=1. Without
  // it, the way in is real sign-in (Prompt 5).
  if (!isDevMode()) return <Navigate to={currentRole ? ROLE_PROFILES[currentRole].home : '/sign-in'} replace />

  function choose(role: AppRole) {
    const profile = signInAs(role)
    toast.success(`Signed in as ${profile.user.name}`)
    navigate(profile.home)
  }

  return (
    <div className="min-h-screen bg-paper2">
      <div className="mx-auto flex max-w-7xl flex-col px-6 py-12">
        <header className="flex items-center gap-3">
          <img src={school.logoUrl} alt="" className="size-10" />
          <div>
            <p className="text-lg leading-tight font-extrabold tracking-tight">School OS</p>
            <p className="text-sm text-ink3">
              {school.name} · {formatDateLong(TODAY)}
            </p>
          </div>
        </header>

        <h1 className="mt-12 text-3xl font-extrabold tracking-tight text-ink">Who's using School OS?</h1>
        <p className="mt-2 text-ink3">Choose a role to explore. You can switch any time from the user menu.</p>

        <div className="mt-8 grid grid-cols-[repeat(auto-fit,minmax(180px,1fr))] gap-4">
          {ORDER.map((role) => {
            const profile = ROLE_PROFILES[role]
            const Icon = ICONS[role]
            const headline = role === 'parent' ? `${profile.user.name.split(' ').pop()} family` : profile.user.name
            return (
              <button
                key={role}
                type="button"
                onClick={() => choose(role)}
                style={{ '--accent': ROLE_ACCENTS[accentOf(role)].hex } as CSSProperties}
                className="group flex min-h-72 cursor-pointer flex-col rounded-card border border-line bg-paper p-6 text-left shadow-xs transition hover:-translate-y-0.5 hover:border-(--accent) hover:shadow-lg focus-visible:outline-(--accent)"
              >
                <span className="flex items-start justify-between gap-2">
                  <span className="flex size-12 items-center justify-center rounded-card bg-(--accent) text-white">
                    <Icon className="size-6" aria-hidden />
                  </span>
                  {currentRole === role && <StatusPill variant="good" size="sm">Current</StatusPill>}
                </span>
                <span className="mt-5 text-xs font-bold tracking-wider text-(--accent) uppercase">{profile.label}</span>
                <span className="mt-1 text-xl font-bold text-ink">{headline}</span>
                <span className="text-sm text-ink3">
                  {/* Keep class labels like "10-A" from breaking at the hyphen. */}
                  {profile.user.title.split(/(\(?\d+-[A-Z]\)?)/).map((part, i) =>
                    i % 2 ? (
                      <span key={i} className="whitespace-nowrap">
                        {part}
                      </span>
                    ) : (
                      part
                    ),
                  )}
                </span>
                <span className="mt-3 text-sm text-ink2">{profile.summary}</span>
                <span className="mt-auto flex items-center gap-1 pt-6 text-sm font-bold text-(--accent)">
                  Continue
                  <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden />
                </span>
              </button>
            )
          })}
        </div>

        <button
          type="button"
          onClick={() => choose('staff')}
          className="mt-4 flex w-fit cursor-pointer items-center gap-2 rounded-control px-1 text-sm text-ink2 hover:text-ink"
        >
          <IdCard className="size-4 text-role-teacher" aria-hidden />
          Also try: <span className="font-semibold">Non-teaching staff</span> · {ROLE_PROFILES.staff.user.name}, {ROLE_PROFILES.staff.user.title}
          {currentRole === 'staff' && <StatusPill variant="good" size="sm">Current</StatusPill>}
        </button>

        <footer className="mt-10 flex flex-wrap gap-x-6 gap-y-2 text-sm text-ink3">
          <span>Demo data only. Nothing leaves this browser.</span>
          <Link to="/sign-in?school=aarambh" className="font-semibold text-ink2 hover:text-ink hover:underline">
            Real sign-in (local API)
          </Link>
          <Link to="/styleguide" className="font-semibold text-ink2 hover:text-ink hover:underline">
            Design system
          </Link>
        </footer>
      </div>
    </div>
  )
}
