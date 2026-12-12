// Lane 3d review I1: a screen with tabs keeps one root whichever tab is showing, so pressing a tab never remounts the
// title and the tab strip (TalkBack keeps its focus on the tab just pressed, and the strip keeps its scroll).
import AsyncStorage from '@react-native-async-storage/async-storage'
import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { AppState } from 'react-native'
import { queryClient } from '../src/api/queryClient'
import { resetOutboxForTests } from '../src/data/staff/outbox'
import { usePendingLink } from '../src/notificationTaps'
import { parentServer, principalServer, salesExecutiveServer, teacherServer } from './helpers/a11yServers'

// Counts every mount of the kit's Tabs.
jest.mock('../src/ui/Tabs', () => {
  const React = jest.requireActual<typeof import('react')>('react')
  const actual = jest.requireActual<typeof import('../src/ui/Tabs')>('../src/ui/Tabs')
  const mounts = { count: 0 }
  function Tabs(props: Parameters<typeof actual.Tabs>[0]) {
    React.useEffect(() => {
      mounts.count += 1
    }, [])
    return React.createElement(actual.Tabs, props)
  }
  return { ...actual, Tabs, mounts }
})

// The parent screens' segmented tabs (the Dec 2026 redesign) count into the same tally.
jest.mock('../src/ui/parent/Segmented', () => {
  const React = jest.requireActual<typeof import('react')>('react')
  const actual = jest.requireActual<typeof import('../src/ui/parent/Segmented')>('../src/ui/parent/Segmented')
  function SegmentedTabs(props: Parameters<typeof actual.SegmentedTabs>[0]) {
    React.useEffect(() => {
      jest.requireMock<{ mounts: { count: number } }>('../src/ui/Tabs').mounts.count += 1
    }, [])
    return React.createElement(actual.SegmentedTabs, props)
  }
  return { ...actual, SegmentedTabs }
})

const { mounts } = jest.requireMock<{ mounts: { count: number } }>('../src/ui/Tabs')

jest.setTimeout(60_000)

beforeEach(() => {
  jest
    .mocked(AppState.addEventListener)
    .mockImplementation((() => ({ remove: () => undefined })) as unknown as typeof AppState.addEventListener)
  mounts.count = 0
})

afterEach(async () => {
  resetOutboxForTests()
  queryClient.clear()
  usePendingLink.setState({ link: null })
  await AsyncStorage.clear()
})

const tab = (name: RegExp) => screen.getAllByRole('tab').find((el) => name.test(el.props.accessibilityLabel ?? ''))!

/** Opens url, waits for `ready`, then presses each tab in turn (waiting for its content): Tabs mounts once. */
async function walkTabs(url: string, ready: RegExp, steps: [RegExp, RegExp][]) {
  await renderRouter('./app', { initialUrl: url })
  await waitFor(() => expect(screen.queryAllByText(ready).length).toBeGreaterThan(0), { timeout: 15_000 })
  await waitFor(() => expect(mounts.count).toBe(1))
  for (const [name, content] of steps) {
    await fireEvent.press(tab(name))
    await waitFor(() => expect(screen.queryAllByText(content).length).toBeGreaterThan(0), { timeout: 15_000 })
    expect(mounts.count).toBe(1)
  }
}

describe('pressing a tab keeps the tab strip', () => {
  it('parent Inbox: Circulars, Messages, Calendar and back', async () => {
    await parentServer()
    await walkTabs('/(parent)/inbox', /Circulars/, [
      [/^Messages/, /Priya Sharma/],
      [/^Calendar/, /PTM|Sports/],
      [/^Circulars/, /circular/i],
    ])
  })

  it('teacher Students: Students, Messages and back', async () => {
    await teacherServer()
    await walkTabs('/(staff)/students', /Rahul/, [
      [/^Messages/, /Message|message/],
      [/^Students/, /Rahul/],
    ])
  })

  it('sales executive Admissions: Today, My leads and back', async () => {
    await salesExecutiveServer()
    await walkTabs('/(staff)/admissions', /New families to visit/, [
      [/^My leads/, /Name, phone, area or class/],
      [/^Today/, /New families to visit/],
    ])
  })

  it('principal People: Students, Staff and back', async () => {
    await principalServer()
    await walkTabs('/(staff)/people', /Rahul/, [
      [/^Staff/, /Ravi Kumar/],
      [/^Students/, /Rahul/],
    ])
  })
})
