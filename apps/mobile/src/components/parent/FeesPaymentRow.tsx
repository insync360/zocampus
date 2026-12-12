// One payment in the Fees tab's history (no design: the instalments card's rows as their own glass cards). A payment
// with a ZoCampus receipt opens it; one made before ZoCampus has no receipt to open.
import type { ApiAccountPayment } from '@shared/fee-setup'
import { rupeesOfPaise } from '@shared/fee-ledger'
import { formatTime } from '@shared/format'
import { memo } from 'react'
import { StyleSheet, View } from 'react-native'
import { useT } from '../../i18n'
import { pColors, pRadii, pSizes, pSpace } from '../../parentTheme'
import { GlassCard, iconFor, PText } from '../../ui/parent'

export interface FeesPaymentRowProps {
  payment: ApiAccountPayment
  dayMonth: (iso: string) => string
  onReceipt: (receipt: { id: string; no: string }) => void
}

export const FeesPaymentRow = memo(function FeesPaymentRow({ payment, dayMonth, onReceipt }: FeesPaymentRowProps) {
  const t = useT('parentCore')
  const when = payment.time ? `${dayMonth(payment.date)} · ${formatTime(payment.time)}` : dayMonth(payment.date)
  const sub = [payment.receiptNo, payment.mode ? t(`mode.${payment.mode}`) : null, payment.head]
    .filter(Boolean)
    .join(' · ')
  const opens = payment.kind === 'receipt' && !!payment.receiptNo
  const Receipt = iconFor('description')
  const Chevron = iconFor('chevron_right')
  const body = (
    <View style={styles.row}>
      <View style={styles.icon}>
        <Receipt color={pColors.primary} size={pSizes.iconSm} strokeWidth={2} />
      </View>
      <View style={styles.text}>
        <PText variant="title" tabular>
          {when}
        </PText>
        <PText variant="bodySm" tone="variant" tabular>
          {sub}
        </PText>
      </View>
      <PText variant="title" tabular>
        {rupeesOfPaise(payment.amountPaise)}
      </PText>
      {opens ? <Chevron color={pColors.onSurfaceVariant} size={20} strokeWidth={2} /> : null}
    </View>
  )
  if (!opens) return <GlassCard padding="md">{body}</GlassCard>
  const no = payment.receiptNo as string
  return (
    <GlassCard
      padding="md"
      accessibilityLabel={t('fees.viewReceiptNo', { no })}
      onPress={() => onReceipt({ id: payment.id, no })}
    >
      {body}
    </GlassCard>
  )
})

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: pSpace.md, minHeight: pSizes.control },
  icon: {
    width: 40,
    height: 40,
    borderRadius: pRadii.full,
    backgroundColor: pColors.surfaceContainerLow,
    alignItems: 'center',
    justifyContent: 'center',
  },
  text: { flexShrink: 1, flexGrow: 1, flexBasis: 140, gap: 2 },
})
