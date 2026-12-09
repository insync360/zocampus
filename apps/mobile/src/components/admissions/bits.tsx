// Small pieces of the Admissions tab: a lead's row and stage pill, the visits waiting on this phone (with Try again
// and a Discard that first says the proof will be lost).
import { memo, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import type { ApiLead, EnquiryStage } from '@shared/admissions-field'
import { formatRelativeDay } from '@shared/format'
import { discardVisit, retryVisit, type WaitingVisit } from '../../data/staff/admissions'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { colors, radii } from '../../theme'
import { Button, Card, ListRow, Sheet, Text, useToast } from '../../ui'
import { Pill, type PillTone } from '../inbox/bits'
import { waitingText } from './visitText'

const STAGE_TONE: Record<EnquiryStage, PillTone> = {
  new: 'warn',
  contacted: 'neutral',
  visit: 'neutral',
  applied: 'neutral',
  test: 'neutral',
  offered: 'good',
  admitted: 'good',
  lost: 'bad',
}

export function StagePill({ stage }: { stage: EnquiryStage }) {
  const n = useT('native')
  return <Pill tone={STAGE_TONE[stage]} label={n(`admissions.stage.${stage}`)} />
}

/** "Follow-up today" / "Follow-up Tue, 15 Dec", or null without one. */
export function useFollowUpText(): (lead: Pick<ApiLead, 'nextFollowUp'>, today: string) => string | null {
  const n = useT('native')
  const lang = usePrefs((s) => s.language)
  return (lead, today) =>
    lead.nextFollowUp ? n('admissions.followUp', { date: formatRelativeDay(lead.nextFollowUp, today, lang) }) : null
}

export const LeadRow = memo(function LeadRow({
  lead,
  today,
  onOpen,
}: {
  lead: ApiLead
  today: string
  onOpen: (id: string) => void
}) {
  const n = useT('native')
  const followUp = useFollowUpText()(lead, today)
  const overdue = !!lead.nextFollowUp && lead.nextFollowUp < today && lead.stage !== 'admitted' && lead.stage !== 'lost'
  const subtitle = [`${lead.classApplying} · ${lead.parentName}`, followUp, overdue ? n('admissions.overdue') : null]
    .filter(Boolean)
    .join(' · ')
  return (
    <Card>
      <ListRow
        title={lead.childName}
        subtitle={subtitle}
        trailing={<StagePill stage={lead.stage} />}
        onPress={() => onOpen(lead.id)}
      />
    </Card>
  )
})

/** The person's visits not on the server yet, each with what is happening and, when stuck, Try again and Discard. */
export function WaitingVisits({ visits }: { visits: readonly WaitingVisit[] }) {
  const n = useT('native')
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<WaitingVisit | null>(null)
  if (!visits.length) return null

  async function retry(id: string) {
    setBusy(id)
    try {
      await retryVisit(id)
    } catch {
      // Still offline: it stays waiting, and its card says so.
    } finally {
      setBusy(null)
    }
  }

  async function discard(v: WaitingVisit) {
    setConfirm(null)
    await discardVisit(v.id)
    toast.show(n('admissions.discarded'), 'info')
  }

  return (
    <View style={styles.list}>
      <Text variant="heading" accessibilityRole="header">
        {n('admissions.waitingTitle')}
      </Text>
      {visits.map((v) => {
        const stuck = v.state !== 'waiting'
        return (
          <View key={v.id} style={[styles.card, stuck && styles.stuck]} testID={`waiting-${v.id}`}>
            <Text variant="body" weight="semibold">
              {v.item.label ?? ''}
            </Text>
            <Text variant="caption" tone={stuck ? 'bad' : 'ink2'} accessibilityRole={stuck ? 'alert' : undefined}>
              {waitingText(v, n)}
            </Text>
            {stuck ? (
              <View style={styles.actions}>
                <Button label={n('admissions.tryAgain')} loading={busy === v.id} onPress={() => void retry(v.id)} />
                <Button label={n('admissions.discard')} tone="secondary" onPress={() => setConfirm(v)} />
              </View>
            ) : null}
          </View>
        )
      })}
      <Sheet visible={confirm !== null} onClose={() => setConfirm(null)} title={n('admissions.discardTitle')}>
        <View style={styles.sheet}>
          <Text variant="body">{n('admissions.discardBody')}</Text>
          <Button
            label={n('admissions.discardConfirm')}
            tone="destructive"
            onPress={() => confirm && void discard(confirm)}
          />
          <Button label={n('admissions.keep')} tone="secondary" onPress={() => setConfirm(null)} />
        </View>
      </Sheet>
    </View>
  )
}

const styles = StyleSheet.create({
  list: { gap: 8 },
  card: {
    gap: 6,
    padding: 12,
    borderRadius: radii.card,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.paper,
  },
  stuck: { borderColor: colors.bad },
  actions: { gap: 8 },
  sheet: { gap: 12 },
})
