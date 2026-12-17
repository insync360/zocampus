// One building's night roll call (the warden's phone): floor by floor, a tap cycles present → absent, press and hold
// for "Away with permission" with a note, "Mark the rest present" per floor, then Submit. Submit goes through the
// offline outbox (src/data/staff/hostel.ts submitRollcall): with no connection the marks stay on the phone, shown as
// "Not sent yet", and are sent later with the same Idempotency-Key and clientId. Once sent, each boarder shows what the
// server did with their mark: saved, changed by the office (its corrected mark shown), or not saved (too late).
// Marks taken and not yet submitted are kept on the phone (src/data/staff/rollcallDrafts.ts) until Submit, so a call,
// the app being killed or Back never loses them; leaving with some asks first. A write refused for a fixable reason
// comes back into them, minus the boarders the server named.
import { useQueryClient } from '@tanstack/react-query'
import { useFocusEffect, useRouter } from 'expo-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BackHandler, SectionList, StyleSheet, View } from 'react-native'
import { formatDateLong, formatTime, parseISODate } from '@shared/format'
import { countMarks, type ApiRollcall, type ApiRollcallBoarder } from '@shared/hostel-rollcall'
import { usePendingWrites } from '../../data/staff/attendance'
import { hostelKey, submitRollcall } from '../../data/staff/hostel'
import {
  isFixableRefusal,
  markRestPresent,
  marksToSend,
  nextOnTap,
  pendingMarks,
  refusalCode,
  refusedStudentIds,
  rollcallTarget,
  shownMark,
  type LocalMarks,
} from '../../data/staff/hostelView'
import { NO_MARKS, rollcallDraftKey, useRollcallDrafts } from '../../data/staff/rollcallDrafts'
import { useRollcallOutcomes } from '../../data/staff/rollcallOutbox'
import { useT } from '../../i18n'
import { usePrefs } from '../../store/prefs'
import { colors, radii } from '../../theme'
import { Button, Card, Text, useToast } from '../../ui'
import { OutboxBanner } from '../OutboxBanner'
import { Pill } from '../Pill'
import { BoarderRow, MARK_META } from './BoarderRow'
import { AwaySheet, ConfirmRollcallSheet, LeaveRollcallSheet } from './RollcallSheets'

export interface RollcallBoardProps {
  data: ApiRollcall
  /** The warden of this building, inside the night's window (until 06:00 IST): marks can change. */
  canEdit: boolean
  /** The server's time now as the phone knows it (ms), stamped on a Submit as recordedAt. */
  nowMs: () => number
  /**
   * Whether the night is confirmed closed: the server said so, or the server's clock (once /v1/me has loaded) is past
   * 06:00. Only then is the draft dropped; `canEdit` alone is also false while the app is still loading.
   */
  closed: boolean
}

export function RollcallBoard({ data, canEdit, nowMs, closed }: RollcallBoardProps) {
  const n = useT('native')
  const lang = usePrefs((s) => s.language)
  const toast = useToast()
  const queryClient = useQueryClient()
  const target = rollcallTarget(data.buildingId, data.night)
  const queue = usePendingWrites()
  const waiting = useMemo(() => queue.filter((i) => i.kind === 'rollcall' && i.target === target), [queue, target])
  const pending = useMemo(() => pendingMarks(waiting, target), [waiting, target])
  const outcomes = useRollcallOutcomes((s) => s.byTarget[target])
  const router = useRouter()
  // Unsubmitted marks, kept on the phone per school, building and night. Shown (read-only while the app is still
  // loading who this is and the server's time) until the night is confirmed closed.
  const draftKey = rollcallDraftKey(target)
  const draft = useRollcallDrafts((s) => s.drafts[draftKey]) ?? NO_MARKS
  const local = closed ? NO_MARKS : draft
  const setLocal = useCallback(
    (next: (prev: LocalMarks) => LocalMarks) => {
      const store = useRollcallDrafts.getState()
      store.set(draftKey, next(store.drafts[draftKey] ?? NO_MARKS))
    },
    [draftKey],
  )
  const clearDraft = useCallback(() => useRollcallDrafts.getState().clear(draftKey), [draftKey])
  // A night confirmed closed (06:00 IST) keeps no draft: nothing of it can be sent any more. Never on a passing state
  // such as /v1/me still loading.
  useEffect(() => {
    if (closed && draft !== NO_MARKS) clearDraft()
  }, [closed, draft, clearDraft])
  const [leaving, setLeaving] = useState(false)
  const dirty = Object.keys(local).length > 0
  const leave = useCallback(() => (dirty ? setLeaving(true) : router.back()), [dirty, router])
  // Android's back button asks the same way, only while this screen is in front.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        if (!dirty) return false
        setLeaving(true)
        return true
      })
      return () => sub.remove()
    }, [dirty]),
  )
  const [hold, setHold] = useState<ApiRollcallBoarder | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const inFlight = useRef(false)

  const boarders = useMemo(() => data.floors.flatMap((f) => f.boarders), [data.floors])
  const byId = useMemo(() => new Map(boarders.map((b) => [b.studentId, b])), [boarders])
  const shownOf = useCallback((b: ApiRollcallBoarder) => shownMark(b, pending, local), [pending, local])
  const counts = countMarks(boarders.map((b) => ({ mark: shownOf(b).mark, onLeave: b.onLeave })))
  const toSend = marksToSend(boarders, pending, local)
  const absentees = boarders.filter((b) => shownOf(b).mark === 'absent')
  const refresh = useCallback(() => queryClient.invalidateQueries({ queryKey: hostelKey() }), [queryClient])

  // A waiting write left the phone (sent or refused in the background): read the list again for the server's marks.
  const waitingCount = useRef(waiting.length)
  useEffect(() => {
    if (waiting.length < waitingCount.current) void refresh()
    waitingCount.current = waiting.length
  }, [waiting.length, refresh])

  const tap = useCallback(
    (studentId: string) => {
      const b = byId.get(studentId)
      if (!canEdit || !b || b.onLeave) return
      setLocal((prev) => ({ ...prev, [studentId]: { mark: nextOnTap(shownMark(b, pending, prev).mark) } }))
      useRollcallOutcomes.getState().clearBoarder(target, studentId)
    },
    [byId, canEdit, pending, setLocal, target],
  )
  const openHold = useCallback(
    (b: ApiRollcallBoarder) => {
      if (canEdit && !b.onLeave) setHold(b)
    },
    [canEdit],
  )

  const label = `${data.buildingName} · ${formatDateLong(parseISODate(data.night), { lang })}`

  async function submit() {
    if (inFlight.current) return
    inFlight.current = true
    setSaving(true)
    try {
      const sent = await submitRollcall({
        buildingId: data.buildingId,
        night: data.night,
        marks: toSend,
        recordedAt: nowMs(),
        label,
      })
      setConfirmOpen(false)
      // A fixable refusal put its marks back into the draft (minus the boarders it named): keep them to fix and resend.
      // Otherwise the marks are no longer edits on screen: waiting, saved, or (refused for good) the server's.
      const fixable = sent.kind === 'refused' && isFixableRefusal(sent.error)
      if (!fixable) clearDraft()
      if (sent.kind === 'queued') {
        toast.show(n('hostel.queued'), 'info')
        return
      }
      if (sent.kind === 'refused') {
        const code = refusalCode(sent.error)
        const gone = refusedStudentIds(sent.error)
          .map((id) => byId.get(id)?.name)
          .filter(Boolean)
        toast.show(
          [
            n('hostel.notSent', { rollcall: label }),
            n(`hostel.reason.${code}`),
            gone.length ? n('hostel.notOnList', { names: gone.join(', ') }) : '',
          ]
            .filter(Boolean)
            .join(' '),
          'error',
        )
      } else {
        const stale = (sent.kind === 'sent' ? (sent.result as { stale?: string[] } | null)?.stale : null) ?? []
        toast.show(
          stale.length ? n('hostel.staleReport', { rollcall: label }) : n('hostel.sent'),
          stale.length ? 'error' : 'success',
        )
      }
      await refresh()
    } catch {
      toast.show(n('hostel.submitFailed'), 'error')
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  function openConfirm() {
    if (!toSend.length && data.status === 'submitted' && !waiting.length) {
      toast.show(n('hostel.noChanges'), 'info')
      return
    }
    setConfirmOpen(true)
  }

  const sections = data.floors.map((f) => ({ key: f.floorId, title: f.name, data: f.boarders }))
  const submitted =
    data.status === 'submitted' && data.submittedByName && data.submittedAt
      ? n('hostel.submittedBy', { name: data.submittedByName, time: formatTime(data.submittedAt) })
      : null

  const header = (
    <View style={styles.stack}>
      <Button tone="secondary" label={n('hostel.back')} onPress={leave} />
      <View>
        <Text variant="title" accessibilityRole="header">
          {data.buildingName}
        </Text>
        <Text variant="body" tone="ink2">
          {[n('hostel.nightOf', { date: formatDateLong(parseISODate(data.night), { lang }) }), submitted]
            .filter(Boolean)
            .join(' · ')}
        </Text>
      </View>
      <OutboxBanner />
      {waiting.length ? (
        <View style={[styles.banner, styles.bannerWarn]} accessibilityRole="summary" accessibilityLiveRegion="polite">
          <Text variant="body" weight="semibold">
            {n('hostel.notSentYet')}
          </Text>
          <Text variant="caption" tone="ink2">
            {n('hostel.queued')}
          </Text>
        </View>
      ) : null}
      {!canEdit ? (
        <View style={styles.banner} accessibilityRole="summary">
          <Text variant="body">{n('hostel.closedBanner')}</Text>
        </View>
      ) : null}
      {data.corrected ? (
        <View style={styles.banner} accessibilityRole="summary">
          <Text variant="body">{n('hostel.correctedBanner')}</Text>
        </View>
      ) : null}
      <View style={styles.pills} accessibilityLiveRegion="polite">
        <Pill tone="good">{`${n('hostel.mark.present')} ${counts.present}`}</Pill>
        <Pill tone="bad">{`${n('hostel.mark.absent')} ${counts.absent}`}</Pill>
        {counts.away ? <Pill tone="warn">{`${n('hostel.mark.away')} ${counts.away}`}</Pill> : null}
        {counts.onLeave ? <Pill tone="neutral">{`${n('hostel.mark.on_leave')} ${counts.onLeave}`}</Pill> : null}
        <Pill tone="neutral">{`${n('hostel.mark.unmarked')} ${counts.unmarked}`}</Pill>
      </View>
      {canEdit ? (
        <Text variant="caption" tone="ink3">
          {n('hostel.tapHint')}
        </Text>
      ) : null}
    </View>
  )

  const footer = (
    <View style={styles.stack}>
      {canEdit ? (
        <Button
          label={n('hostel.submit')}
          loading={saving}
          onPress={openConfirm}
          accessibilityHint={n('hostel.submitHint')}
        />
      ) : null}
    </View>
  )

  return (
    <View style={styles.fill}>
      <SectionList
        testID="rollcall-list"
        sections={sections}
        keyExtractor={(b) => b.studentId}
        extraData={[local, pending, outcomes, canEdit]}
        initialNumToRender={30}
        stickySectionHeadersEnabled={false}
        ListHeaderComponent={header}
        ListFooterComponent={footer}
        ListEmptyComponent={
          <Card>
            <Text variant="body" tone="ink2">
              {n('hostel.noBoarders')}
            </Text>
          </Card>
        }
        renderSectionHeader={({ section }) => {
          const unmarked = section.data.filter((b) => !b.onLeave && shownOf(b).mark === null).length
          return (
            <View style={styles.floor}>
              <Text variant="heading" accessibilityRole="header">
                {section.title}
              </Text>
              {unmarked ? (
                <Text variant="caption" tone="ink2">
                  {n('hostel.floorUnmarked', { count: unmarked })}
                </Text>
              ) : null}
              {canEdit && unmarked ? (
                <Button
                  tone="secondary"
                  label={n('hostel.markRestPresent')}
                  accessibilityHint={section.title}
                  onPress={() => setLocal((prev) => markRestPresent(section.data, pending, prev))}
                />
              ) : null}
            </View>
          )
        }}
        renderItem={({ item }) => (
          <BoarderRow
            boarder={item}
            shown={shownOf(item)}
            outcome={outcomes?.[item.studentId]}
            editable={canEdit}
            onTap={tap}
            onHold={openHold}
          />
        )}
        style={styles.list}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
      />
      <AwaySheet
        boarder={hold}
        note={hold ? (shownOf(hold).mark === 'away_permitted' ? shownOf(hold).note : null) : null}
        onClose={() => setHold(null)}
        onSave={(note) => {
          if (hold) {
            setLocal((prev) => ({ ...prev, [hold.studentId]: { mark: 'away_permitted', note } }))
            useRollcallOutcomes.getState().clearBoarder(target, hold.studentId)
          }
          setHold(null)
        }}
      />
      <LeaveRollcallSheet
        visible={leaving}
        onStay={() => setLeaving(false)}
        onLeave={() => {
          setLeaving(false)
          router.back()
        }}
        onDiscard={() => {
          clearDraft()
          setLeaving(false)
          router.back()
        }}
      />
      <ConfirmRollcallSheet
        visible={confirmOpen}
        title={n('hostel.confirmTitle', { building: data.buildingName })}
        absentees={absentees}
        unmarked={counts.unmarked}
        saving={saving}
        onClose={() => setConfirmOpen(false)}
        onSubmit={() => void submit()}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  list: { flex: 1, margin: -16 },
  listContent: { padding: 16, gap: 12 },
  stack: { gap: 12 },
  floor: { gap: 8, paddingTop: 8 },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  banner: { gap: 2, padding: 12, borderRadius: radii.control, backgroundColor: colors.paper },
  bannerWarn: { borderWidth: 1, borderColor: MARK_META.away_permitted.color },
})
