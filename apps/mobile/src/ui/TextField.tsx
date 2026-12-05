import { useContext, useState } from 'react'
import { StyleSheet, TextInput, View, type TextInputProps } from 'react-native'
import { colors, fontFamily, radii, sizes } from '../theme'
import { useRoleAccent } from './role'
import { ScriptContext, Text } from './Text'

export interface TextFieldProps extends Pick<
  TextInputProps,
  | 'value'
  | 'onChangeText'
  | 'keyboardType'
  | 'autoComplete'
  | 'textContentType'
  | 'secureTextEntry'
  | 'autoCapitalize'
  | 'autoFocus'
  | 'maxLength'
  | 'onSubmitEditing'
  | 'returnKeyType'
  | 'inputMode'
> {
  /** Shown above the field and spoken as its name. */
  label: string
  hint?: string
  /** An inline message under the field (validation, the server's refusal), announced when it appears. */
  error?: string | null
}

/** A labelled 48px input, in the role accent when focused and in red with its message when wrong. */
export function TextField({ label, hint, error, ...input }: TextFieldProps) {
  const accent = useRoleAccent()
  const script = useContext(ScriptContext)
  const [focused, setFocused] = useState(false)
  const border = error ? colors.bad : focused ? accent : colors.line
  return (
    <View style={styles.wrap}>
      <Text variant="label">{label}</Text>
      <TextInput
        {...input}
        accessibilityLabel={label}
        accessibilityHint={hint}
        autoCorrect={false}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholderTextColor={colors.ink3}
        style={[styles.input, { borderColor: border, fontFamily: fontFamily[script].regular }]}
      />
      {hint && !error ? (
        <Text variant="caption" tone="ink3">
          {hint}
        </Text>
      ) : null}
      {error ? (
        <Text variant="caption" tone="bad" accessibilityRole="alert" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  input: {
    minHeight: sizes.control,
    borderWidth: 1,
    borderRadius: radii.control,
    backgroundColor: colors.paper,
    paddingHorizontal: 12,
    fontSize: 16,
    color: colors.ink,
  },
})
