import { RefreshCw } from 'lucide-react'
import { useT } from '@/i18n'
import { applyUpdate, useUpdateState } from '@/lib/pwa'
import { Button } from '@/components/ui/button'

/**
 * "Update available" (Prompt 38): a newer build of the app is ready and this page still runs the older one. The
 * person picks the moment, because "Update" reloads the page (they may be half-way through a register). Mounted once
 * in main.tsx, so it also shows on the sign-in page; never printed. The rules are src/lib/swUpdate.ts.
 */
export function UpdatePrompt() {
  const t = useT('shell')
  const state = useUpdateState()
  if (state === 'none') return null
  const updating = state === 'updating'
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="update-prompt"
      // Above the phone's bottom tabs (64px) and its safe area; a corner card on wider screens.
      className="fixed inset-x-3 bottom-[calc(76px+env(safe-area-inset-bottom))] z-50 mx-auto flex max-w-md items-center gap-3 rounded-card border border-line bg-paper px-4 py-3 shadow-lg md:inset-x-auto md:right-6 md:bottom-6 print:hidden"
    >
      <RefreshCw className={updating ? 'size-4 shrink-0 animate-spin text-role' : 'size-4 shrink-0 text-role'} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold text-ink">{updating ? t('update.updating') : t('update.title')}</p>
        {!updating && <p className="text-xs text-ink2">{t('update.body')}</p>}
      </div>
      {!updating && (
        <Button size="sm" className="shrink-0" onClick={applyUpdate}>
          {t('update.action')}
        </Button>
      )}
    </div>
  )
}
