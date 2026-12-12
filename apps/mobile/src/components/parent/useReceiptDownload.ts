// "Download receipt" / "Download payment record": the PDF is made on the phone (expo-print) from what the server
// returned, renamed "Receipt-AY26-0001.pdf", and handed to the share sheet (expo-sharing) so the parent can save it to
// Files or Drive or send it on WhatsApp. One document at a time across the app: a second tap while one is being made
// does nothing. The lock is let go once the share sheet has been asked for, never held across it (on Android the share
// may never settle if the activity is killed).
import { useQueryClient } from '@tanstack/react-query'
import * as Print from 'expo-print'
import * as Sharing from 'expo-sharing'
import { useCallback } from 'react'
import type { ApiReceipt } from '@shared/fee-counter'
import type { ApiAccountPayment } from '@shared/fee-setup'
import { feesApi } from '../../data/client'
import { receiptKey } from '../../data/fees'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { useToast } from '../../ui'
import { busyStore, clearReceiptPdfs, named, useBusyDownload } from './receiptFiles'
import { paymentRecordHtml, pdfFileName, receiptHtml } from './receiptPdf'

export type DownloadTarget =
  | { kind: 'receipt'; childId: string; id: string; no: string }
  | { kind: 'record'; payment: ApiAccountPayment; studentName: string | null; className: string | null }

export const downloadKey = (target: DownloadTarget) =>
  target.kind === 'receipt' ? `receipt:${target.id}` : `record:${target.payment.id}`

// A5 in PDF points (1/72 inch), as the web's receipt copy.
const A5 = { width: 420, height: 595 }

export function useReceiptDownload() {
  const t = useT('parentCore')
  const toast = useToast()
  const client = useQueryClient()
  const schoolName = usePrefs((s) => s.school?.name ?? null)
  const busyKey = useBusyDownload()

  const download = useCallback(
    async (target: DownloadTarget) => {
      if (busyStore.get() !== null) return
      busyStore.set(downloadKey(target))
      let share: Promise<void> | null = null
      try {
        clearReceiptPdfs()
        if (!(await Sharing.isAvailableAsync().catch(() => false))) {
          toast.show(t('native.fees.shareUnavailable'), 'error')
          return
        }
        let html: string
        let fileName: string
        if (target.kind === 'receipt') {
          let receipt: ApiReceipt
          try {
            receipt = await client.fetchQuery({
              queryKey: receiptKey(target.childId, target.id),
              queryFn: () => feesApi.receipt(target.id),
            })
          } catch {
            toast.show(t('native.fees.receiptLoadFailed'), 'error')
            return
          }
          html = receiptHtml(receipt, { schoolName })
          fileName = pdfFileName('receipt', receipt.receiptNo)
        } else {
          html = paymentRecordHtml(target.payment, {
            schoolName,
            studentName: target.studentName,
            className: target.className,
          })
          fileName = pdfFileName('record', `${target.payment.date}-${target.payment.id.slice(0, 8)}`)
        }
        let uri: string
        try {
          uri = (await Print.printToFileAsync({ html, ...A5 })).uri
        } catch {
          toast.show(t('native.fees.pdfFailed'), 'error')
          return
        }
        share = Sharing.shareAsync(await named(uri, fileName), {
          mimeType: 'application/pdf',
          UTI: 'com.adobe.pdf',
          dialogTitle: t('native.fees.shareTitle'),
        })
      } finally {
        busyStore.set(null)
      }
      if (!share) return
      try {
        await share
      } catch {
        toast.show(t('native.fees.shareFailed'), 'error')
      }
    },
    [client, schoolName, t, toast],
  )

  return { download, busyKey }
}
