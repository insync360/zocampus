// One payment in the Fees tab's history (no design: the instalments card's rows as their own glass cards). Every row
// opens: a payment with a ZoCampus receipt opens the receipt, one made before ZoCampus opens its payment record. The
// round button beside it downloads the same document as a PDF in one tap.
import type { ApiAccountPayment } from '@shared/fee-setup'
import { rupeesOfPaise } from '@shared/fee-ledger'
import { formatTime } from '@shared/format'
import { Download } from 'lucide-react-native'
import { memo } from 'react'
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native'
import { useT } from '../../i18n'
import { pColors, pRadii, pSizes, pSpace } from '../../parentTheme'
import { GlassCard, IconButton, iconFor, PText } from '../../ui/parent'

/** What a row opens or downloads: the receipt (it has a number) or the payment itself. */
export type PaymentDoc = { kind: 'receipt'; id: string; no: string } | { kind: 'record'; payment: ApiAccountPayment }

export function paymentDoc(payment: ApiAccountPayment): PaymentDoc {
  return payment.kind === 'receipt' && payment.receiptNo
    ? { kind: 'receipt', id: payment.id, no: payment.receiptNo }
    : { kind: 'record', payment }
}

export interface FeesPaymentRowProps {
  payment: ApiAccountPayment
  dayMonth: (iso: string) => string
  onOpen: (doc: PaymentDoc) => void
  onDownload: (doc: PaymentDoc) => void
  /** This row's PDF is being made. */
  busy?: boolean
  /** Any PDF is being made (one at a time). */
  downloading?: boolean
}

export const FeesPaymentRow = memo(function FeesPaymentRow({
  payment,
  dayMonth,
  onOpen,
  onDownload,
  busy = false,
  downloading = false,
}: FeesPaymentRowProps) {
  const t = useT('parentCore')
  const when = payment.time ? `${dayMonth(payment.date)} · ${formatTime(payment.time)}` : dayMonth(payment.date)
  const sub = [payment.receiptNo, payment.mode ? t(`mode.${payment.mode}`) : null, payment.head]
    .filter(Boolean)
    .join(' · ')
  const doc = paymentDoc(payment)
  const Receipt = iconFor('description')
  const Chevron = iconFor('chevron_right')
  const openLabel =
    doc.kind === 'receipt'
      ? t('fees.viewReceiptNo', { no: doc.no })
      : t('native.fees.viewRecordOn', { date: dayMonth(payment.date) })
  const downloadLabel =
    doc.kind === 'receipt'
      ? t('native.fees.downloadReceiptNo', { no: doc.no })
      : t('native.fees.downloadRecordOn', { date: dayMonth(payment.date) })
  return (
    <GlassCard padding="md">
      <View style={styles.outer}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={openLabel}
          onPress={() => onOpen(doc)}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        >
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
          <Chevron color={pColors.onSurfaceVariant} size={20} strokeWidth={2} />
        </Pressable>
        {busy ? (
          <View style={styles.spinner} accessible accessibilityLabel={t('native.fees.preparing')}>
            <ActivityIndicator color={pColors.primary} />
          </View>
        ) : (
          <IconButton
            icon={Download}
            label={downloadLabel}
            tone="primaryOnSurface"
            disabled={downloading}
            onPress={() => onDownload(doc)}
          />
        )}
      </View>
    </GlassCard>
  )
})

const styles = StyleSheet.create({
  outer: { flexDirection: 'row', alignItems: 'center', gap: pSpace.sm },
  row: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: pSpace.md,
    minHeight: pSizes.control,
  },
  pressed: { opacity: 0.7 },
  spinner: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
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
