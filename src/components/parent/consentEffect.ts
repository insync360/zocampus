// What a parent is told about an optional use for a child (Prompt 35): on or off, and why, from the server's effect
// (shared/privacy.ts childConsentEffect: at least one parent agreed and no parent said no). Names only.
import type { ChildConsentView, ConsentState } from '@shared/privacy'
import type { TFunction } from '@/i18n'

type T = TFunction<'privacy'>

export function consentEffectLines(t: T, view: ChildConsentView | undefined, own: ConsentState | undefined): string[] {
  if (!view) return []
  if (view.allowed) return [t('effect.on')]
  const lines: string[] = []
  const ownNo = own?.decision === 'declined' || own?.decision === 'withdrawn'
  if (ownNo) lines.push(t('effect.youNo'))
  if (view.othersRefused.length) lines.push(t('effect.otherNo', { names: view.othersRefused.join(', ') }))
  if (!lines.length) {
    lines.push(t('effect.nobody'))
    if (view.othersNotAnswered.length) lines.push(t('effect.waiting', { names: view.othersNotAnswered.join(', ') }))
  }
  return lines
}
