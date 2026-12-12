import { useContext } from 'react'
import { Text as RNText, type TextProps as RNTextProps } from 'react-native'
import { pColors, pFace, pLineHeight, pType, type PVariant } from '../../parentTheme'
import { fontFamily, type FontWeight, type Script } from '../../theme'
import { FontsReadyContext, MAX_FONT_SCALE, ScriptContext } from '../Text'

export type PTextTone =
  'onSurface' | 'variant' | 'primary' | 'onPrimary' | 'onPrimaryContainer' | 'error' | 'good' | 'inverse'

const TONES: Record<PTextTone, string> = {
  onSurface: pColors.onSurface,
  variant: pColors.onSurfaceVariant,
  primary: pColors.primary,
  onPrimary: pColors.onPrimary,
  onPrimaryContainer: pColors.onPrimaryContainer,
  error: pColors.error,
  good: pColors.secondary,
  inverse: pColors.inverseOnSurface,
}

const NUMERIC_WEIGHT: Record<FontWeight, '400' | '500' | '600' | '700' | '800'> = {
  regular: '400',
  medium: '500',
  semibold: '600',
  bold: '700',
  extrabold: '800',
}

export interface PTextProps extends RNTextProps {
  /** The export's type role (displayLg … mono). Defaults to body (body-md). */
  variant?: PVariant
  tone?: PTextTone
  weight?: FontWeight
  /** Defaults to the app language's script (ScriptContext). */
  script?: Script
  /** Tabular figures, for amounts, percentages and counts. */
  tabular?: boolean
}

/** The resolved style of a parent text role, for a TextInput or a third-party text that can't be a PText. */
export function pTextStyle(variant: PVariant, script: Script, fontsReady = true, weight?: FontWeight) {
  const v = pType[variant]
  const w = weight ?? v.weight
  const latin = script === 'latin'
  return {
    fontSize: v.size,
    lineHeight: pLineHeight(v.line, v.size, script),
    // Until every face is in, the launch face stands in (Plus Jakarta or the script's Noto regular), made bolder.
    fontFamily: fontsReady ? pFace(v.family, w, script) : fontFamily[script].regular,
    ...(fontsReady || w === 'regular' ? null : { fontWeight: NUMERIC_WEIGHT[w] }),
    // Letter spacing breaks Indic conjuncts on Android, so only Latin text is tracked.
    letterSpacing: latin ? v.tracking : 0,
  }
}

/**
 * The parent screens' text: Afacad Flux for display and headline, Instrument Sans for title, body and label, Spline
 * Sans Mono for mono. Hindi, Kannada and Telugu always draw in their Noto faces, with taller lines so their marks are
 * never clipped. Like the kit's Text it follows the phone's font size up to 200% and never truncates by default.
 */
export function PText({
  variant = 'body',
  tone = 'onSurface',
  weight,
  script: own,
  tabular,
  style,
  maxFontSizeMultiplier = MAX_FONT_SCALE,
  ...rest
}: PTextProps) {
  const appScript = useContext(ScriptContext)
  const fontsReady = useContext(FontsReadyContext)
  const script = own ?? appScript
  return (
    <RNText
      {...rest}
      maxFontSizeMultiplier={maxFontSizeMultiplier}
      style={[
        { color: TONES[tone], ...pTextStyle(variant, script, fontsReady, weight) },
        tabular ? { fontVariant: ['tabular-nums'] } : null,
        style,
      ]}
    />
  )
}
