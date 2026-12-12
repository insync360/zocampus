import type { LucideIcon } from 'lucide-react-native'
import { useContext, useState } from 'react'
import { StyleSheet, TextInput, View } from 'react-native'
import { pColors, pRadii, pSizes, pSpace } from '../../parentTheme'
import type { TextFieldProps } from '../TextField'
import { FontsReadyContext, MAX_FONT_SCALE, ScriptContext } from '../Text'
import { PText, pTextStyle } from './PText'

export interface PTextFieldProps extends TextFieldProps {
  /** A leading icon inside the pill (the export's phone_iphone in primary). Decorative. */
  icon?: LucideIcon
}

/**
 * The export's input: label-lg above a white rounded-full field with an outline-variant border (primary when focused,
 * error when wrong), body-lg text, a body-sm hint below. Same props and behaviour as the kit's TextField (label spoken
 * as its name, hint as its hint, the error announced as it appears).
 */
export function PTextField({ label, hint, error, icon: Icon, ...input }: PTextFieldProps) {
  const script = useContext(ScriptContext)
  const fontsReady = useContext(FontsReadyContext)
  const [focused, setFocused] = useState(false)
  const border = error ? pColors.error : focused ? pColors.primary : pColors.outlineVariant
  // No lineHeight on an input: Android clips a single-line TextInput's glyphs to it.
  const text = { ...pTextStyle('bodyLg', script, fontsReady), lineHeight: undefined }
  return (
    <View style={styles.wrap}>
      <PText variant="labelLg">{label}</PText>
      <View style={styles.field}>
        {Icon ? (
          <View style={styles.icon} pointerEvents="none">
            <Icon color={pColors.primary} size={pSizes.iconSm} strokeWidth={2} />
          </View>
        ) : null}
        <TextInput
          {...input}
          accessibilityLabel={label}
          accessibilityHint={hint}
          autoCorrect={false}
          maxFontSizeMultiplier={MAX_FONT_SCALE}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholderTextColor={pColors.onSurfaceVariant}
          style={[
            styles.input,
            text,
            { borderColor: border, borderWidth: focused || error ? 2 : 1 },
            Icon ? styles.withIcon : null,
          ]}
        />
      </View>
      {hint && !error ? (
        <PText variant="bodySm" tone="variant">
          {hint}
        </PText>
      ) : null}
      {error ? (
        <PText variant="bodySm" tone="error" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {error}
        </PText>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: pSpace.sm },
  field: { justifyContent: 'center' },
  icon: { position: 'absolute', left: pSpace.lg, zIndex: 1 },
  input: {
    minHeight: pSizes.control,
    borderRadius: pRadii.full,
    backgroundColor: pColors.surfaceContainerLowest,
    paddingHorizontal: pSpace.lg,
    paddingVertical: pSpace.md,
    color: pColors.onSurface,
  },
  withIcon: { paddingLeft: 44 },
})
