import { useLocation, useNavigate } from 'react-router-dom'
import { ChevronDown, Download, Languages, LifeBuoy, LogOut, Repeat, ShieldCheck } from 'lucide-react'
import { isDevMode } from '@/lib/dev'
import { APP_IDENTITY, playStoreUrl } from '@shared/appIdentity'
import { installRoute } from '@/lib/install'
import { installPlatform, isStandalone, promptInstall, useCanInstall } from '@/lib/pwa'
import { getChildrenOf, sectionLabel } from '@/mock'
import type { SchoolRole } from '@shared/auth'
import { helpPath } from '@shared/support'
import { authApi } from '@/lib/authApi'
import { homeForCurrentRole, refreshServerSession, signOutEverywhere, useSession } from '@/store'
import { isConsoleRole, LANGUAGE_NAME, LANGUAGES, translate, useT, type Lang } from '@/i18n'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Avatar } from './Avatar'
import { toast } from './Toast'

/**
 * Signed-in user with a dropdown: language (applies instantly to the parent and staff portals and is remembered
 * per user; the console stays in English), "Install app" (Prompt 34), the person's other real roles (Prompt 5),
 * "Switch role" to any demo role (development builds, or `?dev=1`) and sign out, which ends the server session.
 */
export function UserMenu() {
  const t = useT('shell')
  const privacy = useT('privacy')
  const user = useSession((s) => s.currentUser)
  const role = useSession((s) => s.currentRole)
  const language = useSession((s) => s.language)
  const setLanguage = useSession((s) => s.setLanguage)
  const source = useSession((s) => s.source)
  const serverRole = useSession((s) => s.serverRole)
  const serverRoles = useSession((s) => s.serverRoles)
  const canInstall = useCanInstall()
  const navigate = useNavigate()
  const location = useLocation()
  if (!user || !role) return null

  const console = isConsoleRole(role)
  const title =
    user.kind === 'guardian'
      ? t('parentOf', { children: getChildrenOf(user.id).map((c) => `${c.firstName} (${sectionLabel(c.sectionId)})`).join(t('and')) })
      : user.title

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-left hover:bg-paper2">
        <Avatar name={user.name} size="sm" />
        <span className="hidden min-w-0 sm:block">
          <span className="block max-w-40 truncate text-sm leading-tight font-semibold text-ink">{user.name}</span>
          <span className="block max-w-40 truncate text-xs leading-tight text-ink3">
            {t(`role.${source === 'server' && serverRole ? serverRole : role}`)}
          </span>
        </span>
        <ChevronDown className="size-4 text-ink3" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel className="font-normal">
          <p className="font-semibold text-ink">{user.name}</p>
          <p className="text-xs text-ink3">{title}</p>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="flex items-center gap-2 text-xs font-semibold text-ink3">
          <Languages className="size-3.5" aria-hidden />
          {t('language')}
        </DropdownMenuLabel>
        {console && <p className="px-2 pb-1.5 text-[11px] leading-snug text-ink3">{t('consoleEnglish')}</p>}
        <DropdownMenuRadioGroup
          value={language}
          onValueChange={(v) => {
            const next = v as Lang
            setLanguage(next)
            // In the new language, so the confirmation reads the way the screen now does.
            toast.info(translate('shell', 'languageSet', { language: LANGUAGE_NAME[next] }, console ? 'en' : next))
          }}
        >
          {LANGUAGES.map((l) => (
            <DropdownMenuRadioItem key={l.value} value={l.value} lang={l.value}>
              {l.name}
              {l.value !== 'en' && <span className="ml-auto text-xs text-ink3">{l.english}</span>}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        {/* Hidden once School OS is already running as an installed app. */}
        {!isStandalone() && (
          <DropdownMenuItem
            onSelect={async () => {
              // Prompt 38: the same routes as the banner (src/lib/install.ts), without its timing.
              const route = installRoute({
                platform: installPlatform(),
                installed: false,
                canPrompt: canInstall,
                playStoreLive: APP_IDENTITY.playStoreLive,
              })
              if (route === 'play') window.open(playStoreUrl(), '_blank', 'noopener')
              else if (route === 'browser') {
                if (await promptInstall()) toast.success(t('installed'))
              } else toast.info(t('installApp'), { description: route === 'ios' ? t('install.iosHint') : t('installHint') })
            }}
          >
            <Download />
            {t('installApp')}
          </DropdownMenuItem>
        )}
        {/* The person's real roles at this school (AUTH-5). */}
        {source === 'server' &&
          serverRoles
            .filter((r) => r !== serverRole)
            .map((r: SchoolRole) => (
              <DropdownMenuItem
                key={r}
                onSelect={async () => {
                  try {
                    await authApi.switchRole(r)
                    await refreshServerSession()
                    navigate(homeForCurrentRole())
                    toast.success(t('roleSwitched', { role: t(`role.${r}`) }))
                  } catch {
                    toast.error(translate('auth', 'error.generic'))
                  }
                }}
              >
                <Repeat />
                {t('switchToRole', { role: t(`role.${r}`) })}
              </DropdownMenuItem>
            ))}
        {isDevMode() && (
          <DropdownMenuItem onSelect={() => navigate('/switch')}>
            <Repeat />
            {t('switchRole')}
            <span className="ml-auto text-[10px] font-bold tracking-wide text-ink3 uppercase">{t('dev')}</span>
          </DropdownMenuItem>
        )}
        {/* Prompt 35: a parent's consent choices, requests about their data, and the grievance officer. */}
        {role === 'parent' && (
          <DropdownMenuItem onSelect={() => navigate('/parent/privacy')}>
            <ShieldCheck />
            {privacy('menu.myData')}
          </DropdownMenuItem>
        )}
        {/* Prompt 33: tickets with the School OS team, for everyone on the staff (parents ask the school). */}
        {role !== 'parent' && (
          <DropdownMenuItem onSelect={() => navigate(helpPath(role), { state: { from: location.pathname } })}>
            <LifeBuoy />
            {t('help')}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={async () => {
            // Ends the server session too, not just this browser's copy.
            await signOutEverywhere()
            navigate(isDevMode() ? '/switch' : '/sign-in')
            toast.info(t('signedOut'))
          }}
        >
          <LogOut />
          {t('signOut')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
