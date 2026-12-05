import { Text as RNText, type TextProps as RNTextProps } from 'react-native'
import { colors, fontFamily, type FontWeight, type Script } from '../theme'

export type TextVariant = 'display' | 'title' | 'heading' | 'body' | 'label' | 'caption'
type Tone = 'ink' | 'ink2' | 'ink3' | 'onAccent' | 'good' | 'warn' | 'bad' | 'accent'

const VARIANTS: Record<TextVariant, { size: number; line: number; weight: FontWeight }> = {
  display: { size: 30, line: 36, weight: 'extrabold' }, // big numbers: tabular
  title: { size: 22, line: 28, weight: 'bold' },
  heading: { size: 17, line: 24, weight: 'semibold' },
  body: { size: 15, line: 22, weight: 'regular' },
  label: { size: 14, line: 20, weight: 'semibold' },
  caption: { size: 12, line: 16, weight: 'medium' },
}

const TONES: Record<Exclude<Tone, 'accent'>, string> = {
  ink: colors.ink,
  ink2: colors.ink2,
  ink3: colors.ink3,
  onAccent: colors.paper,
  good: colors.good,
  warn: colors.warn,
  bad: colors.bad,
}

export interface TextProps extends RNTextProps {
  variant?: TextVariant
  tone?: Tone
  /** Overrides the colour for `tone="accent"`. */
  accent?: string
  weight?: FontWeight
  script?: Script
}

/**
 * The only text component. It never sets allowFontScaling to false, so it follows the phone's font size
 * setting; line heights are fixed, so large settings wrap rather than clip (no numberOfLines by default).
 */
export function Text({ variant = 'body', tone = 'ink', accent, weight, script = 'latin', style, ...rest }: TextProps) {
  const v = VARIANTS[variant]
  const color = tone === 'accent' ? (accent ?? colors.brand) : TONES[tone]
  return (
    <RNText
      {...rest}
      style={[
        {
          color,
          fontSize: v.size,
          lineHeight: v.line,
          fontFamily: fontFamily[script][weight ?? v.weight],
          fontVariant: variant === 'display' ? ['tabular-nums'] : undefined,
        },
        style,
      ]}
    />
  )
}
