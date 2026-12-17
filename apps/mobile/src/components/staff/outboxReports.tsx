// What happened to writes the outbox sent in the background (on reconnect, on opening the app, every 30 s). A register
// someone else marked first, a write the server refused, and one that waited too long are told to the person, naming
// the register (or the check-in), and stay on screen until dismissed. Writes a screen is still waiting on are told by
// that screen instead (isAnsweredOnScreen).
import { useEffect } from 'react'
import { StyleSheet, View } from 'react-native'
import { create } from 'zustand'
import { ApiError } from '@shared/api/client'
import type { DrainOutcome, OutboxItem } from '@shared/outbox'
import { formatTime, parseISODate, formatDate } from '@shared/format'
import { isAnsweredOnScreen } from '../../data/staff/attendance'
import { refusalCode } from '../../data/staff/hostelView'
import { onOutboxFlushed, useOutboxState } from '../../data/staff/outbox'
import { t as translate, useT, type TFunction } from '../../i18n'
import { visitRefusedText } from '../admissions/visitText'
import { colors, radii } from '../../theme'
import { Button, Text, useToast } from '../../ui'

/** The words for one background outcome, or null when there is nothing to tell (sent, still waiting). */
export function describeOutcome(outcome: DrainOutcome<OutboxItem>, t: TFunction): string | null {
  const { item } = outcome
  if (item.kind === 'visit') return describeVisitOutcome(outcome)
  if (item.kind === 'rollcall') return describeRollcallOutcome(outcome)
  if (outcome.kind === 'sent' || outcome.kind === 'resolved' || outcome.kind === 'kept') return null
  const register = item.label ?? t('native.staff.outbox.aRegister')
  const reason = (e: unknown) => (e instanceof ApiError && e.message ? ` ${e.message}` : '')
  switch (item.kind) {
    case 'register':
      if (outcome.kind === 'taken') {
        const details = (outcome.error.details ?? {}) as { markedBy?: string | null; markedAt?: string | null }
        return t('native.staff.outbox.taken', {
          register,
          name: details.markedBy ?? t('mark.theTeacher'),
          time: details.markedAt ? formatTime(details.markedAt) : '—',
        })
      }
      if (outcome.kind === 'expired') return `${t('mark.notSent', { register })}. ${t('mark.expiredDesc')}`
      return `${t('mark.notSent', { register })}.${reason(outcome.error)}`
    case 'correction':
      if (outcome.kind === 'expired')
        return `${t('native.staff.outbox.correctionRefused', { register })} ${t('native.staff.outbox.expired')}`
      return `${t('native.staff.outbox.correctionRefused', { register })}${outcome.kind === 'refused' ? reason(outcome.error) : ''}`
    case 'checkIn':
    case 'checkOut': {
      const failed = t(item.kind === 'checkIn' ? 'today.checkInFailed' : 'today.checkOutFailed')
      const date = /^\d{4}-\d{2}-\d{2}$/.test(item.target) ? formatDate(parseISODate(item.target)) : item.target
      if (outcome.kind === 'expired') return `${failed} (${date}). ${t('native.staff.outbox.expired')}`
      const notToday =
        outcome.kind === 'refused' &&
        outcome.error instanceof ApiError &&
        (outcome.error.details as { reason?: unknown } | undefined)?.reason === 'not_today'
      if (notToday) return t('native.staff.outbox.checkInNotToday', { date })
      return `${failed} (${date}).${outcome.kind === 'refused' ? reason(outcome.error) : ''}`
    }
  }
}

/**
 * An admissions visit sent in the background: "already with <name>" when the family was someone else's, or why it was
 * refused (it is kept on the phone as stuck, src/data/staff/visitOutbox.ts). Visits never expire.
 */
function describeVisitOutcome(outcome: DrainOutcome<OutboxItem>): string | null {
  const n = (key: string, vars?: Record<string, string>) => translate('native', key, vars)
  if (outcome.kind === 'sent') {
    const owner = (outcome.result as { duplicateOwnerName?: string | null } | undefined)?.duplicateOwnerName
    return owner ? n('admissions.duplicate', { name: owner }) : null
  }
  if (outcome.kind === 'refused')
    return `${n('admissions.visitNotSent', { family: outcome.item.label ?? '' })} ${visitRefusedText(outcome.error, n)}`
  return null
}

/**
 * A hostel roll call sent in the background: why it was refused (nothing of it was saved), or, when it went in, that
 * the office had already corrected some of its boarders (their corrected marks stand). The screen shows each boarder.
 */
export function describeRollcallOutcome(outcome: DrainOutcome<OutboxItem>): string | null {
  const n = (key: string, vars?: Record<string, string>) => translate('native', key, vars)
  const rollcall = outcome.item.label ?? n('hostel.aRollcall')
  if (outcome.kind === 'sent') {
    const stale = (outcome.result as { stale?: string[] } | undefined)?.stale ?? []
    return stale.length ? n('hostel.staleReport', { rollcall }) : null
  }
  if (outcome.kind !== 'refused' && outcome.kind !== 'expired') return null
  const code = outcome.kind === 'refused' ? refusalCode(outcome.error) : 'refused'
  const why =
    code === 'refused'
      ? outcome.kind === 'refused' && outcome.error instanceof ApiError && outcome.error.message
        ? outcome.error.message
        : ''
      : n(`hostel.reason.${code}`)
  return [n('hostel.notSent', { rollcall }), why].filter(Boolean).join(' ')
}

interface Report {
  id: string
  text: string
}

export const useOutboxReports = create<{
  reports: Report[]
  add: (r: Report) => void
  dismiss: (id: string) => void
  clear: () => void
}>()((set) => ({
  reports: [],
  add: (r) => set((s) => ({ reports: [...s.reports.filter((x) => x.id !== r.id), r] })),
  dismiss: (id) => set((s) => ({ reports: s.reports.filter((x) => x.id !== id) })),
  clear: () => set({ reports: [] }),
}))

/** Mounted once by the staff layout: turns each background flush's refusals into reports (and a toast). */
export function useOutboxReporter(): void {
  const t = useT('teacher')
  const toast = useToast()
  const who = useOutboxState((s) => (s.identity ? `${s.identity.userId}@${s.identity.schoolId}` : null))
  // Reports belong to the person they were about: another sign-in (or a sign-out) starts clean.
  useEffect(() => useOutboxReports.getState().clear(), [who])
  useEffect(
    () =>
      onOutboxFlushed((result) => {
        let first: { text: string; kind: 'info' | 'error' } | null = null
        for (const outcome of result.outcomes) {
          if (isAnsweredOnScreen(outcome.item.id)) continue
          const text = describeOutcome(outcome, t)
          if (!text) continue
          useOutboxReports.getState().add({ id: outcome.item.id, text })
          // Only a visit added to someone else's family is told after a send: news, not a failure.
          first ??= { text, kind: outcome.kind === 'sent' ? 'info' : 'error' }
        }
        if (first) toast.show(first.text, first.kind)
      }),
    [t, toast],
  )
}

/** The reports still to read, each with Close. Shown with the outbox banner. */
export function OutboxReports() {
  const c = useT('common')
  const reports = useOutboxReports((s) => s.reports)
  const dismiss = useOutboxReports((s) => s.dismiss)
  if (!reports.length) return null
  return (
    <View style={styles.list} accessibilityLiveRegion="polite">
      {reports.map((r) => (
        <View key={r.id} style={styles.report} accessibilityRole="alert">
          <Text variant="body" style={styles.text}>
            {r.text}
          </Text>
          <Button tone="secondary" label={c('close')} onPress={() => dismiss(r.id)} />
        </View>
      ))}
    </View>
  )
}

const styles = StyleSheet.create({
  list: { gap: 8 },
  report: {
    gap: 8,
    padding: 12,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.bad,
    backgroundColor: colors.paper,
  },
  text: { flexShrink: 1 },
})
