// The parent app's design tokens (the Dec 2026 redesign): the Stitch exports' light-* palette, radii, spacing, type
// scale and shadows (../stitch_school_management_app_redesign/<screen>/code.html, tailwind config and <style>).
// Parent screens only: staff screens keep theme.ts (`colors`, `roleAccent`), which this file never changes.
import type { ViewStyle } from 'react-native'
import { fontFamily as scriptFaces, type FontWeight, type Script } from './theme'

/** The export's light-* colours (Material 3 roles). */
export const pColors = {
  primary: '#543ABC',
  onPrimary: '#FFFFFF',
  primaryContainer: '#6D55D6',
  onPrimaryContainer: '#F0E9FF',
  secondary: '#456805',
  onSecondary: '#FFFFFF',
  secondaryContainer: '#C5F183',
  onSecondaryContainer: '#4B6F0D',
  tertiary: '#853F1F',
  onTertiary: '#FFFFFF',
  tertiaryContainer: '#FFDBCE',
  onTertiaryContainer: '#763314',
  error: '#BA1A1A',
  onError: '#FFFFFF',
  errorContainer: '#FFDAD6',
  onErrorContainer: '#93000A',
  background: '#FDF8FF',
  surface: '#FDF8FF',
  surfaceDim: '#DDD8E3',
  surfaceContainerLowest: '#FFFFFF',
  surfaceContainerLow: '#F7F1FD',
  surfaceContainer: '#F1ECF7',
  surfaceContainerHigh: '#EBE6F2',
  surfaceContainerHighest: '#E6E0EC',
  onSurface: '#1C1A22',
  surfaceVariant: '#E6E0F2',
  onSurfaceVariant: '#484553',
  outline: '#797585',
  outlineVariant: '#C9C4D6',
  inverseSurface: '#312F38',
  inverseOnSurface: '#F4EFFA',
  inversePrimary: '#CABEFF',
  /** The attendance ring's track (home_dashboard). */
  primaryTrack: '#E6DEFF',
  /** `.glass-card` and `.glass-nav` fills: near-opaque white instead of a blur. */
  glass: 'rgba(255,255,255,0.86)',
  glassNav: 'rgba(255,255,255,0.92)',
  scrim: 'rgba(28,26,34,0.45)',
} as const

/** rounded-sm … rounded-2xl, and full. */
export const pRadii = { sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 28, full: 9999 } as const

/** gutter-xs … gutter-xl, section and page-margin. */
export const pSpace = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, section: 24, page: 20 } as const

/**
 * Shadows as React Native boxShadow (the CSS shadows, outset only, so a translucent card never shows its own shadow
 * through itself as elevation would). `soft` is Tailwind's shadow-sm on chips and icon buttons.
 */
export const pShadow = {
  glass: { boxShadow: '0px 10px 30px -10px rgba(84, 58, 188, 0.10)' },
  nav: { boxShadow: '0px 12px 32px -8px rgba(28, 26, 34, 0.14)' },
  soft: { boxShadow: '0px 1px 2px 0px rgba(0, 0, 0, 0.05)' },
} as const satisfies Record<string, ViewStyle>

/** Which family a type role draws in: Afacad Flux, Instrument Sans or Spline Sans Mono. */
export type PFamily = 'display' | 'text' | 'mono'

export type PVariant =
  | 'displayLg'
  | 'display'
  | 'headlineLg'
  | 'headline'
  | 'titleLg'
  | 'title'
  | 'bodyLg'
  | 'body'
  | 'bodySm'
  | 'labelLg'
  | 'label'
  | 'labelSm'
  | 'mono'

export interface PTypeStyle {
  family: PFamily
  size: number
  line: number
  /** In dp, as the export's letterSpacing (Latin only: Indic scripts are never spaced). */
  tracking: number
  weight: FontWeight
}

/** The export's fontSize scale. `display` is display-lg-mobile, the size every phone screen uses. */
export const pType: Record<PVariant, PTypeStyle> = {
  displayLg: { family: 'display', size: 36, line: 42, tracking: -0.5, weight: 'semibold' },
  display: { family: 'display', size: 30, line: 36, tracking: -0.4, weight: 'semibold' },
  headlineLg: { family: 'display', size: 28, line: 34, tracking: -0.25, weight: 'semibold' },
  headline: { family: 'display', size: 22, line: 28, tracking: -0.15, weight: 'semibold' },
  titleLg: { family: 'text', size: 18, line: 24, tracking: 0, weight: 'semibold' },
  title: { family: 'text', size: 16, line: 22, tracking: 0, weight: 'semibold' },
  bodyLg: { family: 'text', size: 15, line: 22, tracking: 0, weight: 'regular' },
  body: { family: 'text', size: 14, line: 20, tracking: 0, weight: 'regular' },
  bodySm: { family: 'text', size: 12, line: 16, tracking: 0.1, weight: 'regular' },
  labelLg: { family: 'text', size: 14, line: 18, tracking: 0.1, weight: 'semibold' },
  label: { family: 'text', size: 12, line: 16, tracking: 0.2, weight: 'semibold' },
  labelSm: { family: 'text', size: 11, line: 14, tracking: 0.2, weight: 'medium' },
  mono: { family: 'mono', size: 13, line: 18, tracking: 0, weight: 'medium' },
}

/** The Latin faces loaded for each family (src/fonts.ts). A weight a family lacks takes the nearest one loaded. */
export const pLatinFaces: Record<PFamily, Record<FontWeight, string>> = {
  display: {
    regular: 'AfacadFlux_600SemiBold',
    medium: 'AfacadFlux_600SemiBold',
    semibold: 'AfacadFlux_600SemiBold',
    bold: 'AfacadFlux_700Bold',
    extrabold: 'AfacadFlux_700Bold',
  },
  text: {
    regular: 'InstrumentSans_400Regular',
    medium: 'InstrumentSans_500Medium',
    semibold: 'InstrumentSans_600SemiBold',
    bold: 'InstrumentSans_700Bold',
    extrabold: 'InstrumentSans_700Bold',
  },
  mono: {
    regular: 'SplineSansMono_500Medium',
    medium: 'SplineSansMono_500Medium',
    semibold: 'SplineSansMono_500Medium',
    bold: 'SplineSansMono_500Medium',
    extrabold: 'SplineSansMono_500Medium',
  },
}

/**
 * The face for a family, weight and script. Hindi, Kannada and Telugu text always takes its Noto face (as the kit's
 * Text does), whatever the family: the parent families have no Indic glyphs.
 */
export function pFace(family: PFamily, weight: FontWeight, script: Script): string {
  return script === 'latin' ? pLatinFaces[family][weight] : scriptFaces[script][weight]
}

/**
 * Line height for a script. Noto Devanagari, Kannada and Telugu stack marks above and below the line, so their lines
 * are at least 1.5 × the size: the export's Latin line heights would clip them.
 */
export function pLineHeight(line: number, size: number, script: Script): number {
  return script === 'latin' ? line : Math.max(line, Math.ceil(size * 1.5))
}

/** Status colours for pills and chips: the word is the signal, the colour backs it up. */
export type PTone = 'good' | 'warn' | 'bad' | 'info' | 'neutral' | 'accent'

export const pTones: Record<PTone, { bg: string; fg: string; dot: string }> = {
  good: { bg: pColors.secondaryContainer, fg: pColors.onSecondaryContainer, dot: pColors.secondary },
  warn: { bg: pColors.tertiaryContainer, fg: pColors.onTertiaryContainer, dot: pColors.tertiary },
  bad: { bg: pColors.errorContainer, fg: pColors.onErrorContainer, dot: pColors.error },
  info: { bg: pColors.surfaceVariant, fg: pColors.onSurfaceVariant, dot: pColors.primary },
  neutral: { bg: pColors.surfaceContainer, fg: pColors.onSurfaceVariant, dot: pColors.outline },
  accent: { bg: pColors.primaryContainer, fg: pColors.onPrimaryContainer, dot: pColors.onPrimaryContainer },
}

/** The 48 dp floor every parent control keeps (the export's 44 px icon buttons are drawn 48). */
export const pSizes = { control: 48, icon: 22, iconSm: 18 } as const

export const parentTheme = {
  colors: pColors,
  radii: pRadii,
  space: pSpace,
  shadow: pShadow,
  type: pType,
  tones: pTones,
  sizes: pSizes,
} as const
