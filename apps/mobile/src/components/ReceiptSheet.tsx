// A fee receipt as the school issued it (GET /v1/fees/receipts/:id), or a payment made before ZoCampus (the account's
// payment row: a record, never a receipt), in a sheet with "Download" (a PDF on the phone, then the share sheet). No
// design: the fees screen's glass card and type in a PSheet.
import { Download } from 'lucide-react-native'
import { ScrollView, StyleSheet, View } from 'react-native'
import { rupeesOfPaise } from '@shared/fee-ledger'
import { formatDate, formatTime, parseISODate } from '@shared/format'
import { useReceipt } from '../data/fees'
import { useT } from '../i18n'
import { usePrefs } from '../store/prefs'
import { pColors, pSpace } from '../parentTheme'
import { GlassCard, PButton, PSheet, PText } from '../ui/parent'
import { Loadable } from './Loadable'
import { istClock } from './parent/receiptPdf'
import { downloadKey, useReceiptDownload, type DownloadTarget } from './parent/useReceiptDownload'

export { istClock }

/** A payment with no ZoCampus receipt, and who it is for (from /v1/me and the fee account). */
export type PaymentRecordView = Extract<DownloadTarget, { kind: 'record' }>

export interface ReceiptSheetProps {
  childId: string
  /** The receipt open in the sheet; null when it is closed. */
  receipt: { id: string; no: string } | null
  /** A payment record open in the sheet instead (no receipt number); null or absent when none is. */
  record?: PaymentRecordView | null
  onClose: () => void
}

export function ReceiptSheet({ childId, receipt, record = null, onClose }: ReceiptSheetProps) {
  const t = useT('parentCore')
  const lang = usePrefs((s) => s.language)
  const query = useReceipt(childId, receipt?.id ?? null)
  const { download, busyKey } = useReceiptDownload()
  const r = query.data
  const showRecord = !receipt && record ? record : null
  const target: DownloadTarget | null = receipt
    ? { kind: 'receipt', childId, id: receipt.id, no: receipt.no }
    : showRecord
  const busy = !!target && busyKey === downloadKey(target)
  const day = (iso: string) => formatDate(parseISODate(iso), { year: true, lang })
  const downloadButton = (label: string) =>
    target ? (
      <PButton
        label={label}
        icon={Download}
        loading={busy}
        disabled={busyKey !== null}
        onPress={() => void download(target)}
      />
    ) : null

  if (showRecord) {
    const p = showRecord.payment
    return (
      <PSheet visible onClose={onClose} title={t('native.fees.recordTitle')}>
        <ScrollView>
          <View style={styles.body}>
            <PText variant="display" tabular>
              {rupeesOfPaise(p.amountPaise)}
            </PText>
            {p.kind === 'imported' ? (
              <PText variant="body" tone="variant">
                {t('native.fees.paidBefore')}
              </PText>
            ) : null}
            <GlassCard style={styles.rows}>
              {showRecord.studentName ? (
                <Row label={t('native.fees.studentLabel')} value={showRecord.studentName} first />
              ) : null}
              <Row
                label={t('native.fees.paidOn')}
                value={p.time ? `${day(p.date)}, ${formatTime(p.time)}` : day(p.date)}
                first={!showRecord.studentName}
              />
              {p.mode ? <Row label={t('pay.paidBy')} value={t(`mode.${p.mode}`)} /> : null}
              <Row label={t('pay.towards')} value={p.head} />
              {p.reference ? <Row label={t('native.fees.reference')} value={p.reference} /> : null}
            </GlassCard>
            {downloadButton(t('native.fees.downloadRecord'))}
          </View>
        </ScrollView>
      </PSheet>
    )
  }

  return (
    <PSheet visible={!!receipt} onClose={onClose} title={t('native.fees.receiptTitle', { no: receipt?.no ?? '' })}>
      <ScrollView>
        <Loadable status={query.status} error={query.error} retry={() => void query.refetch()}>
          {r ? (
            <View style={styles.body}>
              <View style={styles.amount}>
                <PText variant="display" tabular>
                  {rupeesOfPaise(r.amountPaise)}
                </PText>
                {r.status === 'cancelled' ? (
                  <PText variant="body" tone="error">
                    {t('native.fees.cancelledReceipt')}
                  </PText>
                ) : null}
              </View>
              <GlassCard style={styles.rows}>
                <Row
                  label={t('native.fees.studentLabel')}
                  value={r.student.sectionLabel ? `${r.student.name} · ${r.student.sectionLabel}` : r.student.name}
                  first
                />
                <Row
                  label={t('native.fees.issuedOn')}
                  value={`${day(r.issuedOn)}, ${formatTime(istClock(r.issuedAt))}`}
                />
                <Row label={t('pay.paidBy')} value={t(`mode.${r.mode}`)} />
                {r.reference ? <Row label={t('native.fees.reference')} value={r.reference} /> : null}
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
              </GlassCard>
              {downloadButton(t('native.fees.downloadReceipt'))}
            </View>
          ) : null}
        </Loadable>
      </ScrollView>
    </PSheet>
  )
}

function Row({ label, value, first }: { label: string; value: string; first?: boolean }) {
  return (
    <View style={[styles.row, first ? null : styles.divided]}>
      <PText variant="labelSm" tone="variant">
        {label}
      </PText>
      <PText variant="title" tabular>
        {value}
      </PText>
    </View>
  )
}

const styles = StyleSheet.create({
  body: { gap: pSpace.lg, paddingBottom: pSpace.sm },
  amount: { gap: pSpace.xs },
  rows: { gap: pSpace.md },
  row: { gap: 2 },
  divided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: pColors.outlineVariant, paddingTop: pSpace.md },
})
