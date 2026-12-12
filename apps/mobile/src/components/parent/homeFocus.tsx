import type { LucideIcon } from 'lucide-react-native'
import type { ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { formatDateTime, formatDayMonth, formatRelativeDay, formatRupeesFromPaise, parseISODate } from '@shared/format'
import { feeSummary } from '../../data/home'
import { useT } from '../../i18n'
import { pColors, pRadii, pSizes, pSpace, type PTone } from '../../parentTheme'
import { usePrefs } from '../../store/prefs'
import { GlassCard, iconFor, PButton, PText, StatusPill } from '../../ui/parent'
import { Loadable, type LoadStatus } from '../Loadable'

export interface FocusLoad {
  status: LoadStatus
  error: unknown
  retry: () => void
}

/** A round icon well on the right of a focus card (decorative). */
function IconWell({ icon: Icon, tone = 'variant' }: { icon: LucideIcon; tone?: 'variant' | 'primary' }) {
  return (
    <View style={styles.well} importantForAccessibility="no-hide-descendants" accessible={false}>
      <Icon color={tone === 'primary' ? pColors.primary : pColors.onSurfaceVariant} size={20} strokeWidth={2} />
    </View>
  )
}

/**
 * One of home_dashboard's "Today's focus" cards: a status pill, then the headline, and an icon well on the right.
 * `onPress` makes the whole card one button (card-interactive), spoken as `accessibilityLabel`, but only once its load
 * has succeeded: while loading or after a failed refetch (stale data kept) the card stays plain, so Loadable's Retry is
 * its own button and not wrapped in the card's.
 */
function FocusCard({
  pill,
  icon,
  iconTone,
  load,
  onPress,
  accessibilityLabel,
  children,
}: {
  pill: { tone: PTone; label: string; dot?: boolean }
  icon: LucideIcon
  iconTone?: 'variant' | 'primary'
  load: FocusLoad
  onPress?: () => void
  accessibilityLabel?: string
  children: ReactNode
}) {
  const loaded = load.status === 'success' || load.status === 'ready'
  const pressable = loaded ? onPress : undefined
  return (
    <GlassCard style={styles.card} onPress={pressable} accessibilityLabel={pressable ? accessibilityLabel : undefined}>
      <View style={styles.head}>
        <View style={styles.grow}>
          <StatusPill tone={pill.tone} dot={pill.dot} label={pill.label} />
        </View>
        <IconWell icon={icon} tone={iconTone} />
      </View>
      <Loadable status={load.status} error={load.error} retry={load.retry}>
        {children}
      </Loadable>
    </GlassCard>
  )
}

/** The fees card (card-action): what is due and by when, or "Paid", with the pay button. */
export function FeesFocusCard({
  account,
  load,
  onPay,
}: {
  account: Parameters<typeof feeSummary>[0] | null | undefined
  load: FocusLoad
  onPay: () => void
}) {
  const t = useT('parentCore')
  const lang = usePrefs((s) => s.language)
  const summary = account ? feeSummary(account) : null
  const due = !!summary && summary.duePaise > 0 && !!summary.nextDue
  const amount = summary ? formatRupeesFromPaise(summary.duePaise) : ''
  const date = summary?.nextDue ? formatDayMonth(parseISODate(summary.nextDue.dueDate), lang) : ''
  const pill = due
    ? { tone: summary.overdue ? ('bad' as const) : ('warn' as const), dot: true, label: t('home.tile.feesDue') }
    : { tone: 'neutral' as const, label: t('home.tile.feesDue') }
  return (
    <FocusCard pill={pill} icon={iconFor('account_balance_wallet')} load={load}>
      {!account || !summary ? (
        <PText variant="body" tone="variant">
          {`— · ${t('home.tile.noFeeAccount')}`}
        </PText>
      ) : due ? (
        <View style={styles.rows}>
          <PText variant="headline" tabular>
            {amount}
          </PText>
          <PText variant="body" tone={summary.overdue ? 'error' : 'variant'}>
            {t(summary.overdue ? 'home.tile.overdueOn' : 'home.tile.by', { date })}
          </PText>
          <PButton
            label={summary.overdue ? t('home.payOverdue', { amount }) : t('home.payBy', { amount, date })}
            onPress={onPay}
          />
        </View>
      ) : (
        <View style={styles.rows}>
          <PText variant="headline">{t('home.tile.paid')}</PText>
          <PText variant="body" tone="good">
            {t('allFeesPaid')}
          </PText>
        </View>
      )}
    </FocusCard>
  )
}

interface LatestHomework {
  subject: string
  homework: { id: string; title: string; dueDate: string; postedAt: string; attachment: unknown }
}

/** The latest homework (card-interactive): subject and title with when it is due; opens it in Learning. */
export function HomeworkFocusCard({
  latest,
  today,
  load,
  onOpen,
}: {
  latest: LatestHomework | null | undefined
  today: string
  load: FocusLoad
  onOpen: (id: string) => void
}) {
  const t = useT('parentCore')
  const lang = usePrefs((s) => s.language)
  const Clock = iconFor('schedule')
  const hw = latest?.homework
  return (
    <FocusCard
      pill={{ tone: 'warn', label: t('native.home.homeworkTitle') }}
      icon={iconFor('north_east')}
      load={load}
      onPress={hw ? () => onOpen(hw.id) : undefined}
      accessibilityLabel={hw?.title}
    >
      {latest && hw ? (
        <View style={styles.rows}>
          <PText variant="titleLg">
            {t(hw.dueDate < today ? 'home.feed.hwWasDue' : 'home.feed.hwDue', {
              subject: latest.subject,
              title: hw.title,
              when: formatRelativeDay(hw.dueDate, today, lang),
            })}
          </PText>
          <View style={styles.meta}>
            <Clock color={pColors.onSurfaceVariant} size={16} strokeWidth={2} />
            <PText variant="bodySm" tone="variant" style={styles.grow}>
              {`${formatDateTime(hw.postedAt, today, lang)}${hw.attachment ? ` · ${t('home.feed.oneAttachment')}` : ''}`}
            </PText>
          </View>
        </View>
      ) : (
        <PText variant="body" tone="variant">
          {t('native.home.homeworkEmpty')}
        </PText>
      )}
    </FocusCard>
  )
}

interface UnreadCircular {
  id: string
  title: string
  sentBy: string
  sentAt: string
}

/** The latest unread circular for this child (card-interactive): opens it in the Inbox. */
export function CircularFocusCard({
  notice,
  today,
  load,
  onOpen,
  onOpenInbox,
}: {
  notice: UnreadCircular | null | undefined
  today: string
  load: FocusLoad
  onOpen: (id: string) => void
  onOpenInbox: () => void
}) {
  const t = useT('parentCore')
  const lang = usePrefs((s) => s.language)
  return (
    <FocusCard
      pill={{ tone: 'info', dot: true, label: t('native.home.circularTitle') }}
      icon={iconFor('description')}
      iconTone="primary"
      load={load}
      onPress={notice ? () => onOpen(notice.id) : undefined}
      accessibilityLabel={notice?.title}
    >
      {notice ? (
        <View style={styles.rows}>
          <PText variant="titleLg">{notice.title}</PText>
          <PText variant="bodySm" tone="variant">
            {`${t('home.feed.from', { name: notice.sentBy })} · ${t('home.feed.unread')} · ${formatDateTime(notice.sentAt, today, lang)}`}
          </PText>
        </View>
      ) : (
        <View style={styles.rows}>
          <PText variant="body" tone="variant">
            {t('native.home.circularEmpty')}
          </PText>
          <PButton tone="secondary" label={t('home.empty.action')} onPress={onOpenInbox} />
        </View>
      )}
    </FocusCard>
  )
}

const styles = StyleSheet.create({
  card: { gap: pSpace.md },
  head: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: pSpace.md },
  grow: { flex: 1, minWidth: 0 },
  well: {
    width: 40,
    height: 40,
    borderRadius: pRadii.full,
    backgroundColor: pColors.surfaceContainer,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rows: { gap: pSpace.sm },
  meta: { flexDirection: 'row', alignItems: 'center', gap: pSpace.xs, minHeight: pSizes.iconSm },
})
