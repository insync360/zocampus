// The parent's Fees tab (web: src/pages/parent/ParentFees.tsx): the selected child's account as the school's ledger
// reads it, the instalments and payment history, receipts, and paying online. A payment in progress (prefs
// `openOrder`, kept across restarts) is followed here until the server gives its final word.
import { useCallback, useEffect, useRef, useState } from 'react'
import { StyleSheet, View, type ListRenderItem } from 'react-native'
import type { ApiFeeAccount, ApiAccountPayment } from '@shared/fee-setup'
import { formatDayMonth, formatTime, parseISODate } from '@shared/format'
import { FeesEmpty } from '../../../src/components/parent/FeesBits'
import { FeesInstalmentsCard } from '../../../src/components/parent/FeesInstalmentsCard'
import { FeesPaymentRow, paymentDoc, type PaymentDoc } from '../../../src/components/parent/FeesPaymentRow'
import { FeesSummaryCard } from '../../../src/components/parent/FeesSummaryCard'
import { ParentHeader } from '../../../src/components/parent/ParentHeader'
import { Loadable } from '../../../src/components/Loadable'
import { PayFeesSheet, PaymentStatusCard } from '../../../src/components/PayFeesSheet'
import { useReceiptDownload, downloadKey, type DownloadTarget } from '../../../src/components/parent/useReceiptDownload'
import { ReceiptSheet, type PaymentRecordView } from '../../../src/components/ReceiptSheet'
import { UpdatedAt } from '../../../src/components/UpdatedAt'
import { useChildren, useSelectedChild } from '../../../src/data/children'
import { nextDue, totalDuePaise, useFeeAccount, useFeesToday, useOnlineConfig } from '../../../src/data/fees'
import { useNewPaymentBlocked, useOrderStatus, type StartedPayment } from '../../../src/data/pay'
import { useT } from '../../../src/i18n'
import { pSpace } from '../../../src/parentTheme'
import { usePrefs, usePrefsHydrated } from '../../../src/store/prefs'
import { PListScreen, PText, SectionTitle } from '../../../src/ui/parent'

export default function ParentFees() {
  const t = useT('parentCore')
  const auth = useT('auth')
  const { child } = useSelectedChild()
  const { children } = useChildren()
  const account = useFeeAccount(child?.id ?? null)
  const config = useOnlineConfig()
  const hydrated = usePrefsHydrated()
  const [following, setFollowing] = useState<StartedPayment | null>(null)
  const [paying, setPaying] = useState(false)
  /** The receipt open in the sheet, and whose it is (a payment's receipt may be another child's than the one on screen). */
  const [receipt, setReceipt] = useState<{ id: string; no: string; childId: string } | null>(null)
  /** A payment made before ZoCampus (no receipt number) open in the same sheet as its payment record. */
  const [record, setRecord] = useState<PaymentRecordView | null>(null)
  const { download, busyKey } = useReceiptDownload()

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
  const today = useFeesToday()
  const childId = child?.id
  const childName = child?.name ?? null
  const className = account.data?.className ?? null
  const targetOf = useCallback(
    (doc: PaymentDoc): DownloadTarget | null => {
      if (doc.kind === 'record') return { kind: 'record', payment: doc.payment, studentName: childName, className }
      return childId ? { kind: 'receipt', childId, id: doc.id, no: doc.no } : null
    },
    [childId, childName, className],
  )
  const openDoc = useCallback(
    (doc: PaymentDoc) => {
      const target = targetOf(doc)
      if (target?.kind === 'receipt') setReceipt({ id: target.id, no: target.no, childId: target.childId })
      else if (target) setRecord(target)
    },
    [targetOf],
  )
  const downloadDoc = useCallback(
    (doc: PaymentDoc) => {
      const target = targetOf(doc)
      if (target) void download(target)
    },
    [targetOf, download],
  )
  const renderPayment = useCallback<ListRenderItem<ApiAccountPayment>>(
    ({ item }) => {
      const target = targetOf(paymentDoc(item))
      return (
        <FeesPaymentRow
          payment={item}
          dayMonth={dayMonth}
          onOpen={openDoc}
          onDownload={downloadDoc}
          busy={!!target && busyKey === downloadKey(target)}
          downloading={busyKey !== null}
        />
      )
    },
    [dayMonth, openDoc, downloadDoc, targetOf, busyKey],
  )

  const shown = child && account.data && account.status === 'success' ? account.data : null
  // The design's page heading: the year and when the account was read, over "Fees & receipts".
  const eyebrow = shown
    ? [
        t('native.fees.academicYear', { year: shown.year.label }),
        account.dataUpdatedAt ? auth('app.updatedAt', { time: formatTime(new Date(account.dataUpdatedAt)) }) : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : null
  const header = (
    <View style={styles.heading}>
      {eyebrow ? (
        <PText variant="label" tone="variant" tabular>
          {eyebrow}
        </PText>
      ) : null}
      <PText variant="display" accessibilityRole="header">
        {t('native.fees.pageTitle')}
      </PText>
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
      <ReceiptSheet
        childId={receipt?.childId ?? child?.id ?? ''}
        receipt={receipt}
        record={record}
        onClose={() => {
          setReceipt(null)
          setRecord(null)
        }}
      />
    </>
  )

  // One ListScreen whatever the account's state, so a refetch that fails (or any other change of state) never swaps the
  // screen's root and remounts the sheets with what is typed in them. With the account in: the summary and instalments
  // cards, then the payment history as a virtualised list of glass cards (years of receipts can pass 50). Otherwise the
  // list is empty and the loading, error or "not available" state sits under the header.
  return (
    <PListScreen
      header={<ParentHeader />}
      data={shown ? activePayments(shown) : NO_PAYMENTS}
      keyExtractor={paymentId}
      renderItem={renderPayment}
      rowGap={pSpace.md}
      top={
        <View style={styles.sections}>
          {header}
          {followingCard}
          {shown ? (
            <>
              <FeesSummaryCard
                account={shown}
                config={config.data}
                today={today}
                dayMonth={dayMonth}
                pending={
                  openOrder && blocked
                    ? { childName: openFor, onShow: showingOpen ? undefined : () => setFollowing(openOrder) }
                    : null
                }
                onPay={() => setPaying(true)}
              />
              <FeesInstalmentsCard account={shown} today={today} dayMonth={dayMonth} />
              <SectionTitle title={t('fees.history')} />
            </>
          ) : (
            <>
              <Loadable
                status={child ? account.status : 'loading'}
                error={account.error}
                retry={() => void account.refetch()}
              >
                {child && account.isSuccess ? (
                  <FeesEmpty title={t('fees.notAvailableTitle')} description={t('fees.notAvailableDesc')} />
                ) : null}
              </Loadable>
              <UpdatedAt at={account.dataUpdatedAt} />
            </>
          )}
        </View>
      }
      ListEmptyComponent={
        shown ? <FeesEmpty title={t('fees.noPaymentsTitle')} description={t('fees.noPaymentsDesc')} /> : undefined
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

const styles = StyleSheet.create({
  sections: { gap: pSpace.xl },
  heading: { gap: pSpace.xs, paddingTop: pSpace.xs },
})
