// "Waiting for you" on the principal's Today (the web's WaitingCard list): staff leave requests (the shared
// StaffLeaveCard), reimbursement claims, and marks submitted for moderation (approve, or send back with a reason).
// Each kind shows only when /v1/me allows deciding it. A decision someone else made first is said plainly and the
// lists refresh, so the card goes; one decision at a time from here.
import { useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { formatDate, formatDateTime, formatRupeesFromPaise, parseISODate } from '@shared/format'
import { MAX_MODERATION_REASON } from '@shared/exams'
import type { ApiClaim } from '@shared/hr'
import {
  isStaleDecision,
  useDecideClaim,
  useDecideStaffLeave,
  useModeratePaper,
  useWaiting,
  type WaitingPaper,
} from '../../data/staff/principal'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { Button, Card, EmptyState, Sheet, Text, TextField, useToast } from '../../ui'
import { Pill, useWriteError } from '../inbox/bits'
import { Loadable } from '../Loadable'
import { StaffLeaveCard } from './StaffLeaveCard'

export function PrincipalWaiting() {
  const t = useT('principal')
  const c = useT('common')
  const waiting = useWaiting()
  const leaveDecision = useDecideStaffLeave()
  const count = waiting.leave.length + waiting.claims.length + waiting.papers.length
  if (waiting.none) return null
  return (
    <Card style={styles.card}>
      <View style={styles.between}>
        <Text variant="heading" accessibilityRole="header" style={styles.flex}>
          {t('today.waiting.title')}
        </Text>
        {count ? <Pill label={String(count)} /> : null}
      </View>
      {count ? (
        <View style={styles.list} accessibilityLabel={t('today.waiting.listLabel')}>
          {waiting.leave.map((r) => (
            <StaffLeaveCard key={`leave-${r.id}`} request={r} myStaffId={waiting.myStaffId} decision={leaveDecision} />
          ))}
          {waiting.claims.map((claim) => (
            <ClaimCard key={`claim-${claim.id}`} claim={claim} />
          ))}
          {waiting.papers.map((p) => (
            <PaperCard key={`marks-${p.paper.id}`} item={p} />
          ))}
        </View>
      ) : waiting.loading ? (
        <Loadable status="pending" retry={waiting.refetch}>
          {null}
        </Loadable>
      ) : null}
      {waiting.failed ? (
        <EmptyState
          title={t('today.waiting.failedTitle')}
          description={t('today.waiting.failedDesc')}
          action={{ label: c('retry'), onPress: waiting.refetch }}
        />
      ) : !count && !waiting.loading ? (
        <EmptyState title={t('today.waiting.emptyTitle')} description={t('today.waiting.emptyDesc')} />
      ) : null}
    </Card>
  )
}

function ClaimCard({ claim }: { claim: ApiClaim }) {
  const t = useT('principal')
  const lang = usePrefs((s) => s.language)
  const toast = useToast()
  const writeError = useWriteError()
  const { decide, deciding } = useDecideClaim()
  const name = claim.staff.name
  async function go(decision: 'approved' | 'rejected') {
    try {
      const done = await decide(claim, decision)
      if (done === null) return
      toast.show(
        decision === 'approved' ? t('waiting.claimApproved') : t('waiting.claimRejected'),
        decision === 'approved' ? 'success' : 'info',
      )
    } catch (error) {
      toast.show(isStaleDecision(error) ? t('native.staff.principal.today.claimDecided') : writeError(error), 'error')
    }
  }
  const receipt = claim.receipt
    ? t('waiting.claim.receipt', { name: claim.receipt.fileName })
    : t('waiting.claim.noReceipt')
  return (
    <View style={styles.item}>
      <View style={styles.between}>
        <Text variant="body" weight="semibold" style={styles.flex}>
          {name}
        </Text>
        <Pill label={t('waiting.claim.chip')} />
      </View>
      <Text variant="caption" tone="ink2">
        {t('native.staff.principal.today.claimLine', {
          amount: formatRupeesFromPaise(claim.amountPaise),
          type: t(claim.type === 'travel' ? 'claimType.Travel' : 'claimType.Other'),
          number: claim.number,
        })}
      </Text>
      <Text variant="caption" tone="ink3">
        {claim.description}
      </Text>
      <Text variant="caption" tone="ink3">
        {`${receipt} · ${t('waiting.claim.submitted', { date: formatDate(parseISODate(claim.submittedOn), { lang }) })}`}
      </Text>
      <View style={styles.between}>
        <View style={styles.flex}>
          <Button
            tone="secondary"
            label={t('native.staff.principal.today.rejectClaim', { name })}
            loading={deciding === claim.id}
            disabled={deciding !== null}
            onPress={() => void go('rejected')}
          />
        </View>
        <View style={styles.flex}>
          <Button
            label={t('native.staff.principal.today.approveClaim', { name })}
            loading={deciding === claim.id}
            disabled={deciding !== null}
            onPress={() => void go('approved')}
          />
        </View>
      </View>
    </View>
  )
}

function PaperCard({ item }: { item: WaitingPaper }) {
  const t = useT('principal')
  const lang = usePrefs((s) => s.language)
  const toast = useToast()
  const writeError = useWriteError()
  const { approve, sendBack, moderating } = useModeratePaper()
  const [sendingBack, setSendingBack] = useState(false)
  const [reason, setReason] = useState('')
  const [tried, setTried] = useState(false)
  const { paper, exam, what, who } = item
  const busy = moderating !== null

  async function run(action: () => Promise<unknown>, done: string, kind: 'success' | 'info') {
    try {
      const result = await action()
      if (result === null) return false
      toast.show(done, kind)
      return true
    } catch (error) {
      toast.show(isStaleDecision(error) ? t('native.staff.principal.today.marksMoved') : writeError(error), 'error')
      // A paper that moved on is gone from the list; the sheet has nothing left to send back.
      return isStaleDecision(error)
    }
  }

  async function confirmSendBack() {
    setTried(true)
    if (!reason.trim()) return
    if (await run(() => sendBack(paper.id, reason), t('waiting.marksSentBack'), 'info')) setSendingBack(false)
  }

  const reasonError = tried && !reason.trim() ? t('native.staff.principal.today.reasonError') : null
  return (
    <View style={styles.item}>
      <View style={styles.between}>
        <Text variant="body" weight="semibold" style={styles.flex}>
          {who || t('waiting.exam')}
        </Text>
        <Pill label={t('waiting.marks.detail')} />
      </View>
      <Text variant="caption" tone="ink2">
        {t('native.staff.principal.today.marksLine', { exam: exam.name, what })}
      </Text>
      {paper.submittedAt ? (
        <Text variant="caption" tone="ink3">
          {t('waiting.marks.submitted', { when: formatDateTime(paper.submittedAt, undefined, lang) })}
        </Text>
      ) : null}
      <View style={styles.between}>
        <View style={styles.flex}>
          <Button
            tone="secondary"
            label={t('native.staff.principal.today.sendBackMarks', { what })}
            disabled={busy}
            onPress={() => setSendingBack(true)}
          />
        </View>
        <View style={styles.flex}>
          <Button
            label={t('native.staff.principal.today.approveMarks', { what })}
            loading={moderating === paper.id && !sendingBack}
            disabled={busy}
            onPress={() => void run(() => approve(paper.id), t('waiting.marksApproved'), 'success')}
          />
        </View>
      </View>
      <Sheet
        visible={sendingBack}
        onClose={() => setSendingBack(false)}
        title={t('native.staff.principal.today.sendBackTitle')}
      >
        <View style={styles.list}>
          <Text variant="body">
            {t('native.staff.principal.today.sendBackDesc', { what: `${exam.name} · ${what}` })}
          </Text>
          <TextField
            label={t('native.staff.principal.today.reason')}
            value={reason}
            onChangeText={setReason}
            maxLength={MAX_MODERATION_REASON}
            error={reasonError}
          />
          <Button
            tone="destructive"
            label={t('waiting.sendBack')}
            loading={moderating === paper.id}
            disabled={busy}
            onPress={() => void confirmSendBack()}
          />
        </View>
      </Sheet>
    </View>
  )
}

const styles = StyleSheet.create({
  card: { gap: 8 },
  list: { gap: 12 },
  flex: { flex: 1 },
  between: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  item: { gap: 6 },
})
