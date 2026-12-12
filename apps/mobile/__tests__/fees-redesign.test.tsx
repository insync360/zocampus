// Parent redesign P3: the Fees tab, the pay sheet and the receipt in the new look. Behaviour is covered by
// fees.test.tsx and pay.test.tsx; this file checks the restyled screen keeps every flow reachable, and that its text
// draws in the Noto faces for Hindi, Kannada and Telugu.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { configure, fireEvent, screen, within } from '@testing-library/react-native'
import { StyleSheet, type TextStyle } from 'react-native'
import type { TestInstance } from 'test-renderer'
import type { Lang } from '@shared/locales'
import { translate } from '@shared/i18n/translate'
import ParentFees from '../app/(parent)/fees/index'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { prefsReady, usePrefs } from '../src/store/prefs'
import type { Script } from '../src/theme'
import { ScriptContext } from '../src/ui'
import { appTokens, fakeServer } from './helpers/fakeServer'
import { AARAMBH, account, receipt, renderScreen, serveParent } from './helpers/feeFixtures'

jest.setTimeout(20_000)
configure({ asyncUtilTimeout: 5000 })

let server: ReturnType<typeof fakeServer>
const flat = (node: TestInstance) => (StyleSheet.flatten(node.props.style) ?? {}) as TextStyle

beforeAll(() => prefsReady())

beforeEach(async () => {
  await AsyncStorage.clear()
  await clearTokens()
  usePrefs.setState({
    language: 'en',
    school: AARAMBH,
    role: 'parent',
    roles: ['parent'],
    selectedChildId: null,
    openOrder: null,
  })
  await saveTokens(appTokens(1, 'parent'))
  server = fakeServer()
  globalThis.fetch = server.fetch as unknown as typeof fetch
})

describe('fees screen, redesigned', () => {
  it('heads the page with the year, when it was read, and "Fees & receipts"', async () => {
    serveParent(server)
    await renderScreen(<ParentFees />)
    expect(await screen.findByRole('header', { name: 'Fees & receipts' })).toBeTruthy()
    expect(await screen.findByText(/^Academic year 2026-27 · Updated \d{1,2}:\d{2}\s[AP]M$/)).toBeTruthy()
  })

  it('every flow stays reachable: pay sheet (amount, chips, close), receipt from the history', async () => {
    serveParent(server, account())
    server.on('GET', '/v1/fees/receipts/r2', () => ({ status: 200, body: receipt() }))
    await renderScreen(<ParentFees />)

    await fireEvent.press(within(await screen.findByTestId('pay-action')).getByRole('button', { name: 'Pay ₹20,000' }))
    const sheet = await screen.findByTestId('pay-sheet')
    expect(within(sheet).getByLabelText('Amount')).toBeTruthy()
    const full = within(sheet).getByRole('button', { name: 'Full due · ₹20,000' })
    expect(full.props.accessibilityState).toMatchObject({ selected: true })
    expect(within(sheet).getByRole('button', { name: 'Pay ₹20,000' })).toBeTruthy()
    await fireEvent.press(screen.getAllByRole('button', { name: 'Close' }).at(-1)!)
    expect(screen.queryByTestId('pay-sheet')).toBeNull()

    await fireEvent.press(await screen.findByRole('button', { name: 'View receipt AY26-0002' }))
    expect(await screen.findByText('Shalini Kamath')).toBeTruthy()
    expect(screen.getByRole('header', { name: 'Receipt AY26-0002' })).toBeTruthy()
  })

  it('an account with no payments says so', async () => {
    serveParent(server, account({ payments: [] }))
    await renderScreen(<ParentFees />)
    expect(await screen.findByText('No payments yet')).toBeTruthy()
  })
})

describe('fees text in Hindi, Kannada and Telugu', () => {
  const NOTO: Record<Exclude<Script, 'latin'>, RegExp> = {
    devanagari: /^NotoSansDevanagari_/,
    kannada: /^NotoSansKannada_/,
    telugu: /^NotoSansTelugu_/,
  }

  it.each([
    ['hi', 'devanagari'],
    ['kn', 'kannada'],
    ['te', 'telugu'],
  ] as const)('%s: the heading, summary and pay sheet draw in the Noto face', async (lang: Lang, script) => {
    usePrefs.setState({ language: lang })
    serveParent(server)
    await renderScreen(
      <ScriptContext.Provider value={script}>
        <ParentFees />
      </ScriptContext.Provider>,
    )
    const title = await screen.findByText(translate(lang, 'parentCore', 'native.fees.pageTitle'))
    expect(flat(title).fontFamily).toMatch(NOTO[script])
    expect(flat(title).letterSpacing).toBe(0)
    const summary = await screen.findByTestId('fee-summary')
    const annual = within(summary).getByText(translate(lang, 'parentCore', 'fees.annualFee'))
    expect(flat(annual).fontFamily).toMatch(NOTO[script])

    await fireEvent.press(within(await screen.findByTestId('pay-action')).getByRole('button'))
    const sheet = await screen.findByTestId('pay-sheet')
    const partial = within(sheet).getByText(translate(lang, 'parentCore', 'pay.partial'))
    expect(flat(partial).fontFamily).toMatch(NOTO[script])
  })
})
