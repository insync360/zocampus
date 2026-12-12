// The Fees tab's instalments card (fees design, "Instalments Card"): each term with its amount, when it was paid
// (and on which receipt) or when it falls due, and a status pill.
import type { ApiFeeAccount, ApiFeeAccountInstalment } from '@shared/fee-setup'
import { rupeesOfPaise } from '@shared/fee-ledger'
import { StyleSheet, View } from 'react-native'
import { duePill } from '../../data/fees'
import { useT } from '../../i18n'
import { pSpace } from '../../parentTheme'
import { GlassCard, PText } from '../../ui/parent'
import { FeesPill, pillLabel } from './FeesBits'

export interface FeesInstalmentsCardProps {
  account: ApiFeeAccount
  today: string
  dayMonth: (iso: string) => string
}

export function FeesInstalmentsCard({ account, today, dayMonth }: FeesInstalmentsCardProps) {
  const t = useT('parentCore')
  const terms = account.instalments.filter((i) => i.kind === 'instalment')
  return (
    <GlassCard style={styles.card}>
      <View style={styles.between}>
        <PText variant="titleLg" accessibilityRole="header" style={styles.grow}>
          {t('fees.instalments')}
        </PText>
        <PText variant="labelSm" tone="variant" tabular>
          {t('fees.paidCount', {
            paid: terms.filter((i) => i.remainingPaise === 0).length,
            total: terms.length,
          })}
        </PText>
      </View>
      <View style={styles.rows}>
        {account.instalments.map((inst) => (
          <InstalmentRow key={`${inst.kind}-${inst.seq}-${inst.name}`} inst={inst} today={today} dayMonth={dayMonth} />
        ))}
      </View>
    </GlassCard>
  )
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
      <View style={styles.grow}>
        <PText variant="title" tabular>{`${inst.name} · ${rupeesOfPaise(inst.amountPaise)}`}</PText>
        <PText variant="bodySm" tone={pill?.tone === 'bad' ? 'error' : 'variant'} tabular>
          {sub}
        </PText>
      </View>
      {paid ? (
        <FeesPill tone="good" label={t('fees.status.paid')} />
      ) : pill ? (
        <FeesPill tone={pill.tone} label={pillLabel(pill, t, c)} />
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  card: { gap: pSpace.md },
  rows: { gap: pSpace.md },
  between: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: pSpace.md },
  grow: { flexShrink: 1, flexGrow: 1, gap: 2 },
})
