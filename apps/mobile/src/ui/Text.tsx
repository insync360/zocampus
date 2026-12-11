import { createContext, useContext } from 'react'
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

/** The script of the app's language (set once at the root), so Hindi, Kannada and Telugu get their Noto faces. */
export const ScriptContext = createContext<Script>('latin')

/**
 * Whether every font weight has loaded. At launch only the base weight is waited for (src/fonts.ts); until the rest
 * are in, text asks for the base face with a numeric weight (Android may draw it bolder), and switches to the real face
 * when they arrive (a changed fontFamily prop, so the text is drawn again). A face that failed to load is then drawn in
 * the system font, as a failed launch font is. True outside the root (tests, previews).
 */
export const FontsReadyContext = createContext(true)

const NUMERIC_WEIGHT: Record<FontWeight, '400' | '500' | '600' | '700' | '800'> = {
  regular: '400',
  medium: '500',
  semibold: '600',
  bold: '700',
  extrabold: '800',
}

export interface TextProps extends RNTextProps {
  variant?: TextVariant
  tone?: Tone
  /** Overrides the colour for `tone="accent"`. */
  accent?: string
  weight?: FontWeight
  /** Defaults to the app language's script (ScriptContext). */
  script?: Script
}

/** The largest system font size the app follows: 200%, the accessibility floor. Beyond it, layouts stop growing. */
export const MAX_FONT_SCALE = 2

/**
 * The only text component. It never sets allowFontScaling to false, so it follows the phone's font size
 * setting up to 200% (maxFontSizeMultiplier); React Native scales the line height with the font, so large settings
 * wrap rather than clip (no numberOfLines by default).
 */
export function Text({
  variant = 'body',
  tone = 'ink',
  accent,
  weight,
  script: own,
  style,
  maxFontSizeMultiplier = MAX_FONT_SCALE,
  ...rest
}: TextProps) {
  const appScript = useContext(ScriptContext)
  const fontsReady = useContext(FontsReadyContext)
  const script = own ?? appScript
  const v = VARIANTS[variant]
  const w = weight ?? v.weight
  const color = tone === 'accent' ? (accent ?? colors.brand) : TONES[tone]
  return (
    <RNText
      {...rest}
      maxFontSizeMultiplier={maxFontSizeMultiplier}
      style={[
        {
          color,
          fontSize: v.size,
          lineHeight: v.line,
          fontFamily: fontsReady ? fontFamily[script][w] : fontFamily[script].regular,
          ...(fontsReady || w === 'regular' ? null : { fontWeight: NUMERIC_WEIGHT[w] }),
          fontVariant: variant === 'display' ? ['tabular-nums'] : undefined,
        },
        style,
      ]}
    />
  )
}
