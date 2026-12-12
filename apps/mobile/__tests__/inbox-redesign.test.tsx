// The parent Inbox in the Dec 2026 redesign (lane P4): the inbox export's title block, segmented tabs and glass cards
// still reach every flow (circulars, messages, queries with "Raise a query", calendar with PTM booking), and text
// added in Hindi, Kannada and Telugu draws in its Noto face. Behaviour is covered by the circulars, messages, queries
// and calendar suites; this one checks the new look keeps every door open.
import { fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library'
import { Dimensions, StyleSheet, type TextStyle, type ViewStyle } from 'react-native'
import hiInbox from '@shared/locales/hi/parentInbox'
import hiShell from '@shared/locales/hi/shell'
import knInbox from '@shared/locales/kn/parentInbox'
import teInbox from '@shared/locales/te/parentInbox'
import { setUpFamily, tearDown } from './helpers/inbox'

jest.setTimeout(90_000)

type Node = ReturnType<typeof screen.getByText>
const face = (node: Node) => ((StyleSheet.flatten(node.props.style) ?? {}) as TextStyle).fontFamily

/** A translation, which the locale types allow to be missing (a missing one fails the test). */
const str = (v: string | undefined) => v ?? '(missing translation)'

afterEach(tearDown)

describe('parent Inbox redesign', () => {
  it('shows the title block and four segmented tabs, and every tab reaches its flow', async () => {
    await setUpFamily()
    await renderRouter('./app', { initialUrl: '/inbox' })

    // The display title (Afacad Flux) with the count line above it, as the export's.
    const title = await screen.findByRole('header', { name: 'Inbox' })
    expect(face(title)).toBe('AfacadFlux_600SemiBold')
    expect(await screen.findByText(/^2 circulars · 1 unread · Updated /)).toBeTruthy()

    // Circulars as glass cards: the unread one carries the "Unread" pill and its file's name.
    const unread = await screen.findByTestId('unread-dot-cir-1')
    expect(within(unread).getByText('Unread')).toBeTruthy()
    expect(within(screen.getByTestId('circular-cir-1')).getByText('PTM-schedule.pdf')).toBeTruthy()

    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(4)
    expect(screen.getByRole('tab', { name: 'Circulars, 1' }).props.accessibilityState).toMatchObject({
      selected: true,
    })

    // Messages: the hours note and the teacher's thread, which opens the conversation.
    await fireEvent.press(screen.getByRole('tab', { name: 'Messages' }))
    expect(await screen.findByText('You can message between 9 AM and 5 PM on school days.')).toBeTruthy()
    await fireEvent.press(await screen.findByRole('button', { name: /^Priya Sharma, / }))
    const bubble = await screen.findByText('Yes, chapters 3 and 4.')
    expect(face(bubble)).toBe('InstrumentSans_400Regular')
    expect(screen.getByLabelText('Message Priya Sharma')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }))

    // My queries: "Raise a query" opens the sheet with the four categories.
    await fireEvent.press(await screen.findByRole('tab', { name: /^My queries/ }))
    await fireEvent.press(await screen.findByRole('button', { name: 'Raise a query' }))
    expect(await screen.findByRole('header', { name: 'Raise a query' })).toBeTruthy()
    expect(screen.getAllByRole('radio')).toHaveLength(4)
    expect(screen.getByLabelText('Your message')).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByLabelText('Your message')).toBeNull())

    // Calendar: month switching and the PTM's "Book a slot", which opens the booking sheet.
    await fireEvent.press(screen.getByRole('tab', { name: 'Calendar' }))
    expect(await screen.findByRole('button', { name: 'Next month' })).toBeTruthy()
    await fireEvent.press(await screen.findByRole('button', { name: 'Book a slot' }))
    expect(await screen.findByText('Book a PTM slot')).toBeTruthy()
    expect(screen.getAllByRole('radio').length).toBeGreaterThan(0)
  })

  it('draws Hindi in Noto Sans Devanagari: the title, the Unread pill and the hours note', async () => {
    await setUpFamily({ language: 'hi' })
    await renderRouter('./app', { initialUrl: '/inbox' })
    expect(face(await screen.findByRole('header', { name: str(hiInbox.title) }))).toMatch(/^NotoSansDevanagari_/)
    expect(face(await screen.findByText(str(hiShell.unreadDot)))).toMatch(/^NotoSansDevanagari_/)
    await fireEvent.press(screen.getByRole('tab', { name: str(hiInbox['tab.messages']) }))
    expect(face(await screen.findByText(/^स्कूल के दिनों में/))).toMatch(/^NotoSansDevanagari_/)
  })

  it('draws Kannada in Noto Sans Kannada: the "Raise a query" sheet', async () => {
    await setUpFamily({ language: 'kn' })
    await renderRouter('./app', { initialUrl: '/inbox?tab=queries' })
    await fireEvent.press(await screen.findByRole('button', { name: str(knInbox['queries.raise']) }))
    expect(face(await screen.findByRole('header', { name: str(knInbox['queries.raise']) }))).toMatch(
      /^NotoSansKannada_/,
    )
    expect(face(screen.getByText(str(knInbox['queries.col.category'])))).toMatch(/^NotoSansKannada_/)
  })

  it('draws Telugu in Noto Sans Telugu on the calendar agenda', async () => {
    await setUpFamily({ language: 'te' })
    await renderRouter('./app', { initialUrl: '/inbox?tab=calendar' })
    expect(await screen.findByRole('button', { name: str(teInbox['calendar.nextMonth']) })).toBeTruthy()
    expect(face(screen.getByText(str(teInbox['calendar.agenda'])))).toMatch(/^NotoSansTelugu_/)
  })

  it('at 200% font in Kannada the four tabs scroll sideways and no label is cut or broken into lines', async () => {
    jest.spyOn(Dimensions, 'get').mockImplementation(() => ({ width: 360, height: 780, scale: 3, fontScale: 2 }))
    try {
      await setUpFamily({ language: 'kn' })
      await renderRouter('./app', { initialUrl: '/inbox' })
      const strip = await screen.findByTestId('segmented-scroll')
      expect(strip.props.horizontal).toBe(true)
      const tabs = within(strip).getAllByRole('tab')
      expect(tabs).toHaveLength(4)
      expect(tabs[0]!.props.accessibilityLabel).toBe(`${str(knInbox['tab.circulars'])}, 1`)
      for (const tab of tabs) {
        // Each segment is as wide as its label (not a quarter of the phone), so a label never breaks mid-word.
        expect((StyleSheet.flatten(tab.props.style) as ViewStyle).flex).toBe(0)
        const label = within(tab).getByText(String(tab.props.accessibilityLabel))
        expect(label.props.numberOfLines).toBeUndefined()
        expect(face(label)).toMatch(/^NotoSansKannada_/)
      }
    } finally {
      jest.restoreAllMocks()
    }
  })
})
