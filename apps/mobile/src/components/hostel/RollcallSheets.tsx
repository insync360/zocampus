// The roll call's sheets: "Away with permission" with its note (required, as the server's note_required), and the
// confirm before Submit with the absentees (their parents are told) and how many are still not marked; and the
// question before leaving with marks not yet submitted.
import { useEffect, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { ROLLCALL_NOTE_MAX, type ApiRollcallBoarder } from '@shared/hostel-rollcall'
import { useT } from '../../i18n'
import { Button, Sheet, Text, TextField } from '../../ui'

export function AwaySheet(props: {
  boarder: ApiRollcallBoarder | null
  /** The note already on the boarder, if they are away. */
  note: string | null
  onClose: () => void
  onSave: (note: string) => void
}) {
  const n = useT('native')
  const c = useT('common')
  const [note, setNote] = useState(props.note ?? '')
  const [error, setError] = useState<string | null>(null)
  const open = props.boarder !== null
  useEffect(() => {
    if (open) {
      setNote(props.note ?? '')
      setError(null)
    }
  }, [open, props.note])
  function save() {
    const text = note.trim()
    if (!text) {
      setError(n('hostel.awayNoteRequired'))
      return
    }
    props.onSave(text)
  }
  return (
    <Sheet visible={open} onClose={props.onClose} title={n('hostel.awayTitle')}>
      <View style={styles.body}>
        <Text variant="body" weight="semibold">
          {props.boarder?.name ?? ''}
        </Text>
        <TextField
          label={n('hostel.awayNoteLabel')}
          hint={n('hostel.awayNoteHint')}
          value={note}
          onChangeText={(v) => {
            setNote(v)
            if (error) setError(null)
          }}
          maxLength={ROLLCALL_NOTE_MAX}
          error={error}
          autoFocus
        />
        <Button label={n('hostel.awaySave')} onPress={save} />
        <Button tone="secondary" label={c('cancel')} onPress={props.onClose} />
      </View>
    </Sheet>
  )
}

export function ConfirmRollcallSheet(props: {
  visible: boolean
  title: string
  absentees: ApiRollcallBoarder[]
  unmarked: number
  saving: boolean
  onClose: () => void
  onSubmit: () => void
}) {
  const n = useT('native')
  const c = useT('common')
  return (
    <Sheet visible={props.visible} onClose={props.onClose} title={props.title}>
      <View style={styles.body}>
        {props.absentees.length ? (
          <View style={styles.list}>
            <Text variant="label">{n('hostel.confirmAbsent', { count: props.absentees.length })}</Text>
            {props.absentees.map((b) => (
              <Text key={b.studentId} variant="body">
                {`${b.name} · ${n('hostel.roomBed', { room: b.roomNumber, bed: b.bedLabel })}`}
              </Text>
            ))}
          </View>
        ) : (
          <Text variant="body" tone="ink2">
            {n('hostel.confirmNobodyAbsent')}
          </Text>
        )}
        {props.unmarked ? (
          <Text variant="body" tone="warn">
            {n('hostel.confirmUnmarked', { count: props.unmarked })}
          </Text>
        ) : null}
        <Button label={n('hostel.submit')} loading={props.saving} onPress={props.onSubmit} />
        <Button tone="secondary" label={c('back')} onPress={props.onClose} />
      </View>
    </Sheet>
  )
}

/** Leaving with marks not submitted: they stay on this phone, but the school doesn't have them yet. */
export function LeaveRollcallSheet(props: {
  visible: boolean
  onStay: () => void
  onLeave: () => void
  onDiscard: () => void
}) {
  const n = useT('native')
  return (
    <Sheet visible={props.visible} onClose={props.onStay} title={n('hostel.leave.title')}>
      <View style={styles.body}>
        <Text variant="body" tone="ink2">
          {n('hostel.leave.desc')}
        </Text>
        <Button label={n('hostel.leave.stay')} onPress={props.onStay} />
        <Button tone="secondary" label={n('hostel.leave.go')} onPress={props.onLeave} />
        <Button tone="destructive" label={n('hostel.leave.discard')} onPress={props.onDiscard} />
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  body: { gap: 12 },
  list: { gap: 4 },
})
