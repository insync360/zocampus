// The keyboard on the parent side (owner's bug, Dec 2026: in a teacher's thread or a query on Android the keyboard
// covered the composer, so the parent couldn't see what they typed). A conversation pins Back and its heading in a bar
// above the bubbles and the composer below them, inside a KeyboardAvoidingView; it scrolls to the latest message once
// the keyboard's padding has landed and after a send, and leaves a reader who scrolled up alone. Sheets and the
// sign-in screens pad themselves by the keyboard too. What the keyboard looks like on a real phone (the padding
// matching its height, edge to edge, inside a sheet's own window) only a phone can show; this checks the structure
// and the calls.
import { render } from '@testing-library/react-native'
import { act, fireEvent, renderRouter, screen, within } from 'expo-router/testing-library'
import { DeviceEventEmitter, ScrollView, StyleSheet, TextInput, type ViewStyle } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { PScreen, PText } from '../src/ui/parent'
import { setUpFamily, tearDown, type Server } from './helpers/inbox'

jest.setTimeout(90_000)

let server: Server
let scrollToEnd: jest.SpyInstance

beforeEach(async () => {
  server = await setUpFamily()
  scrollToEnd = jest.spyOn(ScrollView.prototype, 'scrollToEnd')
})
afterEach(() => {
  scrollToEnd.mockRestore()
  return tearDown()
})

const keyboard = (event: 'keyboardDidShow' | 'keyboardDidHide') =>
  act(() => {
    DeviceEventEmitter.emit(event, {
      endCoordinates: { screenX: 0, screenY: 400, width: 390, height: 300 },
      duration: 0,
      easing: 'keyboard',
    })
  })

const layout = (testID: string, height: number) =>
  fireEvent(screen.getByTestId(testID), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 390, height } } })

const HOURS_NOTE = 'You can message between 9 AM and 5 PM on school days.'
const boxCap = (label: string) => (StyleSheet.flatten(screen.getByLabelText(label).props.style) as ViewStyle).maxHeight

const paddingBottom = (testID: string) =>
  Number((StyleSheet.flatten(screen.getByTestId(testID).props.style) as ViewStyle).paddingBottom)

/**
 * Whether a KeyboardAvoidingView pads by the keyboard: with behavior="padding" it draws a view whose style carries a
 * paddingBottom (the keyboard's overlap, 0 while it is down); with no behavior that key is absent.
 */
const padsByKeyboard = (testID: string) =>
  'paddingBottom' in ((StyleSheet.flatten(screen.getByTestId(testID).props.style) ?? {}) as ViewStyle)

async function openPriya() {
  await renderRouter('./app', { initialUrl: '/inbox?tab=messages' })
  await fireEvent.press(await screen.findByRole('button', { name: /^Priya Sharma, / }))
  await screen.findByText('Yes, chapters 3 and 4.')
}

/** The head bar, the scroller and the composer are siblings in the KeyboardAvoidingView; only bubbles scroll. */
function expectPinned(label: string) {
  const avoid = screen.getByTestId('inbox-chat-keyboard')
  expect(padsByKeyboard('inbox-chat-keyboard')).toBe(true)
  const scroll = within(avoid).getByTestId('inbox-chat-scroll')
  const composer = within(avoid).getByTestId('inbox-chat-composer')
  expect(within(composer).getByLabelText(label)).toBeTruthy()
  expect(within(scroll).queryByLabelText(label)).toBeNull()
  // Like a chat app: the fixed bar (Back, who it's with), then the bubbles' scroller, then the composer at the bottom.
  const head = within(avoid).getByTestId('inbox-chat-head')
  const kids = avoid.children.filter((c) => typeof c !== 'string')
  expect(kids.indexOf(head)).toBe(0)
  expect(kids.indexOf(scroll)).toBe(1)
  expect(kids.indexOf(composer)).toBe(2)
  // Back is always on screen: in the fixed bar, never in the scroller.
  expect(within(head).getByRole('button', { name: 'Back' })).toBeTruthy()
  expect(within(scroll).queryByRole('button', { name: 'Back' })).toBeNull()
}

describe('the keyboard on the parent side', () => {
  it('pins a thread’s composer under the chat, above the tab bar, and on the keyboard when it opens', async () => {
    await openPriya()
    expectPinned('Message Priya Sharma')
    // The bubbles scroll; the newest one is in the scroller.
    expect(within(screen.getByTestId('inbox-chat-scroll')).getByText('Yes, chapters 3 and 4.')).toBeTruthy()
    // The teacher's name heads the fixed bar.
    expect(within(screen.getByTestId('inbox-chat-head')).getByRole('header', { name: 'Priya Sharma' })).toBeTruthy()

    // Keyboard down: the composer keeps clear of the floating tab bar's space.
    const resting = paddingBottom('inbox-chat-composer')
    expect(resting).toBeGreaterThan(8)

    // Keyboard up: the tab bar steps aside and the composer sits on the keyboard; the bar collapses to Back and the
    // name (the hours note goes) and the box grows less, so a small phone keeps it above the keyboard.
    expect(within(screen.getByTestId('inbox-chat-head')).getByText(HOURS_NOTE)).toBeTruthy()
    expect(boxCap('Message Priya Sharma')).toBe(144)
    await keyboard('keyboardDidShow')
    expect(paddingBottom('inbox-chat-composer')).toBe(8)
    expect(screen.queryByText(HOURS_NOTE)).toBeNull()
    expect(within(screen.getByTestId('inbox-chat-head')).getByRole('button', { name: 'Back' })).toBeTruthy()
    expect(within(screen.getByTestId('inbox-chat-head')).getByRole('header', { name: 'Priya Sharma' })).toBeTruthy()
    expect(boxCap('Message Priya Sharma')).toBe(96)
    await keyboard('keyboardDidHide')
    expect(paddingBottom('inbox-chat-composer')).toBe(resting)
    expect(within(screen.getByTestId('inbox-chat-head')).getByText(HOURS_NOTE)).toBeTruthy()
    expect(boxCap('Message Priya Sharma')).toBe(144)
  })

  it('goes to the latest message once the scroller has shrunk for the keyboard, not on the keyboard event', async () => {
    await openPriya()
    await layout('inbox-chat-scroll', 600)
    scrollToEnd.mockClear()
    // The event comes first; the KeyboardAvoidingView's padding lands after it, so scrolling then would miss.
    await keyboard('keyboardDidShow')
    expect(scrollToEnd).not.toHaveBeenCalled()
    await layout('inbox-chat-scroll', 300)
    expect(scrollToEnd).toHaveBeenCalledTimes(1)
    // Growing back (keyboard down) doesn't pull the reader anywhere.
    scrollToEnd.mockClear()
    await layout('inbox-chat-scroll', 600)
    expect(scrollToEnd).not.toHaveBeenCalled()
  })

  it('leaves a reader who scrolled up where they are when the conversation grows, and follows one at the end', async () => {
    await openPriya()
    const scroll = screen.getByTestId('inbox-chat-scroll')
    const at = (y: number) =>
      fireEvent.scroll(scroll, {
        nativeEvent: {
          contentOffset: { x: 0, y },
          contentSize: { width: 390, height: 2000 },
          layoutMeasurement: { width: 390, height: 500 },
        },
      })
    await at(200)
    scrollToEnd.mockClear()
    await fireEvent(scroll, 'contentSizeChange', 390, 2200)
    expect(scrollToEnd).not.toHaveBeenCalled()
    // Within 80 dp of the end counts as reading the latest.
    await at(1440)
    await fireEvent(scroll, 'contentSizeChange', 390, 2300)
    expect(scrollToEnd).toHaveBeenCalledTimes(1)
  })

  it('scrolls to the end after a message is sent, and the box grows to a cap then scrolls', async () => {
    server.on('POST', '/v1/threads/th1/messages', (call) => {
      const message = {
        id: 'm9',
        from: 'parent' as const,
        authorId: 'g1',
        authorName: 'Suresh Sharma',
        text: (call.body as { text: string }).text,
        sentAt: '2026-09-10T07:40:00.000Z',
      }
      const th = server.state.threads.threads[0]!
      th.messages.push(message)
      return { status: 201, body: { ...th, messages: [message] } }
    })
    await openPriya()
    const box = screen.getByLabelText('Message Priya Sharma')
    expect(box.props.multiline).toBe(true)
    expect(box.props.scrollEnabled).toBe(true)
    const style = StyleSheet.flatten(box.props.style) as ViewStyle
    expect(style.maxHeight).toBe(144)

    await fireEvent.changeText(box, 'Thank you.')
    scrollToEnd.mockClear()
    await fireEvent.press(screen.getByRole('button', { name: 'Send' }))
    expect(await screen.findByText('Thank you.')).toBeTruthy()
    expect(scrollToEnd).toHaveBeenCalled()
  })

  it('outside messaging hours the composer’s place holds the note, and Back stays in the bar', async () => {
    server = await setUpFamily({ canMessageNow: false })
    await openPriya()
    const composer = screen.getByTestId('inbox-chat-composer')
    expect(within(composer).getByText('Messaging opens at 9:00 AM on the next school day.')).toBeTruthy()
    expect(screen.queryByLabelText('Message Priya Sharma')).toBeNull()
    expect(within(screen.getByTestId('inbox-chat-head')).getByRole('button', { name: 'Back' })).toBeTruthy()
  })

  it('a resolved query shows its note in the composer’s place', async () => {
    await renderRouter('./app', { initialUrl: '/inbox?tab=queries' })
    await fireEvent.press(await screen.findByTestId('query-q21'))
    const composer = await screen.findByTestId('inbox-chat-composer')
    expect(within(composer).getByText('This query is resolved. Raise a new query if you need more help.')).toBeTruthy()
    expect(screen.queryByLabelText('Add a reply')).toBeNull()
    expect(within(screen.getByTestId('inbox-chat-head')).getByRole('button', { name: 'Back' })).toBeTruthy()
  })

  it('pins a query’s reply box the same way', async () => {
    await renderRouter('./app', { initialUrl: '/inbox?tab=queries' })
    await fireEvent.press(await screen.findByTestId('query-q24'))
    expectPinned('Add a reply')
  })

  it('pads the "Raise a query" sheet by the keyboard and scrolls the field being typed in into view', async () => {
    await renderRouter('./app', { initialUrl: '/inbox?tab=queries' })
    await fireEvent.press(await screen.findByRole('button', { name: 'Raise a query' }))
    const avoid = await screen.findByTestId('parent-sheet-keyboard')
    expect(padsByKeyboard('parent-sheet-keyboard')).toBe(true)
    const body = within(avoid).getByTestId('parent-sheet-scroll')
    expect(within(body).getByLabelText('Your message')).toBeTruthy()

    // The fallback when the sheet's window shrinks (or is padded) without the field moving: the message box, 100 dp
    // tall at y 500, is scrolled to sit 24 dp clear of the scroller's new bottom edge.
    const inner = jest.spyOn(ScrollView.prototype, 'getInnerViewRef').mockReturnValue({} as never)
    const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo')
    const focused = jest.spyOn(TextInput.State, 'currentlyFocusedInput').mockReturnValue({
      measureLayout: (_rel: unknown, ok: (x: number, y: number, w: number, h: number) => void) => ok(0, 500, 300, 100),
    } as never)
    try {
      await layout('parent-sheet-scroll', 600)
      expect(scrollTo).not.toHaveBeenCalled()
      await layout('parent-sheet-scroll', 300)
      expect(scrollTo).toHaveBeenCalledWith({ y: 500 + 100 + 24 - 300, animated: true })
    } finally {
      inner.mockRestore()
      scrollTo.mockRestore()
      focused.mockRestore()
    }
  })

  it('pads a PScreen only when it is keyboardAware (the sign-in screens); not the tabs', async () => {
    await renderRouter('./app', { initialUrl: '/attendance' })
    await screen.findAllByTestId('parent-screen-scroll')
    expect(screen.queryAllByTestId('parent-screen-keyboard')).toHaveLength(0)

    // sign-in, otp and school pass keyboardAware (they are reached signed out; the auth suite covers their flows).
    const view = await render(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 800 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <PScreen keyboardAware>
          <PText>Phone number</PText>
        </PScreen>
      </SafeAreaProvider>,
    )
    expect(within(view.getByTestId('parent-screen-keyboard')).getByTestId('parent-screen-scroll')).toBeTruthy()
  })
})
