// The Fees tab's account card (fees design, "Annual Fee Progress Card"): annual fee, paid and due, the progress bar
// with the next due's pill, the school's notes, and the way to pay (or why paying isn't offered).
import type { ApiFeeAccount } from '@shared/fee-setup'
import type { OnlinePayConfig } from '@shared/fee-online'
import { rupeesOfPaise } from '@shared/fee-ledger'
import { StyleSheet, View } from 'react-native'
import { duePill, nextDue, paidPercent, totalDuePaise } from '../../data/fees'
import { useT } from '../../i18n'
import { pColors, pSpace } from '../../parentTheme'
import { GlassCard, PButton, PText } from '../../ui/parent'
import { FeesNote, FeesPill, pillLabel } from './FeesBits'

export interface FeesSummaryCardProps {
  account: ApiFeeAccount
  config: OnlinePayConfig | undefined
  today: string
  dayMonth: (iso: string) => string
  /** A payment still being checked (for any child): Pay waits, and says for whom; onShow brings its card back. */
  pending: { childName: string | null; onShow?: () => void } | null
  onPay: () => void
}

export function FeesSummaryCard({ account, config, today, dayMonth, pending, onPay }: FeesSummaryCardProps) {
  const t = useT('parentCore')
  const c = useT('common')
  const due = totalDuePaise(account)
  const next = nextDue(account)
  const nextPill = next ? duePill(next.dueDate, today) : null
  const pct = paidPercent(account)
  return (
    <GlassCard style={styles.card}>
      <View testID="fee-summary" style={styles.card}>
        <View style={styles.figures}>
          <Figure label={t('fees.annualFee')} value={rupeesOfPaise(account.annualFeePaise)} />
          <Figure label={t('fees.paid')} value={rupeesOfPaise(account.paidPaise)} color={pColors.secondary} />
          <Figure label={c('fee.due')} value={rupeesOfPaise(due)} color={due > 0 ? pColors.error : pColors.onSurface} />
        </View>
        <View style={styles.progress}>
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={t('fees.progressLabel')}
            accessibilityValue={{ min: 0, max: 100, now: pct }}
            style={styles.track}
          >
            <View style={[styles.bar, { width: `${pct}%` }]} />
          </View>
          <View style={styles.between}>
            <PText variant="labelSm" tone="variant" tabular style={styles.grow}>
              {t('fees.pctPaid', { pct })}
            </PText>
            {due === 0 ? (
              <FeesPill tone="good" label={t('fees.allPaid')} />
            ) : nextPill ? (
              <FeesPill tone={nextPill.tone} label={pillLabel(nextPill, t, c)} />
            ) : null}
          </View>
        </View>
        <PText variant="body" tone="variant" tabular>
          {next
            ? t('fees.nextDue', { amount: rupeesOfPaise(next.remainingPaise), date: dayMonth(next.dueDate) })
            : t('fees.nothingMore')}
        </PText>
        {account.lateFeePaise > 0 ? (
          <PText variant="bodySm" tone="variant">
            {t('fees.lateFeesIncluded', { amount: rupeesOfPaise(account.lateFeePaise) })}
          </PText>
        ) : null}
        {account.advancePaise > 0 ? (
          <PText variant="bodySm" tone="variant">
            {t('fees.creditHeld', { amount: rupeesOfPaise(account.advancePaise) })}
          </PText>
        ) : null}
      </View>
      {due === 0 ? (
        <PText variant="labelLg" tone="good">
          {t('allFeesPaid')}
        </PText>
      ) : config?.enabled === false ? (
        <FeesNote>
          <PText variant="bodySm" tone="variant">
            {t('pay.atCounter')}
          </PText>
        </FeesNote>
      ) : config?.enabled ? (
        <View testID="pay-action" style={styles.action}>
          {pending ? (
            <FeesNote testID="pay-waits">
              <PText variant="bodySm" tone="variant">
                {pending.childName
                  ? t('native.fees.payWaitsFor', { name: pending.childName })
                  : t('native.fees.payWaitsAny')}
              </PText>
            </FeesNote>
          ) : null}
          <PButton label={t('payAmount', { amount: rupeesOfPaise(due) })} onPress={onPay} disabled={!!pending} />
          {pending?.onShow ? (
            <PButton tone="secondary" label={t('native.fees.showPayment')} onPress={pending.onShow} />
          ) : null}
        </View>
      ) : null}
    </GlassCard>
  )
}

function Figure({ label, value, color = pColors.onSurface }: { label: string; value: string; color?: string }) {
  return (
    <View style={styles.figure}>
      <PText variant="labelSm" tone="variant">
        {label}
      </PText>
      <PText variant="titleLg" tabular style={{ color }}>
        {value}
      </PText>
    </View>
  )
}

const styles = StyleSheet.create({
  card: { gap: pSpace.lg },
  figures: { flexDirection: 'row', flexWrap: 'wrap', gap: pSpace.sm },
  figure: { flexGrow: 1, flexBasis: 88, gap: pSpace.xs },
  progress: { gap: pSpace.sm },
  track: { height: 10, borderRadius: 999, backgroundColor: pColors.surfaceContainerHigh, overflow: 'hidden' },
  bar: { height: '100%', borderRadius: 999, backgroundColor: pColors.secondary },
  between: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  grow: { flexShrink: 1, flexGrow: 1 },
  action: { gap: pSpace.md },
})
