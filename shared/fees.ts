import type { FeeInstalment, Payment, PaymentMode } from './types/fees'

/** Still to pay on an instalment, allowing for part payments. */
export function instalmentRemaining(i: FeeInstalment): number {
  return i.status === 'paid' ? 0 : Math.max(0, i.amount - (i.paidAmount ?? 0))
}

/** Next number in the "AY26-0187" receipt series. */
export function nextReceiptNo(payments: Payment[]): string {
  const max = payments.reduce((m, p) => {
    const n = Number(p.receiptNo.split('-')[1])
    return Number.isFinite(n) && n > m ? n : m
  }, 0)
  return `AY26-${String(max + 1).padStart(4, '0')}`
}

export const PAYMENT_MODE_LABEL: Record<PaymentMode, string> = {
  upi: 'UPI',
  card: 'Card',
  netbanking: 'Net banking',
  cash: 'Cash',
  cheque: 'Cheque',
  dd: 'DD',
}
