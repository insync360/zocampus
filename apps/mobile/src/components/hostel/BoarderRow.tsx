// One boarder on the night roll call: a large tap target that cycles present → absent (press and hold for "Away with
// permission", with a note), the boarder's class and room/bed, what happened to their last sent mark, and their
// guardian with a Call button (the phone's dialer; no messaging). A boarder on leave is shown, not markable.
import { memo } from 'react'
import { Linking, Pressable, StyleSheet, View } from 'react-native'
import type { ApiRollcallBoarder, RollcallMark } from '@shared/hostel-rollcall'
import type { BoarderOutcome, ShownMark } from '../../data/staff/hostelView'
import { telUrl } from '../../data/staff/students'
import { useT, type TFunction } from '../../i18n'
import { colors, radii, sizes, status } from '../../theme'
import { Text } from '../../ui'

/** Each mark's colour and words. The word is the signal; the colour backs it up. */
export const MARK_META: Record<RollcallMark | 'unmarked', { color: string; tint: string; key: string }> = {
  present: { color: status.good.color, tint: status.good.tint, key: 'hostel.mark.present' },
  absent: { color: status.bad.color, tint: status.bad.tint, key: 'hostel.mark.absent' },
  away_permitted: { color: status.warn.color, tint: status.warn.tint, key: 'hostel.mark.away_permitted' },
  on_leave: { color: colors.ink2, tint: colors.paper2, key: 'hostel.mark.on_leave' },
  unmarked: { color: colors.ink3, tint: colors.paper, key: 'hostel.mark.unmarked' },
}

export const markWord = (mark: RollcallMark | null, n: TFunction) => n(MARK_META[mark ?? 'unmarked'].key)

/**
 * The line under a boarder about their last sent mark: waiting, saved, sent (a replay), changed by the office, not saved,
 * or put back to check and submit again.
 */
export function outcomeText(
  shown: ShownMark,
  serverMark: RollcallMark | null,
  outcome: BoarderOutcome | undefined,
  n: TFunction,
): { text: string; tone: 'ink3' | 'good' | 'warn' | 'bad' } | null {
  if (shown.source === 'pending') return { text: n('hostel.notSentYet'), tone: 'warn' }
  if (!outcome) return null
  // A mark put back after a fixable refusal (or one that needs its note) is an edit again, with what to do about it.
  if (outcome.kind === 'restored') return { text: n('hostel.outcome.restored'), tone: 'warn' }
  if (outcome.kind === 'refused' && (outcome.code === 'note_required' || outcome.code === 'not_on_list')) {
    return { text: n(`hostel.outcome.${outcome.code}`), tone: 'bad' }
  }
  if (shown.source === 'local') return null
  if (outcome.kind === 'applied') return { text: n('hostel.outcome.applied'), tone: 'good' }
  if (outcome.kind === 'sent') return { text: n('hostel.outcome.sent'), tone: 'ink3' }
  if (outcome.kind === 'stale')
    return { text: n('hostel.outcome.stale', { mark: markWord(serverMark, n) }), tone: 'warn' }
  return { text: n(`hostel.outcome.${outcome.code}`), tone: 'bad' }
}

export interface BoarderRowProps {
  boarder: ApiRollcallBoarder
  shown: ShownMark
  outcome: BoarderOutcome | undefined
  editable: boolean
  onTap: (studentId: string) => void
  onHold: (boarder: ApiRollcallBoarder) => void
}

export const BoarderRow = memo(function BoarderRow({
  boarder,
  shown,
  outcome,
  editable,
  onTap,
  onHold,
}: BoarderRowProps) {
  const n = useT('native')
  const meta = MARK_META[shown.mark ?? 'unmarked']
  const word = markWord(shown.mark, n)
  const markable = editable && !boarder.onLeave
  const where = [boarder.classLabel, n('hostel.roomBed', { room: boarder.roomNumber, bed: boarder.bedLabel })]
    .filter(Boolean)
    .join(' · ')
  const result = outcomeText(shown, boarder.mark, outcome, n)
  const note = shown.mark === 'away_permitted' && shown.note ? n('hostel.awayNote', { note: shown.note }) : null
  const tel = boarder.guardian ? telUrl(boarder.guardian.phone) : null
  return (
    <View style={[styles.row, { backgroundColor: meta.tint }]}>
      <Pressable
        testID={`boarder-${boarder.studentId}`}
        accessibilityRole="button"
        accessibilityLabel={n('hostel.markAria', { name: boarder.name, mark: word })}
        accessibilityState={{ disabled: !markable }}
        accessibilityHint={markable ? n('hostel.tapHint') : boarder.onLeave ? n('hostel.onLeaveHint') : undefined}
        accessibilityActions={
          markable ? [{ name: 'activate' }, { name: 'longpress', label: n('hostel.awayTitle') }] : undefined
        }
        onAccessibilityAction={(e) => {
          if (e.nativeEvent.actionName === 'longpress') onHold(boarder)
          else if (e.nativeEvent.actionName === 'activate') onTap(boarder.studentId)
        }}
        disabled={!markable}
        onPress={() => onTap(boarder.studentId)}
        onLongPress={() => onHold(boarder)}
        delayLongPress={500}
        style={styles.main}
      >
        <View style={styles.who}>
          <Text variant="body" weight="semibold">
            {boarder.name}
          </Text>
          <Text variant="caption" tone="ink2">
            {where}
          </Text>
          {note ? (
            <Text variant="caption" tone="ink2">
              {note}
            </Text>
          ) : null}
          {result ? (
            <Text variant="caption" tone={result.tone} weight="semibold">
              {result.text}
            </Text>
          ) : null}
        </View>
        <View
          style={[styles.code, { borderColor: meta.color, backgroundColor: shown.mark ? meta.color : colors.paper }]}
        >
          <Text variant="label" tone={shown.mark ? 'onAccent' : 'ink3'}>
            {shown.mark === 'away_permitted' ? n('hostel.mark.away') : word}
          </Text>
        </View>
      </Pressable>
      {boarder.guardian ? (
        <View style={styles.guardian}>
          <Text variant="caption" tone="ink2" style={styles.guardianName}>
            {`${boarder.guardian.name} · ${boarder.guardian.phone}`}
          </Text>
          {tel ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={n('hostel.callGuardian', { name: boarder.guardian.name })}
              onPress={() => void Linking.openURL(tel).catch(() => undefined)}
              style={styles.call}
            >
              <Text variant="label" tone="accent">
                {n('hostel.call')}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  )
})

const styles = StyleSheet.create({
  row: { borderRadius: radii.card, borderWidth: 1, borderColor: colors.line, overflow: 'hidden' },
  // The whole row above the guardian line is the mark button: at least 64 dp tall, edge to edge.
  main: { minHeight: 64, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, padding: 12 },
  who: { flexGrow: 1, flexShrink: 1, flexBasis: 180, gap: 2 },
  code: {
    minWidth: 88,
    minHeight: sizes.control,
    borderRadius: radii.control,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  guardian: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    backgroundColor: colors.paper,
  },
  guardianName: { flex: 1 },
  call: { minHeight: sizes.control, minWidth: sizes.control, justifyContent: 'center', paddingHorizontal: 8 },
})
