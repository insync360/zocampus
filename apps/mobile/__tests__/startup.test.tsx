// Lane 3d start-up: the splash waits only for the base font weight of the language in use; the other weights and the
// other scripts load behind the first screen, and text drawn before they arrive asks for the base face, made bolder.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { render, screen, waitFor } from '@testing-library/react-native'
import { loadAsync } from 'expo-font'
import { StyleSheet } from 'react-native'
import { fontAssets, fontTiming, launchFonts, laterFonts, useAppFonts } from '../src/fonts'
import { createPrefsStore } from '../src/store/prefs'
import { FontsReadyContext, Text } from '../src/ui'

describe('launch fonts', () => {
  it('English waits for Plus Jakarta regular only', () => {
    expect(Object.keys(launchFonts('latin'))).toEqual(['PlusJakartaSans_400Regular'])
  })

  it('Hindi and Kannada add their own script, regular only', () => {
    expect(Object.keys(launchFonts('devanagari'))).toEqual([
      'PlusJakartaSans_400Regular',
      'NotoSansDevanagari_400Regular',
    ])
    expect(Object.keys(launchFonts('kannada'))).toEqual(['PlusJakartaSans_400Regular', 'NotoSansKannada_400Regular'])
    expect(Object.keys(launchFonts('telugu'))).toEqual(['PlusJakartaSans_400Regular', 'NotoSansTelugu_400Regular'])
  })

  it('bundles every Telugu weight the theme asks for', () => {
    for (const face of [
      'NotoSansTelugu_400Regular',
      'NotoSansTelugu_500Medium',
      'NotoSansTelugu_600SemiBold',
      'NotoSansTelugu_700Bold',
    ]) {
      expect(fontAssets).toHaveProperty(face)
    }
  })

  it.each(['latin', 'devanagari', 'kannada', 'telugu'] as const)(
    '%s: launch and later fonts together are every face, once',
    (script) => {
      const launch = Object.keys(launchFonts(script))
      const later = Object.keys(laterFonts(script))
      expect(launch.filter((n) => later.includes(n))).toEqual([])
      expect([...launch, ...later].sort()).toEqual(Object.keys(fontAssets).sort())
    },
  )
})

jest.mock('expo-font', () => ({ ...jest.requireActual('expo-font'), loadAsync: jest.fn(async () => undefined) }))
const load = jest.mocked(loadAsync)

describe('the launch set follows the saved language (Lane 3d review I2)', () => {
  afterEach(async () => {
    load.mockClear()
    await AsyncStorage.clear()
  })

  async function launch(saved: string | null) {
    if (saved) await AsyncStorage.setItem('zocampus.prefs', JSON.stringify({ state: { language: saved }, version: 1 }))
    // A fresh store, as at a cold start: its saved prefs arrive after the first render.
    const store = createPrefsStore()
    expect(store.persist.hasHydrated()).toBe(false)
    const seen: { launched: boolean; ready: boolean }[] = []
    function Probe() {
      seen.push(useAppFonts(store))
      return null
    }
    await render(<Probe />)
    await waitFor(() => expect(seen.at(-1)).toEqual({ launched: true, ready: true }))
    return seen
  }

  it('a Kannada user waits for Kannada regular, once the prefs are read', async () => {
    const seen = await launch('kn')
    expect(seen[0]).toEqual({ launched: false, ready: false })
    expect(load).toHaveBeenCalledTimes(2)
    expect(Object.keys(load.mock.calls[0]![0] as object)).toEqual([
      'PlusJakartaSans_400Regular',
      'NotoSansKannada_400Regular',
    ])
    expect(Object.keys(load.mock.calls[1]![0] as object)).toEqual(Object.keys(laterFonts('kannada')))
  })

  it('a Telugu user waits for Telugu regular', async () => {
    await launch('te')
    expect(Object.keys(load.mock.calls[0]![0] as object)).toEqual([
      'PlusJakartaSans_400Regular',
      'NotoSansTelugu_400Regular',
    ])
    expect(Object.keys(load.mock.calls[1]![0] as object)).toEqual(Object.keys(laterFonts('telugu')))
  })

  it('a Hindi user waits for Devanagari regular', async () => {
    await launch('hi')
    expect(Object.keys(load.mock.calls[0]![0] as object)).toEqual([
      'PlusJakartaSans_400Regular',
      'NotoSansDevanagari_400Regular',
    ])
  })

  it('nothing saved (first launch): English', async () => {
    await launch(null)
    expect(Object.keys(load.mock.calls[0]![0] as object)).toEqual(['PlusJakartaSans_400Regular'])
  })

  it('a launch font that fails still lets the splash go', async () => {
    load.mockRejectedValueOnce(new Error('bad font'))
    await launch('kn')
  })
})

describe('never stuck on the splash (Lane 3d re-review N1)', () => {
  afterEach(async () => {
    load.mockReset()
    load.mockImplementation(async () => undefined)
    fontTiming.launchTimeoutMs = 3000
    await AsyncStorage.clear()
  })

  async function launchWith(raw: string) {
    await AsyncStorage.setItem('zocampus.prefs', raw)
    const store = createPrefsStore()
    const seen: { launched: boolean; ready: boolean }[] = []
    function Probe() {
      seen.push(useAppFonts(store))
      return null
    }
    await render(<Probe />)
    await waitFor(() => expect(seen.at(-1)?.launched).toBe(true))
    return store
  }

  it.each([
    ['not JSON', '{"state":{"language":"kn"'],
    ['JSON but not prefs', '42'],
    ['prefs without a state', '{"version":1}'],
  ])('corrupt saved prefs (%s): the splash goes, with the defaults, and the bad value is gone', async (_name, raw) => {
    const store = await launchWith(raw)
    expect(store.persist.hasHydrated()).toBe(true)
    expect(store.getState().language).toBe('en')
    expect(Object.keys(load.mock.calls[0]![0] as object)).toEqual(['PlusJakartaSans_400Regular'])
    expect(await AsyncStorage.getItem('zocampus.prefs')).not.toBe(raw)
  })

  it('prefs that cannot be read at all: the splash goes, with the defaults', async () => {
    const getItem = jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('disk'))
    const store = createPrefsStore()
    await waitFor(() => expect(store.persist.hasHydrated()).toBe(true))
    expect(store.getState().language).toBe('en')
    getItem.mockRestore()
  })

  it('a launch font load that never answers: the splash goes after the timeout', async () => {
    fontTiming.launchTimeoutMs = 50
    load.mockImplementationOnce(() => new Promise(() => undefined))
    await launchWith(JSON.stringify({ state: { language: 'kn' }, version: 1 }))
    // The later fonts still load behind the first screen.
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2))
  })
})

describe('Text before the other weights load', () => {
  const styleOf = () => StyleSheet.flatten(screen.getByText('Heading').props.style)

  it('draws a semibold heading in the base face, bolder, until the fonts are ready', async () => {
    await render(
      <FontsReadyContext.Provider value={false}>
        <Text variant="heading">Heading</Text>
      </FontsReadyContext.Provider>,
    )
    expect(styleOf()).toMatchObject({ fontFamily: 'PlusJakartaSans_400Regular', fontWeight: '600' })
  })

  it('uses the real face once they are (and outside the root, as in every other test)', async () => {
    await render(<Text variant="heading">Heading</Text>)
    expect(styleOf().fontFamily).toBe('PlusJakartaSans_600SemiBold')
    expect(styleOf().fontWeight).toBeUndefined()
  })

  it('follows the font size up to 200%', async () => {
    await render(<Text>Heading</Text>)
    expect(screen.getByText('Heading').props.maxFontSizeMultiplier).toBe(2)
  })
})
