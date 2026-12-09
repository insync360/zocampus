// The principal's Money tab (Ruling S-R3: only what the API gives; no expenses): summary tiles, the outstanding and
// collection reports as lists, the defaulters, and fee reminders by app or WhatsApp. A reminder shows its estimate
// first (who is reminded, what it costs) and only then can be sent. WhatsApp is offered only when
// GET /fees/reminders/channels says it is configured; the whole action only when /v1/me allows finance.remind.
import { useState } from 'react'
import { Linking, StyleSheet, View } from 'react-native'
import { formatDate, formatINRPaise, formatRupeesFromPaise, parseISODate } from '@shared/format'
import { reminderSentVia, whatsappBlock } from '@shared/fee-reminder-send'
import type { ReminderSendChannel } from '@shared/fee-reports'
import { Loadable } from '../../../src/components/Loadable'
import { OutboxBanner } from '../../../src/components/OutboxBanner'
import { UpdatedAt } from '../../../src/components/UpdatedAt'
import { Pill, useWriteError } from '../../../src/components/inbox/bits'
import { telUrl } from '../../../src/data/staff/students'
import {
  useMay,
  usePrincipalMoney,
  useReminderChannels,
  useReminderEstimate,
  useSendReminders,
} from '../../../src/data/staff/principal-school'
import { useT } from '../../../src/i18n'
import { colors } from '../../../src/theme'
import { Button, Card, EmptyState, Screen, Sheet, Text, useToast } from '../../../src/ui'

const SHOWN = 20

export default function PrincipalMoney() {
  const t = useT('principal')
  const data = usePrincipalMoney()
  return (
    <Screen>
      <View style={styles.gap}>
        <Text variant="title" accessibilityRole="header">
          {t('money.title')}
        </Text>
        <OutboxBanner />
        <Loadable status={data.status} error={data.error} retry={data.refetch}>
          <Body data={data} />
        </Loadable>
      </View>
    </Screen>
  )
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <Card style={styles.tile}>
      <Text variant="caption" tone="ink3">
        {label}
      </Text>
      <Text variant="title" accessibilityLabel={`${label}: ${value}`}>
        {value}
      </Text>
      <Text variant="caption" tone="ink3">
        {sub}
      </Text>
    </Card>
  )
}

function Body({ data }: { data: ReturnType<typeof usePrincipalMoney> }) {
  const t = useT('principal')
  const c = useT('common')
  const tp = useT('parentCore')
  const modeLabel = (key: string) =>
    ['cash', 'cheque', 'dd', 'upi', 'card', 'netbanking'].includes(key) ? tp(`mode.${key}`) : key
  const s = data.summary
  const dues = typeof s?.outstandingPaise === 'number'
  const hidden = t('fees.notShown')
  const items = data.defaulters?.items ?? []
  const mayRemind = useMay('finance.remind')
  const [channel, setChannel] = useState<ReminderSendChannel | null>(null)
  const channels = useReminderChannels(mayRemind)
  const whatsappReady = channels.data?.whatsapp === 'available'
  const remind = mayRemind && items.length > 0

  return (
    <View style={styles.gap}>
      <View style={styles.tiles} accessibilityLabel={t('money.glance')}>
        <Tile
          label={t('money.tile.collectedToday')}
          value={s ? formatRupeesFromPaise(s.collectedTodayPaise) : '—'}
          sub={t('money.tile.collectedTodaySub')}
        />
        <Tile
          label={t('money.tile.thisMonth')}
          value={s ? formatRupeesFromPaise(s.collectedThisMonthPaise) : '—'}
          sub={s?.today ? formatDate(parseISODate(s.today)) : ''}
        />
        <Tile
          label={t('money.tile.outstanding')}
          value={dues ? formatRupeesFromPaise(s!.outstandingPaise!) : '—'}
          sub={dues ? t('money.tile.outstandingSub', { count: s?.outstandingStudents ?? 0 }) : hidden}
        />
        <Tile
          label={t('money.tile.collection')}
          value={dues && typeof s?.collectionRate === 'number' ? `${Math.round(s.collectionRate * 100)}%` : '—'}
          sub={dues ? t('money.tile.collectionSub') : hidden}
        />
      </View>

      <Text variant="heading" accessibilityRole="header">
        {t('money.defaulters.title')}
      </Text>
      {remind ? (
        <View style={styles.gap}>
          <Text variant="caption" tone="ink3">
            {t('native.staff.principal.remindFamilies', { count: items.length })}
          </Text>
          <Button label={t('money.sendInApp')} onPress={() => setChannel('app')} />
          {whatsappReady ? (
            <Button tone="secondary" label={t('money.sendWhatsApp')} onPress={() => setChannel('whatsapp')} />
          ) : null}
        </View>
      ) : null}
      {items.length === 0 ? (
        <EmptyState
          title={dues ? t('money.noOverdueTitle') : hidden}
          description={dues ? t('money.noOverdueDesc') : t('fees.notShownDesc')}
        />
      ) : (
        <View>
          {items.slice(0, SHOWN).map((d) => {
            const tel = d.guardianPhone ? telUrl(d.guardianPhone) : null
            return (
              <View key={d.student.id} style={styles.line}>
                <View style={styles.between}>
                  <Text variant="body" weight="semibold" style={styles.flex}>
                    {d.student.name}
                  </Text>
                  <Text variant="body" weight="semibold">
                    {formatRupeesFromPaise(d.overduePaise)}
                  </Text>
                </View>
                <Text variant="caption" tone="ink3">
                  {`${d.student.sectionLabel ?? ''} · ${t('money.daysOverdue')}: ${c('days', { count: d.daysOverdue })}`}
                </Text>
                <View style={styles.wrapRow}>
                  {d.lastReminder ? (
                    <Pill
                      label={t('native.staff.principal.lastReminder', {
                        date: formatDate(parseISODate(d.lastReminder.sentOn)),
                      })}
                    />
                  ) : null}
                  {!d.reachable ? <Pill tone="warn" label={t('native.staff.principal.notReachable')} /> : null}
                  {tel ? (
                    <Button
                      tone="secondary"
                      label={t('money.call', { name: d.guardianName ?? d.student.name })}
                      onPress={() => void Linking.openURL(tel)}
                    />
                  ) : null}
                </View>
              </View>
            )
          })}
          <Text variant="caption" tone="ink3">
            {t('native.staff.principal.showing', { shown: Math.min(SHOWN, items.length), total: items.length })}
          </Text>
        </View>
      )}

      <Text variant="heading" accessibilityRole="header">
        {t('native.staff.principal.outstandingTitle')}
      </Text>
      <Loadable status={data.outstandingStatus} retry={data.refetch}>
        {data.outstanding && data.outstanding.rows.length > 0 ? (
          data.outstanding.rows.map((r) => (
            <View key={r.sectionId ?? r.sectionLabel} style={styles.line}>
              <View style={styles.between}>
                <Text variant="body" weight="semibold" style={styles.flex}>
                  {r.sectionLabel}
                </Text>
                <Text variant="body">{formatRupeesFromPaise(r.overduePaise)}</Text>
              </View>
              <Text variant="caption" tone="ink3">
                {t('native.staff.principal.outstandingRow', {
                  students: r.overdueStudents,
                  overdue: formatRupeesFromPaise(r.overduePaise),
                })}
              </Text>
            </View>
          ))
        ) : (
          <EmptyState title={t('money.nothingOverdue')} description={t('money.nothingOverdueDesc')} />
        )}
      </Loadable>

      <Text variant="heading" accessibilityRole="header">
        {t('native.staff.principal.collectionsTitle')}
      </Text>
      <Loadable status={data.collectionsStatus} retry={data.refetch}>
        {data.collections ? (
          <View style={styles.gap}>
            <Text variant="body" weight="semibold">
              {t('native.staff.principal.collectedTotal', {
                amount: formatRupeesFromPaise(data.collections.totalPaise),
                count: data.collections.count,
              })}
            </Text>
            <Text variant="label">{t('native.staff.principal.byMode')}</Text>
            {data.collections.byMode.map((m) => (
              <View key={m.key} style={styles.between}>
                <Text variant="body" style={styles.flex}>
                  {modeLabel(m.key)}
                </Text>
                <Text variant="body">{formatRupeesFromPaise(m.amountPaise)}</Text>
              </View>
            ))}
            <Text variant="label">{t('native.staff.principal.byClass')}</Text>
            {data.collections.byClass.map((m) => (
              <View key={m.key} style={styles.between}>
                <Text variant="body" style={styles.flex}>
                  {m.key}
                </Text>
                <Text variant="body">{formatRupeesFromPaise(m.amountPaise)}</Text>
              </View>
            ))}
          </View>
        ) : null}
      </Loadable>
      <UpdatedAt at={data.updatedAt} />

      {channel ? (
        <ReminderSheet channel={channel} studentIds={items.map((d) => d.student.id)} onClose={() => setChannel(null)} />
      ) : null}
    </View>
  )
}

/** The estimate first (who is reminded, what it costs), then Send. */
function ReminderSheet({
  channel,
  studentIds,
  onClose,
}: {
  channel: ReminderSendChannel
  studentIds: string[]
  onClose: () => void
}) {
  const t = useT('principal')
  const toast = useToast()
  const writeError = useWriteError()
  const estimate = useReminderEstimate(studentIds, channel, true)
  const send = useSendReminders()
  const e = estimate.data
  // No WhatsApp message would go (test mode, the monthly cap, or no guardian with WhatsApp): Send stays off, and says why.
  const block = channel === 'whatsapp' && e ? whatsappBlock(e) : null
  const description = !e
    ? estimate.isError
      ? writeError(estimate.error)
      : t('money.dialog.working')
    : block
      ? t(block === 'held_back' ? 'money.dialog.whatsappHeldBack' : 'money.dialog.whatsappNoGuardian')
      : channel === 'whatsapp'
        ? t('money.dialog.descWhatsApp', {
            count: e.whatsapp,
            inApp: e.inApp,
            cost: formatINRPaise(e.estimatedPaise / 100),
          })
        : t('money.dialog.descApp', { count: e.inApp })

  async function go() {
    try {
      const run = await send.mutateAsync({ studentIds, channel })
      onClose()
      const missed = run.skipped.not_reachable
      if (run.accounts === 0) {
        toast.show(
          `${t('money.remindNone')}\n${missed ? t('money.unreachable', { count: missed }) : t('money.remindNoneDesc')}`,
          'info',
        )
      } else {
        const via = reminderSentVia(channel, run)
        toast.show(
          `${via === 'whatsapp' ? t('money.sentWhatsApp') : t('money.sentInApp')}\n${t('money.remindedDesc', { count: run.accounts })}`,
          'success',
        )
      }
    } catch (error) {
      toast.show(`${t('money.remindFailed')}\n${writeError(error)}`, 'error')
    }
  }

  return (
    <Sheet
      visible
      onClose={onClose}
      title={channel === 'whatsapp' ? t('money.dialog.titleWhatsApp') : t('money.dialog.titleApp')}
    >
      <View style={styles.gap}>
        <Text variant="label">{t('native.staff.principal.estimate')}</Text>
        <Text variant="body">{description}</Text>
        {e && e.skipped.not_reachable > 0 ? (
          <Text variant="caption" tone="ink3">
            {t('money.unreachable', { count: e.skipped.not_reachable })}
          </Text>
        ) : null}
        <Text variant="caption" tone="ink3">
          {channel === 'whatsapp' ? t('money.dialog.bodyWhatsApp') : t('money.dialog.bodyApp')}
        </Text>
        <Button
          label={channel === 'whatsapp' ? t('money.sendWhatsApp') : t('money.sendInApp')}
          loading={send.isPending}
          disabled={!e || e.accounts === 0 || Boolean(block)}
          onPress={() => void go()}
        />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  gap: { gap: 12 },
  flex: { flex: 1 },
  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tile: { flexGrow: 1, flexBasis: '45%', gap: 2 },
  line: { gap: 4, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  between: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  wrapRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
})
