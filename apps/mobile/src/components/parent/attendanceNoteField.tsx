import { useContext, useState } from 'react'
import { StyleSheet, TextInput, View } from 'react-native'
import { pColors, pRadii, pShadow, pSpace } from '../../parentTheme'
import { FontsReadyContext, MAX_FONT_SCALE, ScriptContext } from '../../ui/Text'
import { PText, pTextStyle } from '../../ui/parent'

export interface PNoteFieldProps {
  /** Shown above the field and spoken as its name. */
  label: string
  value: string
  onChangeText: (text: string) => void
  maxLength: number
  /** Below the field (and spoken as its hint) while there is no error. */
  hint?: string
  error?: string | null
  placeholder?: string
}

/**
 * apply_leave's "Note for class teacher" textarea: a glass rounded-xl box (no border until focused, then primary),
 * body-md text that wraps, at least four lines high. Also the privacy request's details box.
 */
export function PNoteField({ label, value, onChangeText, maxLength, hint, error, placeholder }: PNoteFieldProps) {
  const script = useContext(ScriptContext)
  const fontsReady = useContext(FontsReadyContext)
  const [focused, setFocused] = useState(false)
  const border = error ? pColors.error : focused ? pColors.primary : 'transparent'
  return (
    <View style={styles.wrap}>
      <PText variant="label">{label}</PText>
      <TextInput
        accessibilityLabel={label}
        accessibilityHint={hint}
        multiline
        numberOfLines={4}
        maxLength={maxLength}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={pColors.onSurfaceVariant}
        textAlignVertical="top"
        maxFontSizeMultiplier={MAX_FONT_SCALE}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[styles.input, pTextStyle('body', script, fontsReady), { borderColor: border }]}
      />
      {error ? (
        <PText variant="bodySm" tone="error" accessibilityRole="alert">
          {error}
        </PText>
      ) : hint ? (
        <PText variant="bodySm" tone="variant">
          {hint}
        </PText>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: pSpace.sm },
  input: {
    minHeight: 112,
    borderRadius: pRadii.xl,
    borderWidth: 2,
    backgroundColor: pColors.glass,
    padding: pSpace.lg,
    color: pColors.onSurface,
    ...pShadow.glass,
  },
})
