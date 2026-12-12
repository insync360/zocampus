// Paying fees online: the amount sheet (no design: the fees screen's look in a PSheet). The web's PayFeesDialog in
// the app's shape; every rule is in src/data/pay.ts. The order's progress card is parent/FeesPaymentStatusCard.
import { randomUUID } from 'expo-crypto'
import { useEffect, useRef, useState } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
import { ApiError } from '@shared/api/client'
import { MIN_ONLINE_PAISE } from '@shared/fee-online'
import { rupeesOfPaise } from '@shared/fee-ledger'
import { amountError, OpenOrderPendingError, parseAmountPaise, startPayment, type StartedPayment } from '../data/pay'
import { useT } from '../i18n'
import { CheckoutUnavailableError } from '../payments/razorpay'
import { pSpace } from '../parentTheme'
import { Chip, PButton, PSheet, PText, PTextField } from '../ui/parent'
import { FeesNote } from './parent/FeesBits'

/** Paise as the amount field shows it: "20000", or "20000.50". */
const fieldText = (paise: number) => (paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2))

const isOffline = (error: unknown) =>
  error instanceof ApiError && (error.code === 'network_error' || error.code === 'timeout')
/** No answer reached us (offline, a timeout, the server busy): a retry must reuse the same Idempotency-Key. */
const unanswered = (error: unknown) =>
  error instanceof ApiError && (isOffline(error) || error.status >= 500 || error.status === 429 || error.status === 0)

export interface PayFeesSheetProps {
  visible: boolean
  onClose: () => void
  studentId: string
  childName: string
  /** What is owed now: the most this payment can be. */
  duePaise: number
  /** The amount the sheet opens with (the next instalment's remaining part). */
  defaultPaise: number
  /** The next instalment, offered as a chip when it differs from the full due. */
  nextInstalment: { name: string; remainingPaise: number } | null
  testMode: boolean
  /** The checkout is over (or the simulated page is open): follow the order on the Fees tab. */
  onStarted: (payment: StartedPayment) => void
}

export function PayFeesSheet(props: PayFeesSheetProps) {
  const { visible, onClose, studentId, childName, duePaise, defaultPaise, nextInstalment, testMode, onStarted } = props
  const t = useT('parentCore')
  const c = useT('common')
  const auth = useT('auth')
  const [text, setText] = useState(fieldText(defaultPaise))
  const [touched, setTouched] = useState(false)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  /**
   * One Idempotency-Key per attempt, tied to the child and amount it was made for. A retry after no answer (also after
   * the sheet is closed and opened again) sends the same one; another amount, an answered refusal, or a started
   * payment makes a new one.
   */
  const key = useRef<{ value: string; for: string } | null>(null)
  const keyFor = (amountPaise: number) => {
    const target = `${studentId}:${amountPaise}`
    if (key.current?.for !== target) key.current = { value: randomUUID(), for: target }
    return key.current.value
  }
  /** Set synchronously, so a second tap before the re-render sends nothing. */
  const busy = useRef(false)

  // A fresh form each time the sheet opens.
  useEffect(() => {
    if (!visible) return
    setText(fieldText(defaultPaise))
    setTouched(false)
    setFailure(null)
  }, [visible, defaultPaise])

  const paise = parseAmountPaise(text)
  const problem = amountError(paise, duePaise)
  const errorText =
    problem === 'enter'
      ? t('pay.errEnter')
      : problem === 'min'
        ? t('native.fees.minAmount', { amount: rupeesOfPaise(MIN_ONLINE_PAISE) })
        : problem === 'max'
          ? t('pay.errMax', { amount: rupeesOfPaise(duePaise) })
          : null

  const change = (next: string) => {
    const cleaned = next.replace(/[^\d.]/g, '').slice(0, 12)
    setText(cleaned)
    setFailure(null)
  }

  async function submit() {
    if (busy.current) return
    setTouched(true)
    if (problem || paise === null) return
    busy.current = true
    setPending(true)
    setFailure(null)
    try {
      const started = await startPayment({ studentId, amountPaise: paise, idempotencyKey: keyFor(paise) })
      key.current = null
      onStarted(started)
    } catch (error) {
      if (!unanswered(error)) key.current = null
      setFailure(failureText(error))
    } finally {
      busy.current = false
      setPending(false)
    }
  }

  function failureText(error: unknown): string {
    if (error instanceof CheckoutUnavailableError) return t('pay.gatewayLoadFailed')
    if (error instanceof OpenOrderPendingError) return t('native.fees.payWaitsAny')
    if (isOffline(error)) return t('native.fees.offline')
    if (error instanceof ApiError) {
      if (error.code === 'payment_pending') return t('pay.pending')
      if (error.code === 'conflict') return t('pay.atCounter')
      if (error.status >= 400 && error.status < 500) return error.message
      return auth('error.generic')
    }
    return t('pay.gatewayLoadFailed')
  }

  const chips: [string, number][] = [[t('pay.fullDue'), duePaise]]
  if (nextInstalment && nextInstalment.remainingPaise !== duePaise)
    chips.push([nextInstalment.name, nextInstalment.remainingPaise])

  return (
    <PSheet visible={visible} onClose={() => (pending ? undefined : onClose())} title={t('pay.title.pay')}>
      <ScrollView keyboardShouldPersistTaps="handled">
        <View testID="pay-sheet" style={styles.body}>
          <PText variant="body" tone="variant" tabular>
            {t('pay.desc', { name: childName, amount: rupeesOfPaise(duePaise) })}
          </PText>
          <PTextField
            label={c('amount')}
            value={text}
            onChangeText={change}
            keyboardType="decimal-pad"
            inputMode="decimal"
            autoComplete="off"
            hint={t('native.fees.amountHint', { amount: rupeesOfPaise(duePaise) })}
            error={touched ? errorText : null}
          />
          <View style={styles.chips}>
            {chips.map(([label, value]) => (
              <Chip
                key={label}
                label={`${label} · ${rupeesOfPaise(value)}`}
                selected={paise === value}
                onPress={() => change(fieldText(value))}
              />
            ))}
          </View>
          <PText variant="bodySm" tone="variant">
            {t('pay.partial')}
          </PText>
          <FeesNote>
            <PText variant="bodySm" tone="variant">
              {t('pay.gatewayNote')}
            </PText>
            {testMode ? (
              <PText variant="label" tone="onSurface">
                {t('pay.testMode')}
              </PText>
            ) : null}
          </FeesNote>
          {failure ? (
            <PText variant="body" tone="error" accessibilityRole="alert" accessibilityLiveRegion="polite">
              {failure}
            </PText>
          ) : null}
          <PButton
            label={
              pending ? t('pay.starting') : paise ? t('payAmount', { amount: rupeesOfPaise(paise) }) : t('pay.pay')
            }
            onPress={() => void submit()}
            loading={pending}
          />
        </View>
      </ScrollView>
    </PSheet>
  )
}

// The order's progress on the Fees tab lives in parent/FeesPaymentStatusCard; kept importable from here.
export { PaymentStatusCard, type PaymentStatusCardProps } from './parent/FeesPaymentStatusCard'

const styles = StyleSheet.create({
  body: { gap: pSpace.lg, paddingBottom: pSpace.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: pSpace.sm },
})
