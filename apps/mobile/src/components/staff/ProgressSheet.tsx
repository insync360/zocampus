// "Update progress" for one chapter: the percentage moves in steps of 5 (the status follows it) with an optional note.
import { useRef, useState } from 'react'
import { StyleSheet, TextInput, View } from 'react-native'
import { chapterStatusFor, type ApiChapter } from '@shared/learning'
import { newIdempotencyKey, stepProgress, useUpdateProgress, isOffline } from '../../data/staff/class'
import { useT } from '../../i18n'
import { colors, fontFamily, radii } from '../../theme'
import { Button, Sheet, Text, useRoleAccent, useToast } from '../../ui'
import { Pill } from '../learning/Pill'
import { statusVariant } from './bits'

interface ProgressSheetProps {
  planId: string
  chapter: ApiChapter | null
  onClose: () => void
}

export function ProgressSheet({ planId, chapter, onClose }: ProgressSheetProps) {
  return (
    <Sheet visible={Boolean(chapter)} onClose={onClose} title={useT('teacher')('upd.title')}>
      {chapter ? <ProgressForm key={chapter.id} planId={planId} chapter={chapter} onClose={onClose} /> : null}
    </Sheet>
  )
}

function ProgressForm({ planId, chapter, onClose }: { planId: string; chapter: ApiChapter; onClose: () => void }) {
  const t = useT('teacher')
  const c = useT('common')
  const accent = useRoleAccent()
  const toast = useToast()
  const update = useUpdateProgress()
  const [value, setValue] = useState(chapter.progressPct)
  const [note, setNote] = useState(chapter.note ?? '')
  // One Idempotency-Key per opening of the sheet: a retry after a failure is the same write.
  // A changed value or note after a failure is a different write, so it gets a new key.
  const key = useRef(newIdempotencyKey())
  const failed = useRef(false)
  const edited = () => {
    if (!failed.current) return
    failed.current = false
    key.current = newIdempotencyKey()
  }
  const [error, setError] = useState<string | null>(null)
  const status = chapterStatusFor(value)

  async function save() {
    if (update.isPending) return
    setError(null)
    try {
      await update.mutateAsync({ planId, chapterId: chapter.id, progressPct: value, note, idempotencyKey: key.current })
      toast.show(t('syl.saved'), 'success')
      onClose()
    } catch (e) {
      failed.current = true
      setError(isOffline(e) ? t('native.staff.class.needsNetwork') : t('syl.saveFailed'))
    }
  }

  return (
    <View style={styles.form}>
      <Text variant="body" tone="ink2">
        {t('upd.chapter', { n: chapter.position, title: chapter.title })}
      </Text>
      <View style={styles.valueRow}>
        <Text variant="display" accessibilityLiveRegion="polite">{`${value}%`}</Text>
        <Pill variant={statusVariant(status)} label={t(`chapter.${status}`)} />
      </View>
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={t('syl.progressAria', { title: chapter.title })}
        accessibilityValue={{ min: 0, max: 100, now: value }}
        style={styles.track}
      >
        <View style={[styles.fill, { width: `${value}%`, backgroundColor: accent }]} />
      </View>
      <View style={styles.steps}>
        <View style={styles.step}>
          <Button
            tone="secondary"
            label={t('native.staff.class.stepDown')}
            onPress={() => {
              edited()
              setValue((v) => stepProgress(v, -1))
            }}
            disabled={value <= 0}
          />
        </View>
        <View style={styles.step}>
          <Button
            tone="secondary"
            label={t('native.staff.class.stepUp')}
            onPress={() => {
              edited()
              setValue((v) => stepProgress(v, 1))
            }}
            disabled={value >= 100}
          />
        </View>
      </View>
      <View style={styles.noteBox}>
        <Text variant="label">{`${c('note')} · ${t('optional')}`}</Text>
        <TextInput
          accessibilityLabel={c('note')}
          value={note}
          onChangeText={(v) => {
            edited()
            setNote(v)
          }}
          placeholder={t('upd.notePlaceholder')}
          placeholderTextColor={colors.ink3}
          multiline
          maxLength={500}
          style={[styles.note, { fontFamily: fontFamily.latin.regular }]}
        />
      </View>
      {error ? (
        <Text variant="caption" tone="bad" accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      <Button label={c('save')} onPress={() => void save()} loading={update.isPending} />
    </View>
  )
}

const styles = StyleSheet.create({
  form: { gap: 14 },
  valueRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  track: {
    height: 10,
    borderRadius: 5,
    backgroundColor: colors.paper2,
    borderWidth: 1,
    borderColor: colors.line,
    overflow: 'hidden',
  },
  fill: { height: '100%', borderRadius: 5 },
  steps: { flexDirection: 'row', gap: 12 },
  step: { flex: 1 },
  noteBox: { gap: 6 },
  note: {
    minHeight: 72,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radii.control,
    padding: 12,
    fontSize: 16,
    color: colors.ink,
    textAlignVertical: 'top',
  },
})
