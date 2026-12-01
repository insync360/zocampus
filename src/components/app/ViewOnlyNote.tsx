import { Eye } from 'lucide-react'
import type { Action } from '@shared/permissions'
import { useCan } from '@/lib/permissions'

/** Says a page is for looking only, to a role that may open it but not do `action` there (the API refuses its changes). */
export function ViewOnlyNote({ action, what }: { action: Action; what: string }) {
  if (useCan(action)) return null
  return (
    <p className="mb-4 flex items-center gap-2 rounded-control bg-paper px-4 py-2.5 text-sm text-ink2 ring-1 ring-line ring-inset">
      <Eye className="size-4 shrink-0 text-ink3" aria-hidden />
      {/* i18n-ignore: office pages are in English */}
      You can view {what} here. Your role can't change it, so nothing you edit will be saved.
    </p>
  )
}
