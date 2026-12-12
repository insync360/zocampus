// The homework row and detail in the parent redesign (learning export: glass cards with a subject pill, the due line,
// the title and the teacher; the detail has no export and follows the same cards). Behaviour lives in HomeworkTab.
import { memo } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'
import { formatDate, formatTime, parseISODate } from '@shared/format'
import type { ApiHomework, LearningRefs } from '@shared/learning'
import { useT, type TFunction } from '../../i18n'
import { dueState, type DueState } from '../../learning/rules'
import { pColors, pRadii, pSizes, pSpace } from '../../parentTheme'
import { hitSlopFor } from '../../theme'
import { GlassCard, iconFor, PBackHeader, PButton, PText, StatusPill } from '../../ui/parent'
import { subjectTone } from './learningLayout'

export const subjectOf = (refs: LearningRefs, h: ApiHomework) => {
  const s = refs.subjects.find((x) => x.id === h.subjectId)
  return s ? (s.shortName ?? s.name) : ''
}
const subjectName = (refs: LearningRefs, h: ApiHomework) => refs.subjects.find((x) => x.id === h.subjectId)?.name ?? ''
export const teacherOf = (refs: LearningRefs, h: ApiHomework, fallback: string) =>
  refs.teachers.find((x) => x.id === h.teacherId)?.name ?? fallback

interface RowProps {
  h: ApiHomework
  refs: LearningRefs
  state: DueState
  busy: boolean
  dueText: (h: ApiHomework) => string
  onOpen: (id: string) => void
  onToggle: (h: ApiHomework) => void
  tr: TFunction
}

/** One homework (memoised: the list can pass 50 rows; its callbacks are stable and take the homework). */
export const HomeworkRow = memo(function HomeworkRow({
  h,
  refs,
  state,
  busy,
  dueText,
  onOpen,
  onToggle,
  tr,
}: RowProps) {
  const done = !!h.done
  const subject = subjectOf(refs, h)
  const teacher = teacherOf(refs, h, tr('homework.teacher'))
  const meta = `${subject} · ${teacher} · ${dueText(h)}`
  const Check = iconFor('check')
  const Clip = iconFor('attach_file')
  return (
    <GlassCard style={styles.row}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityLabel={tr('homework.doneFor', { title: h.title })}
        accessibilityState={{ checked: done, disabled: busy }}
        disabled={busy}
        onPress={() => onToggle(h)}
        hitSlop={hitSlopFor(BOX)}
        style={[styles.box, done && styles.boxDone, busy && styles.busy]}
      >
        {done ? <Check color={pColors.onPrimary} size={16} strokeWidth={3} /> : null}
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${h.title}, ${meta}`}
        onPress={() => onOpen(h.id)}
        style={({ pressed }) => [styles.rowBody, pressed && styles.pressed]}
      >
        <View style={styles.line}>
          {subject ? <StatusPill tone={subjectTone(h.subjectId)} label={subject} /> : null}
          <PText variant="labelSm" tone={state === 'overdue' ? 'error' : 'variant'} style={styles.due}>
            {dueText(h)}
          </PText>
        </View>
        <PText variant="title" tone={done ? 'variant' : 'onSurface'} style={done ? styles.struck : undefined}>
          {h.title}
        </PText>
        <PText variant="bodySm" tone="variant">
          {teacher}
        </PText>
        {h.attachment ? (
          <View style={styles.attach}>
            <Clip color={pColors.onSurfaceVariant} size={14} strokeWidth={2} />
            <PText variant="bodySm" tone="variant">
              {tr('homework.hasAttachment')}
            </PText>
          </View>
        ) : null}
      </Pressable>
    </GlassCard>
  )
})

interface DetailProps {
  h: ApiHomework
  refs: LearningRefs
  today: string
  busy: boolean
  lang: 'en' | 'hi' | 'kn' | 'te'
  dueText: (h: ApiHomework) => string
  onBack: () => void
  onToggle: () => void
  onOpenFile: () => void
}

/** One homework in full: what to do, the file, who posted it, and the done button. */
export function HomeworkDetail({ h, refs, today, busy, lang, dueText, onBack, onToggle, onOpenFile }: DetailProps) {
  const t = useT('parentLearn')
  const done = !!h.done
  const state = dueState(h, today, done)
  const [date, time] = h.postedAt.split('T')
  const subject = subjectName(refs, h)
  return (
    <View style={styles.detail}>
      <PBackHeader title={t('native.learning.tab.homework')} backLabel={t('native.learning.hw.back')} onBack={onBack} />
      <GlassCard style={styles.card}>
        <View style={styles.line}>
          {subject ? <StatusPill tone={subjectTone(h.subjectId)} label={subject} /> : null}
          <StatusPill
            tone={done ? 'good' : state === 'overdue' ? 'bad' : 'neutral'}
            dot
            label={
              done
                ? t('homework.status.done')
                : state === 'overdue'
                  ? t('homework.status.pastDue')
                  : t('homework.status.toDo')
            }
          />
        </View>
        <PText
          variant="headline"
          accessibilityRole="header"
          tone={done ? 'variant' : 'onSurface'}
          style={done ? styles.struck : undefined}
        >
          {h.title}
        </PText>
        <PText variant="label" tone={state === 'overdue' ? 'error' : 'variant'}>
          {dueText(h)}
        </PText>
        {h.description ? <PText variant="bodyLg">{h.description}</PText> : null}
        {h.attachment ? (
          h.attachment.hasFile ? (
            <PButton
              tone="secondary"
              icon={iconFor('attach_file')}
              label={t('native.learning.hw.openFile', { name: h.attachment.fileName })}
              onPress={onOpenFile}
            />
          ) : (
            <PText variant="bodySm" tone="variant">
              {h.attachment.fileName} · {t('native.learning.hw.noFile')}
            </PText>
          )
        ) : null}
        <PText variant="bodySm" tone="variant">
          {t('homework.postedBy', {
            teacher: teacherOf(refs, h, t('homework.teacher')),
            date: formatDate(parseISODate(date ?? h.dueDate), { lang }),
            time: formatTime(time ?? '00:00'),
          })}
        </PText>
      </GlassCard>
      <PButton
        label={done ? t('homework.markNotDone') : t('homework.markDone')}
        tone={done ? 'secondary' : 'primary'}
        icon={done ? undefined : iconFor('check')}
        disabled={busy}
        onPress={onToggle}
      />
    </View>
  )
}

/** The done checkbox: drawn at 24 dp as the export, pressed in a 48 dp target. */
const BOX = 24

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: pSpace.md },
  box: {
    width: BOX,
    height: BOX,
    marginTop: pSpace.xs,
    borderRadius: pRadii.sm,
    borderWidth: 2,
    borderColor: pColors.outlineVariant,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxDone: { backgroundColor: pColors.primary, borderColor: pColors.primary },
  busy: { opacity: 0.5 },
  rowBody: { flex: 1, gap: pSpace.xs, minHeight: pSizes.control },
  pressed: { opacity: 0.7 },
  line: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: pSpace.sm },
  due: { flexGrow: 1, flexShrink: 1, textAlign: 'right' },
  attach: { flexDirection: 'row', alignItems: 'center', gap: pSpace.xs },
  struck: { textDecorationLine: 'line-through' },
  detail: { gap: pSpace.lg },
  card: { gap: pSpace.md },
})
