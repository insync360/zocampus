import { useNavigate } from 'react-router-dom'
import { ChevronDown, Languages, LogOut, Repeat } from 'lucide-react'
import { ROLE_PROFILES, useSession, type UiLanguage } from '@/store'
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

const LANGUAGES: Record<UiLanguage, string> = { en: 'English', hi: 'हिन्दी', kn: 'ಕನ್ನಡ' }

/** Signed-in user with a dropdown: language (UI only), "Switch role" (development builds only) and sign out. */
export function UserMenu() {
  const user = useSession((s) => s.currentUser)
  const role = useSession((s) => s.currentRole)
  const language = useSession((s) => s.language)
  const setLanguage = useSession((s) => s.setLanguage)
  const signOut = useSession((s) => s.signOut)
  const navigate = useNavigate()
  if (!user || !role) return null

  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-left hover:bg-paper2">
        <Avatar name={user.name} size="sm" />
        <span className="hidden min-w-0 sm:block">
          <span className="block max-w-40 truncate text-sm leading-tight font-semibold text-ink">{user.name}</span>
          <span className="block text-xs leading-tight text-ink3">{ROLE_PROFILES[role].label}</span>
        </span>
        <ChevronDown className="size-4 text-ink3" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="font-normal">
          <p className="font-semibold text-ink">{user.name}</p>
          <p className="text-xs text-ink3">{user.title}</p>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="flex items-center gap-2 text-xs font-semibold text-ink3">
          <Languages className="size-3.5" aria-hidden />
          Language
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={language}
          onValueChange={(v) => {
            setLanguage(v as UiLanguage)
            toast.info(`Language set to ${LANGUAGES[v as UiLanguage]}`, { description: 'Translations arrive in a later step.' })
          }}
        >
          {(Object.keys(LANGUAGES) as UiLanguage[]).map((l) => (
            <DropdownMenuRadioItem key={l} value={l} lang={l}>
              {LANGUAGES[l]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        {import.meta.env.DEV && (
          <DropdownMenuItem onSelect={() => navigate('/switch')}>
            <Repeat />
            Switch role
            <span className="ml-auto text-[10px] font-bold tracking-wide text-ink3 uppercase">Dev</span>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={() => {
            signOut()
            navigate('/switch')
            toast.info('Signed out')
          }}
        >
          <LogOut />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
