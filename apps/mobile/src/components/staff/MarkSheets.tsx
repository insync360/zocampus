// The mark screen's sheets (the web's dialogs): confirm before submitting, with the absentee list; the reason before
// editing a submitted register; and press-and-hold's full status list.
import { Pressable, StyleSheet, View } from 'react-native'
import type { ApiRegisterStudent, MarkStatus } from '@shared/attendance'
import { useT } from '../../i18n'
import { colors, radii } from '../../theme'
import { Button, Sheet, Text, useRoleAccent } from '../../ui'
import { ALL_STATUSES, CORRECTION_REASONS, STATUS_META } from './markStatus'

const nameOf = (s: Pick<ApiRegisterStudent, 'firstName' | 'lastName'>) =>
  [s.firstName, s.lastName].filter(Boolean).join(' ')

export function ConfirmSubmitSheet(props: {
  visible: boolean
  onClose: () => void
  title: string
  description: string
  absentees: ApiRegisterStudent[]
  others: string | null
  saving: boolean
  onSubmit: () => void
}) {
  const t = useT('teacher')
  const c = useT('common')
  return (
    <Sheet visible={props.visible} onClose={props.onClose} title={props.title}>
      <View style={styles.body}>
        <Text variant="body" tone="ink2">
          {props.description}
        </Text>
        {props.absentees.length ? (
          <View style={styles.list}>
            <Text variant="label">{t('mark.confirmAbsent', { count: props.absentees.length })}</Text>
            {props.absentees.map((s) => (
              <Text key={s.id} variant="body">
                {`${nameOf(s)}${s.rollNo != null ? ` · ${c('rollNo', { roll: s.rollNo })}` : ''}`}
              </Text>
            ))}
          </View>
        ) : (
          <Text variant="body" tone="ink2">
            {t('mark.nobodyAbsent')}
          </Text>
        )}
        {props.others ? (
          <Text variant="caption" tone="ink3">
            {props.others}
          </Text>
        ) : null}
        <Button label={c('submit')} loading={props.saving} onPress={props.onSubmit} />
        <Button tone="secondary" label={c('back')} onPress={props.onClose} />
      </View>
    </Sheet>
  )
}

function Choice({
  label,
  selected,
  onPress,
  code,
}: {
  label: string
  selected: boolean
  onPress: () => void
  code?: MarkStatus
}) {
  const accent = useRoleAccent()
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: selected }}
      onPress={onPress}
      style={[styles.choice, selected && { borderColor: accent }]}
    >
      {code ? (
        <View style={[styles.code, { backgroundColor: STATUS_META[code].color }]}>
          <Text variant="caption" tone="onAccent">
            {STATUS_META[code].short}
          </Text>
        </View>
      ) : null}
      <Text variant="label" tone={selected ? 'accent' : 'ink2'} accent={accent}>
        {label}
      </Text>
    </Pressable>
  )
}

export function ReasonSheet(props: {
  visible: boolean
  onClose: () => void
  reason: string | null
  onReason: (r: string) => void
  onStart: () => void
}) {
  const t = useT('teacher')
  const c = useT('common')
  return (
    <Sheet visible={props.visible} onClose={props.onClose} title={t('mark.reasonTitle')}>
      <View style={styles.body}>
        <Text variant="body" tone="ink2">
          {t('mark.reasonDesc')}
        </Text>
        <View accessibilityRole="radiogroup" accessibilityLabel={c('reason')} style={styles.list}>
          {CORRECTION_REASONS.map((r) => (
            <Choice
              key={r.value}
              label={t(r.key)}
              selected={props.reason === r.value}
              onPress={() => props.onReason(r.value)}
            />
          ))}
        </View>
        <Button label={t('mark.startEditing')} disabled={!props.reason} onPress={props.onStart} />
        <Button tone="secondary" label={c('cancel')} onPress={props.onClose} />
      </View>
    </Sheet>
  )
}

export function HoldSheet(props: {
  student: ApiRegisterStudent | null
  value: MarkStatus | null
  onClose: () => void
  onPick: (s: MarkStatus) => void
}) {
  const t = useT('teacher')
  const c = useT('common')
  const s = props.student
  return (
    <Sheet visible={s !== null} onClose={props.onClose} title={t('mark.moreStatuses')}>
      <View style={styles.body}>
        {s ? (
          <Text variant="body" tone="ink2">
            {`${nameOf(s)}${s.rollNo != null ? ` · ${c('rollNo', { roll: s.rollNo })}` : ''}`}
          </Text>
        ) : null}
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={s ? t('mark.statusAria', { name: nameOf(s) }) : t('mark.moreStatuses')}
          style={styles.list}
        >
          {ALL_STATUSES.map((status) => (
            <Choice
              key={status}
              code={status}
              label={t(`mark.status.${status}`)}
              selected={props.value === status}
              onPress={() => {
                props.onPick(status)
                props.onClose()
              }}
            />
          ))}
        </View>
      </View>
    </Sheet>
  )
}

const styles = StyleSheet.create({
  body: { gap: 12 },
  list: { gap: 8 },
  choice: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.line,
  },
  code: {
    minWidth: 36,
    minHeight: 28,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
})
