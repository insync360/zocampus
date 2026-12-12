import {
  PlusJakartaSans_400Regular,
  PlusJakartaSans_500Medium,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
  PlusJakartaSans_800ExtraBold,
} from '@expo-google-fonts/plus-jakarta-sans'
import {
  NotoSansDevanagari_400Regular,
  NotoSansDevanagari_500Medium,
  NotoSansDevanagari_600SemiBold,
  NotoSansDevanagari_700Bold,
} from '@expo-google-fonts/noto-sans-devanagari'
import {
  NotoSansKannada_400Regular,
  NotoSansKannada_500Medium,
  NotoSansKannada_600SemiBold,
  NotoSansKannada_700Bold,
} from '@expo-google-fonts/noto-sans-kannada'
import {
  NotoSansTelugu_400Regular,
  NotoSansTelugu_500Medium,
  NotoSansTelugu_600SemiBold,
  NotoSansTelugu_700Bold,
} from '@expo-google-fonts/noto-sans-telugu'
import { AfacadFlux_600SemiBold, AfacadFlux_700Bold } from '@expo-google-fonts/afacad-flux'
import {
  InstrumentSans_400Regular,
  InstrumentSans_500Medium,
  InstrumentSans_600SemiBold,
  InstrumentSans_700Bold,
} from '@expo-google-fonts/instrument-sans'
import { SplineSansMono_500Medium } from '@expo-google-fonts/spline-sans-mono'
import { loadAsync } from 'expo-font'
import { useEffect, useState } from 'react'
import { SCRIPT_OF } from './i18n'
import { usePrefs, usePrefsHydrated, type PrefsStore } from './store/prefs'
import type { Script } from './theme'

/**
 * Every face the app uses. Keys match theme.fontFamily and, for the parent redesign (Dec 2026), parentTheme's
 * pLatinFaces: Afacad Flux (display, headline), Instrument Sans (title, body, label), Spline Sans Mono (mono). Only the
 * weights the parent type scale asks for are loaded. They load after the first screen, with the other later faces.
 */
export const fontAssets = {
  PlusJakartaSans_400Regular,
  PlusJakartaSans_500Medium,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
  PlusJakartaSans_800ExtraBold,
  NotoSansDevanagari_400Regular,
  NotoSansDevanagari_500Medium,
  NotoSansDevanagari_600SemiBold,
  NotoSansDevanagari_700Bold,
  NotoSansKannada_400Regular,
  NotoSansKannada_500Medium,
  NotoSansKannada_600SemiBold,
  NotoSansKannada_700Bold,
  NotoSansTelugu_400Regular,
  NotoSansTelugu_500Medium,
  NotoSansTelugu_600SemiBold,
  NotoSansTelugu_700Bold,
  AfacadFlux_600SemiBold,
  AfacadFlux_700Bold,
  InstrumentSans_400Regular,
  InstrumentSans_500Medium,
  InstrumentSans_600SemiBold,
  InstrumentSans_700Bold,
  SplineSansMono_500Medium,
}

type FontName = keyof typeof fontAssets

const BASE: Record<Script, FontName[]> = {
  latin: ['PlusJakartaSans_400Regular'],
  // Hindi, Kannada and Telugu screens still show Latin text (numbers, names typed in English) in Plus Jakarta.
  devanagari: ['PlusJakartaSans_400Regular', 'NotoSansDevanagari_400Regular'],
  kannada: ['PlusJakartaSans_400Regular', 'NotoSansKannada_400Regular'],
  telugu: ['PlusJakartaSans_400Regular', 'NotoSansTelugu_400Regular'],
}

const pick = (names: FontName[]) =>
  Object.fromEntries(names.map((n) => [n, fontAssets[n]])) as Partial<typeof fontAssets>

/**
 * Start-up (lane 3d): the splash waits only for the base weight of the language in use. The other weights, and the
 * other languages' scripts, load once the first screen is up (laterFonts); until then the kit's Text asks for the base
 * face, made bolder (FontsReadyContext). A face that fails to load is drawn in the system font.
 */
export const launchFonts = (script: Script) => pick(BASE[script])

/** Everything launchFonts left out. */
export const laterFonts = (script: Script) =>
  pick((Object.keys(fontAssets) as FontName[]).filter((n) => !BASE[script].includes(n)))

/** How long the splash waits for the launch fonts at most (tests shorten it). */
export const fontTiming = { launchTimeoutMs: 3000 }

/**
 * The app's fonts at start-up. The language is the saved one, so this waits for the saved prefs before choosing the
 * launch set (a Hindi, Kannada or Telugu user gets their script's regular before the splash goes, not the default English
 * set). `launched`: the launch set is in (or failed: the system font stands in), so the splash can go. `ready`: every
 * other face has loaded or failed too, so Text can ask for each weight by name.
 */
export function useAppFonts(store: PrefsStore = usePrefs): { launched: boolean; ready: boolean } {
  const hydrated = usePrefsHydrated(store)
  const [launched, setLaunched] = useState(false)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (!hydrated) return undefined
    const script = SCRIPT_OF[store.getState().language] ?? 'latin'
    let live = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const launch = loadAsync(launchFonts(script)).catch(() => undefined)
    // A launch load that never answers must not hold the splash: after the timeout the first screen shows (in the
    // system font where a face isn't in yet) and the fonts finish behind it.
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, fontTiming.launchTimeoutMs)
    })
    void Promise.race([launch, timeout]).then(() => {
      clearTimeout(timer)
      if (!live) return undefined
      setLaunched(true)
      const later = loadAsync(laterFonts(script)).catch(() => undefined)
      return Promise.all([launch, later]).then(() => {
        if (live) setReady(true)
      })
    })
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [hydrated, store])
  return { launched, ready }
}
