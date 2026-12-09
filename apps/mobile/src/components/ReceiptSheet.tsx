// A fee receipt as the school issued it (GET /v1/fees/receipts/:id), in a sheet: a receipt view, not a print.
import { ScrollView, StyleSheet, View } from 'react-native'
import { rupeesOfPaise } from '@shared/fee-ledger'
import { formatDate, formatTime, parseISODate } from '@shared/format'
import { useReceipt } from '../data/fees'
import { useT } from '../i18n'
import { usePrefs } from '../store/prefs'
import { colors } from '../theme'
import { Sheet, Text } from '../ui'
import { Loadable } from './Loadable'

/** "2026-07-10T05:35:00Z" → "11:05", the IST clock time (the receipt's time, whatever the phone's zone). */
export function istClock(iso: string): string {
  return new Date(Date.parse(iso) + 330 * 60_000).toISOString().slice(11, 16)
}

export interface ReceiptSheetProps {
  childId: string
  /** The receipt open in the sheet; null when it is closed. */
  receipt: { id: string; no: string } | null
  onClose: () => void
}

export function ReceiptSheet({ childId, receipt, onClose }: ReceiptSheetProps) {
  const t = useT('parentCore')
  const lang = usePrefs((s) => s.language)
  const query = useReceipt(childId, receipt?.id ?? null)
  const r = query.data
  return (
    <Sheet visible={!!receipt} onClose={onClose} title={t('native.fees.receiptTitle', { no: receipt?.no ?? '' })}>
      <ScrollView>
        <Loadable status={query.status} error={query.error} retry={() => void query.refetch()}>
          {r ? (
            <View style={styles.body}>
              <Text variant="title">{rupeesOfPaise(r.amountPaise)}</Text>
              {r.status === 'cancelled' ? (
                <Text variant="body" tone="bad">
                  {t('native.fees.cancelledReceipt')}
                </Text>
              ) : null}
              <Row
                label={t('native.fees.studentLabel')}
                value={r.student.sectionLabel ? `${r.student.name} · ${r.student.sectionLabel}` : r.student.name}
              />
              <Row
                label={t('native.fees.issuedOn')}
                value={`${formatDate(parseISODate(r.issuedOn), { year: true, lang })}, ${formatTime(istClock(r.issuedAt))}`}
              />
              <Row label={t('pay.paidBy')} value={t(`mode.${r.mode}`)} />
              <Row label={t('pay.towards')} value={r.head} />
              {r.lines.length > 1
                ? r.lines.map((line) => (
                    <Row key={line.label} label={line.label} value={rupeesOfPaise(line.amountPaise)} />
                  ))
                : null}
              {r.balanceAfterPaise !== undefined ? (
                <Row label={t('pay.balanceDue')} value={rupeesOfPaise(Math.max(0, r.balanceAfterPaise))} />
              ) : null}
              <Row label={t('native.fees.collectedBy')} value={r.collectedByName} />
            </View>
          ) : null}
        </Loadable>
      </ScrollView>
    </Sheet>
  )
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.row}>
      <Text variant="caption" tone="ink3">
        {label}
      </Text>
      <Text variant="body" weight="semibold">
        {value}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  body: { gap: 12, paddingBottom: 8 },
  row: { gap: 2, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line, paddingTop: 8 },
})
