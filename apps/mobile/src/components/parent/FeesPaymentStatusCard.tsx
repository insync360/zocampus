// A payment's progress on the Fees tab (no design: the fees card's glass and type). Every rule is in src/data/pay.ts:
// "Checking your payment…" until the server's final word; paid, and the receipt number, only once it says `paid`.
import { rupeesOfPaise } from '@shared/fee-ledger'
import { StyleSheet, View } from 'react-native'
import type { OrderStatus } from '../../data/pay'
import { useT } from '../../i18n'
import { pColors, pSpace } from '../../parentTheme'
import { GlassCard, PButton, PText } from '../../ui/parent'

export interface PaymentStatusCardProps {
  status: OrderStatus
  /** The child the payment is for (it may not be the child on screen). */
  childName: string | null
  /** Done: stop following on this screen. While still checking the order stays open, so Fees resumes it later. */
  onDismiss: () => void
  onViewReceipt: (receiptId: string, receiptNo: string) => void
}

export function PaymentStatusCard({ status, childName, onDismiss, onViewReceipt }: PaymentStatusCardProps) {
  const t = useT('parentCore')
  const c = useT('common')
  const { phase, order, slow } = status
  const forChild = childName ? (
    <PText variant="labelSm" tone="primary">
      {t('native.fees.forChild', { name: childName })}
    </PText>
  ) : null

  if (phase === 'checking') {
    // Nothing reported (the checkout was closed), or a minute without a final word: the parent may put this away.
    // It is never called failed here; that is only ever the server's word.
    const canLeave = slow || order?.status === 'created'
    return (
      <GlassCard style={styles.card}>
        <View accessibilityRole="progressbar" accessibilityLiveRegion="polite" style={styles.gap}>
          {forChild}
          <PText variant="titleLg">{t('native.fees.checking')}</PText>
          <PText variant="body" tone="variant">
            {slow ? t('pay.stillWaiting') : t('native.fees.checkingNote')}
          </PText>
        </View>
        {canLeave ? <PButton tone="secondary" label={c('done')} onPress={onDismiss} /> : null}
      </GlassCard>
    )
  }

  if (phase === 'paid' && order) {
    return (
      <GlassCard style={[styles.card, styles.paid]}>
        <View accessibilityLiveRegion="polite" style={styles.gap}>
          {forChild}
          <PText variant="titleLg" tone="good">
            {t('pay.title.success')}
          </PText>
          <PText variant="headline" tabular>
            {t('pay.paid', { amount: rupeesOfPaise(order.amountPaise) })}
          </PText>
          {order.receiptNo ? (
            <View style={styles.receipt}>
              <PText variant="labelSm" tone="variant">
                {t('pay.receiptNumber')}
              </PText>
              <PText variant="mono">{order.receiptNo}</PText>
            </View>
          ) : null}
        </View>
        {order.receiptId && order.receiptNo ? (
          <PButton
            label={t('pay.viewReceipt')}
            onPress={() => onViewReceipt(order.receiptId as string, order.receiptNo as string)}
          />
        ) : null}
        <PButton tone="secondary" label={c('done')} onPress={onDismiss} />
      </GlassCard>
    )
  }

  const message =
    phase === 'failed'
      ? [t('pay.failed'), t('pay.failedNotCharged')]
      : phase === 'expired'
        ? [t('pay.title.pay'), t('pay.expired')]
        : phase === 'held'
          ? [t('pay.title.held'), t('pay.held')]
          : // The server won't show this order: that is not a failed payment, so it isn't headed as one.
            [t('native.fees.refusedTitle'), t('native.fees.refusedOrder')]
  return (
    <GlassCard style={styles.card}>
      <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.gap}>
        {forChild}
        <PText variant="titleLg" tone={phase === 'held' || phase === 'refused' ? 'onSurface' : 'error'}>
          {message[0]}
        </PText>
        <PText variant="body" tone="variant">
          {message[1]}
        </PText>
      </View>
      <PButton tone="secondary" label={c('done')} onPress={onDismiss} />
    </GlassCard>
  )
}

const styles = StyleSheet.create({
  card: { gap: pSpace.md },
  paid: { borderWidth: 2, borderColor: pColors.secondaryContainer },
  gap: { gap: pSpace.xs },
  receipt: { gap: 2, paddingTop: pSpace.xs },
})
