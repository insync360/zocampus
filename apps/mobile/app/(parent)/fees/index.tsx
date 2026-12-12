// The parent's Fees tab (web: src/pages/parent/ParentFees.tsx): the selected child's account as the school's ledger
// reads it, the instalments and payment history, receipts, and paying online. A payment in progress (prefs
// `openOrder`, kept across restarts) is followed here until the server gives its final word.
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { Pressable, StyleSheet, View, type ListRenderItem } from 'react-native'
import type { ApiFeeAccount, ApiFeeAccountInstalment, ApiAccountPayment } from '@shared/fee-setup'
import type { OnlinePayConfig } from '@shared/fee-online'
import { rupeesOfPaise } from '@shared/fee-ledger'
import { formatDayMonth, formatTime, parseISODate } from '@shared/format'
import { ParentHeader } from '../../../src/components/parent/ParentHeader'
import { Loadable } from '../../../src/components/Loadable'
import { PayFeesSheet, PaymentStatusCard } from '../../../src/components/PayFeesSheet'
import { ReceiptSheet } from '../../../src/components/ReceiptSheet'
import { UpdatedAt } from '../../../src/components/UpdatedAt'
import { useChildren, useSelectedChild } from '../../../src/data/children'
import {
  duePill,
  nextDue,
  paidPercent,
  totalDuePaise,
  useFeeAccount,
  useFeesToday,
  useOnlineConfig,
  type DuePill,
} from '../../../src/data/fees'
import { useNewPaymentBlocked, useOrderStatus, type StartedPayment } from '../../../src/data/pay'
import { useT, type TFunction } from '../../../src/i18n'
import { usePrefs, usePrefsHydrated } from '../../../src/store/prefs'
import { colors, modules, radii, sizes, status as statusColors } from '../../../src/theme'
import { Button, Card, EmptyState, Text } from '../../../src/ui'
import { PListScreen } from '../../../src/ui/parent'

export default function ParentFees() {
  const t = useT('parentCore')
  const c = useT('common')
  const { child } = useSelectedChild()
  const { children } = useChildren()
  const account = useFeeAccount(child?.id ?? null)
  const config = useOnlineConfig()
  const hydrated = usePrefsHydrated()
  const [following, setFollowing] = useState<StartedPayment | null>(null)
  const [paying, setPaying] = useState(false)
  /** The receipt open in the sheet, and whose it is (a payment's receipt may be another child's than the one on screen). */
  const [receipt, setReceipt] = useState<{ id: string; no: string; childId: string } | null>(null)

  // An order the app hadn't heard the end of when Fees opened (the app was closed or killed mid-payment): follow it.
  // A payment started here is followed from the moment its checkout is over (PayFeesSheet's onStarted), never while
  // the gateway's own checkout is still on screen.
  const resumed = useRef(false)
  useEffect(() => {
    if (!hydrated || resumed.current) return
    resumed.current = true
    const open = usePrefs.getState().openOrder
    if (open) setFollowing(open)
  }, [hydrated])
  const orderStatus = useOrderStatus(following)
  const payingFor = following ? (children.find((k) => k.id === following.studentId)?.name ?? null) : null
  // A payment that may still be on its way (an unsent hand-back, just reported, or `processing`: blocksNewPayment)
  // holds Pay for every child, as on the web: a new payment would replace it, and drop a hand-back still to be sent.
  // A closed checkout (`created`, nothing came back) doesn't.
  const openOrder = usePrefs((s) => s.openOrder)
  const blocked = useNewPaymentBlocked()
  const openFor = openOrder ? (children.find((k) => k.id === openOrder.studentId)?.name ?? null) : null
  const showingOpen = !!openOrder && following?.orderId === openOrder.orderId
  const lang = usePrefs((s) => s.language)
  const dayMonth = useCallback((iso: string) => formatDayMonth(parseISODate(iso), lang), [lang])
  const childId = child?.id
  const openReceipt = useCallback(
    (r: { id: string; no: string }) => childId && setReceipt({ ...r, childId }),
    [childId],
  )
  const renderPayment = useCallback<ListRenderItem<ApiAccountPayment>>(
    ({ item }) => (
      <View style={styles.historyRow}>
        <PaymentRow payment={item} dayMonth={dayMonth} onReceipt={openReceipt} />
      </View>
    ),
    [dayMonth, openReceipt],
  )

  const header = (
    <View style={styles.header}>
      <Text variant="title" accessibilityRole="header" style={styles.title}>
        {c('fees')}
      </Text>
    </View>
  )
  const followingCard = following ? (
    <PaymentStatusCard
      status={orderStatus}
      childName={payingFor}
      onDismiss={() => setFollowing(null)}
      onViewReceipt={(id, no) => setReceipt({ id, no, childId: following.studentId })}
    />
  ) : null
  const sheets = (
    <>
      {child && account.data ? (
        <PayFeesSheet
          visible={paying}
          onClose={() => setPaying(false)}
          studentId={child.id}
          childName={child.name}
          duePaise={totalDuePaise(account.data)}
          defaultPaise={nextDue(account.data)?.remainingPaise ?? totalDuePaise(account.data)}
          nextInstalment={nextDue(account.data)}
          testMode={config.data?.mode === 'test'}
          onStarted={(started) => {
            setPaying(false)
            setFollowing(started)
          }}
        />
      ) : null}
      <ReceiptSheet childId={receipt?.childId ?? child?.id ?? ''} receipt={receipt} onClose={() => setReceipt(null)} />
    </>
  )

  // One ListScreen whatever the account's state, so a refetch that fails (or any other change of state) never swaps the
  // screen's root and remounts the sheets with what is typed in them. With the account in: the summary and instalments
  // cards, then the payment history as a virtualised list (years of receipts can pass 50). Its rows continue the
  // history card: its top is the last thing above the list, its bottom the first thing below. Otherwise the list is
  // empty and the loading, error or "not available" state sits under the header.
  const shown = child && account.data && account.status === 'success' ? account.data : null
  return (
    <PListScreen
      header={<ParentHeader />}
      data={shown ? activePayments(shown) : NO_PAYMENTS}
      keyExtractor={paymentId}
      renderItem={renderPayment}
      rowGap={0}
      top={
        <View style={styles.sections}>
          {header}
          {followingCard}
          {shown ? (
            <>
              <FeeAccountView
                account={shown}
                config={config.data}
                pending={
                  openOrder && blocked
                    ? { childName: openFor, onShow: showingOpen ? undefined : () => setFollowing(openOrder) }
                    : null
                }
                onPay={() => setPaying(true)}
              />
              <View style={styles.historyTop}>
                <Text variant="heading">{t('fees.history')}</Text>
              </View>
            </>
          ) : (
            <>
              <Loadable
                status={child ? account.status : 'loading'}
                error={account.error}
                retry={() => void account.refetch()}
              >
                {child && account.isSuccess ? (
                  <EmptyState title={t('fees.notAvailableTitle')} description={t('fees.notAvailableDesc')} />
                ) : null}
              </Loadable>
              <UpdatedAt at={account.dataUpdatedAt} />
            </>
          )}
        </View>
      }
      ListEmptyComponent={
        shown ? (
          <View style={styles.historyRow}>
            <EmptyState title={t('fees.noPaymentsTitle')} description={t('fees.noPaymentsDesc')} />
          </View>
        ) : undefined
      }
      bottom={
        shown ? (
          <>
            <View style={styles.historyBottom} />
            <View style={styles.updated}>
              <UpdatedAt at={account.dataUpdatedAt} />
            </View>
          </>
        ) : null
      }
    >
      {sheets}
    </PListScreen>
  )
}

const NO_PAYMENTS: ApiAccountPayment[] = []

// A cancelled receipt isn't a payment the family made.
const activePayments = (account: ApiFeeAccount) => account.payments.filter((p) => p.status !== 'cancelled')
const paymentId = (p: ApiAccountPayment) => p.id

// ── The account ──────────────────────────────────────────────────────────────────────────────────────────────────

interface FeeAccountViewProps {
  account: ApiFeeAccount
  config: OnlinePayConfig | undefined
  /** A payment still being checked (for any child): Pay waits, and says for whom; onShow brings its card back. */
  pending: { childName: string | null; onShow?: () => void } | null
  onPay: () => void
}

/** The summary and instalments cards (the payment history follows them, in the screen's list). */
function FeeAccountView({ account, config, pending, onPay }: FeeAccountViewProps) {
  const t = useT('parentCore')
  const c = useT('common')
  const lang = usePrefs((s) => s.language)
  const today = useFeesToday()
  const due = totalDuePaise(account)
  const next = nextDue(account)
  const nextPill = next ? duePill(next.dueDate, today) : null
  const pct = paidPercent(account)
  const dayMonth = (iso: string) => formatDayMonth(parseISODate(iso), lang)
  return (
    <>
      <Card style={styles.gap}>
        <View testID="fee-summary" style={styles.gap}>
          <View style={styles.between}>
            <Text variant="heading" style={styles.title}>
              {t('fees.forYear', { year: account.year.label })}
            </Text>
            {due === 0 ? <Pill tone="good" label={t('fees.allPaid')} /> : null}
          </View>
          <View style={styles.figures}>
            <Figure label={t('fees.annualFee')} value={rupeesOfPaise(account.annualFeePaise)} />
            <Figure label={t('fees.paid')} value={rupeesOfPaise(account.paidPaise)} color={modules.finance.color} />
            <Figure label={c('fee.due')} value={rupeesOfPaise(due)} />
          </View>
          <View
            accessible
            accessibilityRole="progressbar"
            accessibilityLabel={t('fees.progressLabel')}
            accessibilityValue={{ min: 0, max: 100, now: pct }}
            style={styles.track}
          >
            <View style={[styles.bar, { width: `${pct}%` }]} />
          </View>
          <Text variant="caption" tone="ink3">
            {t('fees.pctPaid', { pct })}
          </Text>
          {next ? (
            <View style={[styles.between, styles.nextDue]}>
              <Text variant="body" tone="ink2" style={styles.title}>
                {t('fees.nextDue', { amount: rupeesOfPaise(next.remainingPaise), date: dayMonth(next.dueDate) })}
              </Text>
              {nextPill ? <Pill tone={nextPill.tone} label={pillLabel(nextPill, t, c)} /> : null}
            </View>
          ) : (
            <Text variant="body" tone="ink2" style={styles.nextDue}>
              {t('fees.nothingMore')}
            </Text>
          )}
          {account.lateFeePaise > 0 ? (
            <Text variant="caption" tone="ink3">
              {t('fees.lateFeesIncluded', { amount: rupeesOfPaise(account.lateFeePaise) })}
            </Text>
          ) : null}
          {account.advancePaise > 0 ? (
            <Text variant="body" tone="ink2">
              {t('fees.creditHeld', { amount: rupeesOfPaise(account.advancePaise) })}
            </Text>
          ) : null}
        </View>
        {due === 0 ? (
          <Text variant="label" tone="good">
            {t('allFeesPaid')}
          </Text>
        ) : config?.enabled === false ? (
          <Text variant="body" tone="ink2">
            {t('pay.atCounter')}
          </Text>
        ) : config?.enabled ? (
          <View testID="pay-action" style={styles.gap}>
            {pending ? (
              <Text variant="body" tone="ink2" testID="pay-waits">
                {pending.childName
                  ? t('native.fees.payWaitsFor', { name: pending.childName })
                  : t('native.fees.payWaitsAny')}
              </Text>
            ) : null}
            <Button label={t('payAmount', { amount: rupeesOfPaise(due) })} onPress={onPay} disabled={!!pending} />
            {pending?.onShow ? (
              <Button tone="secondary" label={t('native.fees.showPayment')} onPress={pending.onShow} />
            ) : null}
          </View>
        ) : null}
      </Card>

      <Card style={styles.gap}>
        <View style={styles.between}>
          <Text variant="heading">{t('fees.instalments')}</Text>
          <Text variant="caption" tone="ink3">
            {t('fees.paidCount', {
              paid: account.instalments.filter((i) => i.kind === 'instalment' && i.remainingPaise === 0).length,
              total: account.instalments.filter((i) => i.kind === 'instalment').length,
            })}
          </Text>
        </View>
        {account.instalments.map((inst) => (
          <InstalmentRow key={`${inst.kind}-${inst.seq}-${inst.name}`} inst={inst} today={today} dayMonth={dayMonth} />
        ))}
      </Card>
    </>
  )
}

function pillLabel(pill: DuePill, t: TFunction, c: TFunction): string {
  if (pill.kind === 'overdue') return c('fee.overdue')
  if (pill.kind === 'today') return t('fees.dueToday')
  return t('fees.dueIn', { count: pill.days })
}

function InstalmentRow({
  inst,
  today,
  dayMonth,
}: {
  inst: ApiFeeAccountInstalment
  today: string
  dayMonth: (iso: string) => string
}) {
  const t = useT('parentCore')
  const c = useT('common')
  const paid = inst.remainingPaise === 0
  const partPaid = !paid && inst.paidPaise > 0
  const pill = paid ? null : duePill(inst.dueDate, today)
  const sub = paid
    ? inst.receiptNo
      ? t('fees.paidOn', { date: inst.paidOn ? dayMonth(inst.paidOn) : '', receipt: inst.receiptNo })
      : t('fees.paidOnNoReceipt', { date: inst.paidOn ? dayMonth(inst.paidOn) : '' })
    : partPaid
      ? t('fees.partPaid', {
          paid: rupeesOfPaise(inst.paidPaise),
          left: rupeesOfPaise(inst.remainingPaise),
          date: dayMonth(inst.dueDate),
        })
      : t('fees.dueOn', { date: dayMonth(inst.dueDate) })
  return (
    <View style={styles.row}>
      <View style={styles.title}>
        <Text variant="body" weight="semibold">
          {`${inst.name} · ${rupeesOfPaise(inst.amountPaise)}`}
        </Text>
        <Text variant="caption" tone="ink3">
          {sub}
        </Text>
      </View>
      {paid ? (
        <Pill tone="good" label={t('fees.status.paid')} />
      ) : pill ? (
        <Pill tone={pill.tone} label={pillLabel(pill, t, c)} />
      ) : null}
    </View>
  )
}

const PaymentRow = memo(function PaymentRow({
  payment,
  dayMonth,
  onReceipt,
}: {
  payment: ApiAccountPayment
  dayMonth: (iso: string) => string
  onReceipt: (receipt: { id: string; no: string }) => void
}) {
  const t = useT('parentCore')
  const when = payment.time ? `${dayMonth(payment.date)} · ${formatTime(payment.time)}` : dayMonth(payment.date)
  const sub = [payment.receiptNo, payment.mode ? t(`mode.${payment.mode}`) : null, payment.head]
    .filter(Boolean)
    .join(' · ')
  const body = (
    <View style={styles.row}>
      <View style={styles.title}>
        <Text variant="body" weight="semibold">
          {when}
        </Text>
        <Text variant="caption" tone="ink3">
          {sub}
        </Text>
      </View>
      <Text variant="body" weight="semibold">
        {rupeesOfPaise(payment.amountPaise)}
      </Text>
    </View>
  )
  // A payment made before ZoCampus has no receipt to open.
  if (payment.kind !== 'receipt' || !payment.receiptNo) return body
  const no = payment.receiptNo
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('fees.viewReceiptNo', { no })}
      onPress={() => onReceipt({ id: payment.id, no })}
      style={({ pressed }) => [styles.target, pressed && styles.pressed]}
    >
      {body}
    </Pressable>
  )
})

function Figure({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <View style={styles.figure}>
      <Text variant="caption" tone="ink3">
        {label}
      </Text>
      <Text variant="heading" weight="extrabold" tone={color ? 'accent' : 'ink'} accent={color}>
        {value}
      </Text>
    </View>
  )
}

/** A status pill: good, warn or bad, never a section background. */
function Pill({ tone, label }: { tone: 'good' | 'warn' | 'bad'; label: string }) {
  return (
    <View testID={`pill-${tone}`} style={[styles.pill, { backgroundColor: statusColors[tone].tint }]}>
      <Text variant="caption" weight="semibold" tone={tone}>
        {label}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { flexShrink: 1, flexGrow: 1 },
  gap: { gap: 12 },
  between: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  figures: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  figure: { flexGrow: 1, flexBasis: 90, gap: 2 },
  track: { height: 10, borderRadius: 999, backgroundColor: modules.finance.tint, overflow: 'hidden' },
  bar: { height: '100%', borderRadius: 999, backgroundColor: modules.finance.color },
  nextDue: { backgroundColor: colors.paper2, borderRadius: radii.control, padding: 12 },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
  },
  pill: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  pressed: { opacity: 0.7 },
  target: { minHeight: sizes.control, justifyContent: 'center' },
  sections: { gap: 16 },
  // The payment history card, split around its virtualised rows: the same paper, hairline border and 16 dp padding.
  historyTop: {
    backgroundColor: colors.paper,
    borderColor: colors.line,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderTopLeftRadius: radii.card,
    borderTopRightRadius: radii.card,
    padding: 16,
    paddingBottom: 0,
  },
  historyRow: {
    backgroundColor: colors.paper,
    borderColor: colors.line,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  historyBottom: {
    backgroundColor: colors.paper,
    borderColor: colors.line,
    borderWidth: 1,
    borderTopWidth: 0,
    borderBottomLeftRadius: radii.card,
    borderBottomRightRadius: radii.card,
    height: 16,
  },
  updated: { paddingTop: 4 },
})
