// Paying fees online: the amount sheet (PayFeesSheet) and the order's progress on the Fees tab (PaymentStatusCard).
// The web's PayFeesDialog in the app's shape; every rule is in src/data/pay.ts.
import { randomUUID } from 'expo-crypto'
import { useEffect, useRef, useState } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { ApiError } from '@shared/api/client'
import { MIN_ONLINE_PAISE } from '@shared/fee-online'
import { rupeesOfPaise } from '@shared/fee-ledger'
import {
  amountError,
  OpenOrderPendingError,
  parseAmountPaise,
  startPayment,
  type OrderStatus,
  type StartedPayment,
} from '../data/pay'
import { useT } from '../i18n'
import { CheckoutUnavailableError } from '../payments/razorpay'
import { colors, modules, radii, sizes } from '../theme'
import { Button, Card, Sheet, Text, TextField } from '../ui'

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
    <Sheet visible={visible} onClose={() => (pending ? undefined : onClose())} title={t('pay.title.pay')}>
      <ScrollView keyboardShouldPersistTaps="handled">
        <View testID="pay-sheet" style={styles.body}>
          <Text variant="body" tone="ink2">
            {t('pay.desc', { name: childName, amount: rupeesOfPaise(duePaise) })}
          </Text>
          <TextField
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
            {chips.map(([label, value]) => {
              const on = paise === value
              return (
                <Pressable
                  key={label}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  onPress={() => change(fieldText(value))}
                  style={[styles.chip, on && styles.chipOn]}
                >
                  <Text
                    variant="caption"
                    weight="semibold"
                    tone={on ? 'accent' : 'ink2'}
                    accent={modules.finance.color}
                  >
                    {`${label} · ${rupeesOfPaise(value)}`}
                  </Text>
                </Pressable>
              )
            })}
            <Text variant="caption" tone="ink2">
              {t('pay.partial')}
            </Text>
          </View>
          <View style={styles.note}>
            <Text variant="caption" tone="ink2">
              {t('pay.gatewayNote')}
            </Text>
            {testMode ? (
              <Text variant="caption" weight="semibold">
                {t('pay.testMode')}
              </Text>
            ) : null}
          </View>
          {failure ? (
            <Text variant="body" tone="bad" accessibilityRole="alert" accessibilityLiveRegion="polite">
              {failure}
            </Text>
          ) : null}
          <Button
            label={
              pending ? t('pay.starting') : paise ? t('payAmount', { amount: rupeesOfPaise(paise) }) : t('pay.pay')
            }
            onPress={() => void submit()}
            loading={pending}
          />
        </View>
      </ScrollView>
    </Sheet>
  )
}

// ── The order's progress, on the Fees tab ────────────────────────────────────────────────────────────────────────

export interface PaymentStatusCardProps {
  status: OrderStatus
  /** The child the payment is for (it may not be the child on screen). */
  childName: string | null
  /** Done: stop following on this screen. While still checking the order stays open, so Fees resumes it later. */
  onDismiss: () => void
  onViewReceipt: (receiptId: string, receiptNo: string) => void
}

/** "Checking your payment…" until the server's final word; the receipt number only once it says `paid`. */
export function PaymentStatusCard({ status, childName, onDismiss, onViewReceipt }: PaymentStatusCardProps) {
  const t = useT('parentCore')
  const c = useT('common')
  const { phase, order, slow } = status
  const forChild = childName ? (
    <Text variant="caption" tone="ink3">
      {t('native.fees.forChild', { name: childName })}
    </Text>
  ) : null

  if (phase === 'checking') {
    // Nothing reported (the checkout was closed), or a minute without a final word: the parent may put this away.
    // It is never called failed here; that is only ever the server's word.
    const canLeave = slow || order?.status === 'created'
    return (
      <Card style={styles.card}>
        <View accessibilityRole="progressbar" accessibilityLiveRegion="polite" style={styles.gap}>
          {forChild}
          <Text variant="heading">{t('native.fees.checking')}</Text>
          <Text variant="body" tone="ink2">
            {slow ? t('pay.stillWaiting') : t('native.fees.checkingNote')}
          </Text>
        </View>
        {canLeave ? <Button tone="secondary" label={c('done')} onPress={onDismiss} /> : null}
      </Card>
    )
  }

  if (phase === 'paid' && order) {
    return (
      <Card style={[styles.card, styles.paid]}>
        <View accessibilityLiveRegion="polite" style={styles.gap}>
          {forChild}
          <Text variant="heading" tone="good">
            {t('pay.title.success')}
          </Text>
          <Text variant="title">{t('pay.paid', { amount: rupeesOfPaise(order.amountPaise) })}</Text>
          {order.receiptNo ? (
            <View>
              <Text variant="caption" tone="ink3">
                {t('pay.receiptNumber')}
              </Text>
              <Text variant="body" weight="semibold">
                {order.receiptNo}
              </Text>
            </View>
          ) : null}
        </View>
        {order.receiptId && order.receiptNo ? (
          <Button
            tone="secondary"
            label={t('pay.viewReceipt')}
            onPress={() => onViewReceipt(order.receiptId as string, order.receiptNo as string)}
          />
        ) : null}
        <Button tone="secondary" label={c('done')} onPress={onDismiss} />
      </Card>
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
    <Card style={styles.card}>
      <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.gap}>
        {forChild}
        <Text variant="heading" tone={phase === 'held' || phase === 'refused' ? 'ink' : 'bad'}>
          {message[0]}
        </Text>
        <Text variant="body" tone="ink2">
          {message[1]}
        </Text>
      </View>
      <Button tone="secondary" label={c('done')} onPress={onDismiss} />
    </Card>
  )
}

const styles = StyleSheet.create({
  body: { gap: 16, paddingBottom: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  chip: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minHeight: sizes.control,
    justifyContent: 'center',
  },
  chipOn: { borderColor: modules.finance.color, backgroundColor: modules.finance.tint },
  note: { gap: 4, backgroundColor: colors.paper2, borderRadius: radii.control, padding: 12 },
  card: { gap: 12 },
  paid: { borderColor: modules.finance.color },
  gap: { gap: 6 },
})
