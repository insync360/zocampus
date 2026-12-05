// Renders one parent screen with what the tab layout would give it (a query client, toasts, the parent's accent), and
// sets up a signed-in parent against a fake server. No router: the screens under test don't need one.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { configure, fireEvent, render, screen } from '@testing-library/react-native'
import type { ReactElement } from 'react'
import { clearTokens, saveTokens } from '../../src/api/tokens'
import { usePrefs } from '../../src/store/prefs'
import { RoleProvider, ToastProvider } from '../../src/ui'
import { fakeServer } from './fakeServer'
import { AARAMBH, appTokens } from './laneAFixtures'

// The whole repo's suites run at once on a busy machine: wait longer than the default second for a screen to fill.
configure({ asyncUtilTimeout: 15_000 })

export function newClient() {
  // gcTime Infinity: no garbage-collection timer is left running after the test.
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
}

export async function signedInParent() {
  await AsyncStorage.clear()
  await clearTokens()
  usePrefs.setState({ language: 'en', school: AARAMBH, role: 'parent', roles: ['parent'], selectedChildId: null })
  await saveTokens(appTokens(1, 'parent'))
  const server = fakeServer()
  globalThis.fetch = server.fetch as unknown as typeof fetch
  return server
}

export async function renderScreen(screen: ReactElement, client = newClient()) {
  const view = await render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <RoleProvider role="parent">{screen}</RoleProvider>
      </ToastProvider>
    </QueryClientProvider>,
  )
  return { client, ...view }
}

/** No visible text is cut to a number of lines: a long title or reason wraps, and an action beside it stays reachable. */
export function expectNoTruncation() {
  const texts = screen.queryAllByText(/./)
  expect(texts.length).toBeGreaterThan(0)
  for (const text of texts) expect(text.props.numberOfLines).toBeUndefined()
}

/** Opens a date field's picker and chooses a day in it, as the system picker would report it. */
export async function pickDate(label: string, iso: string) {
  await fireEvent.press(screen.getByRole('button', { name: new RegExp(`^${label}:`) }))
  const picker = await screen.findByTestId(`picker-${label}`)
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number]
  await fireEvent(picker, 'onChange', { type: 'set' }, new Date(y, m - 1, d, 12))
}
