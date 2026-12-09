import { useState } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'
import { amountInWords, formatDate, formatMonthYear, formatPay, parseISODate } from '@shared/format'
import type { ApiMyPayslips, ApiPayslip, PayLine } from '@shared/payroll'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { colors } from '../../theme'
import { Card, EmptyState, ListRow, Sheet, Text } from '../../ui'
import { Row, StatusPill } from './shared'

/** Money on a payslip: integer paise through the shared formatting (₹75,600, or ₹640.50 with paise). */
export const payFromPaise = (paise: number) => formatPay(paise / 100)

/** Published payslips by month; one opens its breakdown. Read-only (no print). */
export function PayslipsTab({ payslips }: { payslips: ApiMyPayslips }) {
  const me = useT('me')
  const lang = usePrefs((s) => s.language)
  const [openId, setOpenId] = useState<string | null>(null)
  const selected = payslips.items.find((p) => p.id === openId) ?? null

  if (payslips.items.length === 0)
    return <EmptyState title={me('pay.empty.title')} description={me('pay.empty.desc')} />
  return (
    <View style={{ gap: 12 }}>
      <Text variant="caption" tone="ink3">
        {me('native.staff.me.pay.hint')}
      </Text>
      {payslips.items.map((p) => (
        <Card key={p.id} style={{ paddingVertical: 4 }}>
          <ListRow
            title={formatMonthYear(p.month, lang)}
            subtitle={`${me('pay.col.net')} ${payFromPaise(p.netPaise)}${p.paidOn ? ` · ${me('pay.paidOn', { date: formatDate(parseISODate(p.paidOn), { lang, year: true }) })}` : ''}`}
            trailing={<StatusPill tone="good" label={me('pay.paid')} />}
            onPress={() => setOpenId(p.id)}
          />
        </Card>
      ))}
      <Sheet
        visible={selected !== null}
        onClose={() => setOpenId(null)}
        title={selected ? me('pay.title', { month: formatMonthYear(selected.month, lang) }) : ''}
      >
        {selected ? <Breakdown slip={selected} /> : null}
      </Sheet>
    </View>
  )
}

function Lines({
  title,
  lines,
  totalLabel,
  total,
  testID,
}: {
  title: string
  lines: PayLine[]
  totalLabel: string
  total: number
  testID: string
}) {
  return (
    <View style={{ gap: 6 }}>
      <Text variant="label" tone="ink3">
        {title}
      </Text>
      <View style={styles.box}>
        {lines.map((l, i) => (
          <Row key={`${l.code}-${i}`} label={l.label} value={payFromPaise(l.amountPaise)} />
        ))}
        <View style={styles.total}>
          <Text variant="body" weight="bold">
            {totalLabel}
          </Text>
          <Text variant="body" weight="bold" testID={testID}>
            {payFromPaise(total)}
          </Text>
        </View>
      </View>
    </View>
  )
}

function Breakdown({ slip }: { slip: ApiPayslip }) {
  const me = useT('me')
  return (
    <ScrollView contentContainerStyle={{ gap: 16, paddingBottom: 8 }}>
      {slip.lopHalfDays > 0 ? (
        <Text variant="body" tone="ink2">
          {`${me('pay.daysPaid', { paid: slip.paidHalfDays / 2, total: slip.monthDays })} · ${me('pay.lop', { days: slip.lopHalfDays / 2 })}`}
        </Text>
      ) : null}
      <Lines
        title={me('pay.earnings')}
        lines={slip.earnings}
        totalLabel={me('pay.col.gross')}
        total={slip.grossPaise}
        testID="payslip-gross"
      />
      <Lines
        title={me('pay.col.deductions')}
        lines={slip.deductions}
        totalLabel={me('pay.totalDeductions')}
        total={slip.deductionsPaise}
        testID="payslip-deductions"
      />
      <View style={styles.net}>
        <Text variant="label" tone="ink2">
          {me('pay.col.net')}
        </Text>
        <Text variant="display" testID="payslip-net">
          {payFromPaise(slip.netPaise)}
        </Text>
        {/* Amount in words stays English in every language, as printed on Indian payslips. */}
        <Text variant="caption" tone="ink3">
          {amountInWords(slip.netPaise / 100)}
        </Text>
      </View>
      <Text variant="caption" tone="ink3">
        {me('pay.equation', {
          gross: payFromPaise(slip.grossPaise),
          deductions: payFromPaise(slip.deductionsPaise),
          net: payFromPaise(slip.netPaise),
        })}
      </Text>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 12, gap: 8 },
  total: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: colors.line,
    paddingTop: 8,
  },
  net: { backgroundColor: colors.paper2, borderRadius: 12, padding: 16, gap: 4 },
})
