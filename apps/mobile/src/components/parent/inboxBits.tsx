// Parent Inbox pieces in the redesign's look (the inbox export): a back row, an empty state, the messaging-hours note,
// a multi-line field and a "Updated 2:00 PM" caption. Staff screens keep src/components/inbox/bits.tsx unchanged.
import { useFocusEffect } from 'expo-router'
import { formatTime } from '@shared/format'
import { MESSAGING_HOURS } from '@shared/threads'
import { useCallback, useContext, useState } from 'react'
import { BackHandler, StyleSheet, TextInput, View, type TextInputProps } from 'react-native'
import { useT } from '../../i18n'
import { pColors, pRadii, pSpace } from '../../parentTheme'
import { FontsReadyContext, MAX_FONT_SCALE, ScriptContext } from '../../ui/Text'
import { GlassCard, IconButton, iconFor, PButton, PText, pTextStyle } from '../../ui/parent'

/**
 * The round back button above a detail (a circular, a conversation, a query).
 * Android's back button does the same while it is shown and the Inbox tab is in front (tabs stay mounted, so a
 * listener left on would swallow the back button on every other tab).
 */
export function InboxBack({ onBack }: { onBack: () => void }) {
  const common = useT('common')
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        onBack()
        return true
      })
      return () => sub.remove()
    }, [onBack]),
  )
  return (
    <View style={styles.back}>
      <IconButton icon={iconFor('arrow_back')} label={common('back')} onPress={onBack} />
    </View>
  )
}

/** Nothing to show: a glass card with a title-md heading and a body-sm line, centred. */
export function InboxEmpty({
  title,
  description,
  action,
}: {
  title: string
  description?: string
  action?: { label: string; onPress: () => void }
}) {
  return (
    <GlassCard style={styles.empty}>
      <PText variant="title" accessibilityRole="header" style={styles.center}>
        {title}
      </PText>
      {description ? (
        <PText variant="bodySm" tone="variant" style={styles.center}>
          {description}
        </PText>
      ) : null}
      {action ? <PButton tone="secondary" label={action.label} onPress={action.onPress} /> : null}
    </GlassCard>
  )
}

const hour = (t: string) => formatTime(t).replace(':00', '')

/** "You can message between 9 AM and 5 PM on school days." on a surface-container pill with a clock. */
export function InboxHoursNote() {
  const t = useT('parentInbox')
  const Clock = iconFor('schedule')
  return (
    <View style={styles.hours}>
      <Clock size={16} color={pColors.primary} strokeWidth={2} />
      <PText variant="bodySm" tone="variant" style={styles.flex}>
        {t('messages.hours', { start: hour(MESSAGING_HOURS.start), end: hour(MESSAGING_HOURS.end) })}
      </PText>
    </View>
  )
}

/** "Updated 2:00 PM" in label-md, for the line above a list (nothing before the first answer). */
export function InboxUpdated({ at }: { at: number }) {
  const auth = useT('auth')
  if (!at) return null
  return (
    <PText variant="label" tone="variant" tabular>
      {auth('app.updatedAt', { time: formatTime(new Date(at)) })}
    </PText>
  )
}

/**
 * A multi-line box (a message, a reply, a query): white, rounded-xl, outline-variant border (primary when focused,
 * error when wrong), body-lg text in the app language's face. Spoken by `accessibilityLabel`.
 */
export function InboxTextArea({
  invalid,
  minHeight = 96,
  maxHeight = 180,
  ...input
}: Pick<TextInputProps, 'value' | 'onChangeText' | 'placeholder' | 'accessibilityLabel'> & {
  invalid?: boolean
  minHeight?: number
  /** The box grows with the text up to this height, then scrolls inside itself. */
  maxHeight?: number
}) {
  const script = useContext(ScriptContext)
  const fontsReady = useContext(FontsReadyContext)
  const [focused, setFocused] = useState(false)
  const border = invalid ? pColors.error : focused ? pColors.primary : pColors.outlineVariant
  return (
    <TextInput
      {...input}
      multiline
      scrollEnabled
      textAlignVertical="top"
      maxFontSizeMultiplier={MAX_FONT_SCALE}
      placeholderTextColor={pColors.onSurfaceVariant}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={[
        styles.area,
        pTextStyle('bodyLg', script, fontsReady),
        { minHeight, maxHeight, borderColor: border, borderWidth: focused || invalid ? 2 : 1 },
      ]}
    />
  )
}

const styles = StyleSheet.create({
  back: { flexDirection: 'row', alignItems: 'center', gap: pSpace.md },
  flex: { flex: 1, flexShrink: 1 },
  empty: { alignItems: 'center', gap: pSpace.sm },
  center: { textAlign: 'center' },
  hours: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: pSpace.sm,
    backgroundColor: pColors.surfaceContainer,
    borderRadius: pRadii.lg,
    paddingHorizontal: pSpace.md,
    paddingVertical: pSpace.sm,
    minHeight: 36,
  },
  area: {
    borderRadius: pRadii.xl,
    backgroundColor: pColors.surfaceContainerLowest,
    paddingHorizontal: pSpace.lg,
    paddingVertical: pSpace.md,
    color: pColors.onSurface,
  },
})
