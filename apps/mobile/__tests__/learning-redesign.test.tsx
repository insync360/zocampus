// The parent Learning tab in the Dec 2026 redesign (learning, marks and timetable exports): the page title and its
// "Academics · Updated" line, the segmented tabs reaching every section, the homework card and detail flows, and
// Indic text in the Noto faces.
import { fireEvent, renderRouter, screen, waitFor, within } from 'expo-router/testing-library'
import { StyleSheet, type TextStyle } from 'react-native'
import { translate } from '@shared/i18n/translate'
import { subjectTone } from '../src/components/parent/learningLayout'
import { homework, REFS, setupLearning, teardownLearning, type Setup } from './helpers/learning'

jest.setTimeout(60_000)

let s: Setup

const flat = (node: { props: { style?: unknown } }) =>
  (StyleSheet.flatten(node.props.style as never) ?? {}) as TextStyle

const page = (items: unknown[]) => ({ status: 200, body: { homework: items, refs: REFS, nextCursor: null } })

beforeEach(async () => {
  s = await setupLearning()
  s.server.on('GET', '/v1/homework/child/c1', () => page([homework('hw1')]))
  s.server.on('POST', '/v1/homework/hw1/seen', () => ({ status: 200, body: {} }))
  s.server.on('GET', '/v1/students/c1/results', () => ({
    status: 200,
    body: { studentId: 'c1', sectionId: 'sec-10a', results: [], pending: [], gradingScheme: 'cbse', refs: REFS },
  }))
})
afterEach(teardownLearning)

const open = (url = '/(parent)/learning') => renderRouter('./app', { initialUrl: url })

describe('Learning page top', () => {
  it('titles the page and says when the list was fetched', async () => {
    await open()
    expect(await screen.findByText('Exercise hw1')).toBeTruthy()
    expect(screen.getByRole('header', { name: 'Learning' })).toBeTruthy()
    expect(screen.getByText(/^Academics · Updated /)).toBeTruthy()
    // The tabs are one segmented list, Homework selected.
    expect(screen.getByRole('tab', { name: 'Homework' }).props.accessibilityState.selected).toBe(true)
    expect(screen.getByRole('tab', { name: 'Marks' }).props.accessibilityState.selected).toBe(false)
  })

  it('reaches Marks and Timetable from the segmented tabs, and back', async () => {
    await open()
    await screen.findByText('Exercise hw1')
    await fireEvent.press(screen.getByRole('tab', { name: 'Marks' }))
    expect(await screen.findByText('No exams yet')).toBeTruthy()
    expect(screen.getByRole('header', { name: 'Marks' })).toBeTruthy()
    await fireEvent.press(screen.getByRole('tab', { name: 'Timetable' }))
    expect(await screen.findByRole('header', { name: 'Timetable' })).toBeTruthy()
    // The timetable's line names the class.
    expect(screen.getByText(/^Class 10-A/)).toBeTruthy()
    await fireEvent.press(screen.getByRole('tab', { name: 'Homework' }))
    expect(await screen.findByText('Exercise hw1')).toBeTruthy()
  })
})

describe('the top stays mounted', () => {
  it('keeps the apply-leave sheet open while homework finishes loading', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => {
      release = () => r()
    })
    s.server.on('GET', '/v1/homework/child/c1', async () => {
      await gate
      return page([homework('hw1')])
    })
    await open()
    const leave = await screen.findByRole('button', { name: 'Apply leave for Rahul Sharma' })
    await waitFor(() => expect(leave.props.accessibilityState.disabled).toBe(false))
    await fireEvent.press(leave)
    const sheetLine = await screen.findByText('For Rahul Sharma')
    expect(screen.queryByText('Exercise hw1')).toBeNull()
    release()
    expect(await screen.findByText('Exercise hw1')).toBeTruthy()
    // The same sheet, still open: the header was not torn down when the list arrived.
    expect(screen.getByText('For Rahul Sharma')).toBe(sheetLine)
  })

  it('keeps the same segmented tab and header across a tab switch, and the detail sits under the tabs', async () => {
    await open()
    await screen.findByText('Exercise hw1')
    const marksTab = screen.getByRole('tab', { name: 'Marks' })
    const header = screen.getByTestId('parent-header')
    await fireEvent.press(marksTab)
    expect(await screen.findByText('No exams yet')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Marks' })).toBe(marksTab)
    expect(marksTab.props.accessibilityState.selected).toBe(true)
    expect(screen.getByTestId('parent-header')).toBe(header)
    // Back to homework, into a detail and out again: still the same header.
    await fireEvent.press(screen.getByRole('tab', { name: 'Homework' }))
    await fireEvent.press(await screen.findByRole('button', { name: /^Exercise hw1/ }))
    expect(await screen.findByText('Solve hw1.')).toBeTruthy()
    expect(screen.getByTestId('parent-header')).toBe(header)
    expect(screen.getByRole('tab', { name: 'Marks' })).toBe(marksTab)
  })
})

describe('homework card and detail', () => {
  it('shows the subject pill, the due line and the teacher, and opens the detail with its own back button', async () => {
    await open()
    const row = await screen.findByRole('button', { name: /^Exercise hw1/ })
    expect(within(row).getByText('Maths')).toBeTruthy()
    expect(within(row).getByText('Priya Sharma')).toBeTruthy()
    // Due 8 Dec, today is 5 Dec.
    expect(within(row).getByText(/^Due /)).toBeTruthy()
    await fireEvent.press(row)
    expect(await screen.findByText('Solve hw1.')).toBeTruthy()
    expect(screen.getByRole('header', { name: 'Exercise hw1' })).toBeTruthy()
    expect(screen.getByText('To do')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Mark as done' })).toBeTruthy()
    // The page's tabs stay on screen above the detail.
    expect(screen.getByRole('tab', { name: 'Marks' })).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Back to homework' }))
    expect(await screen.findByRole('checkbox', { name: 'Done: Exercise hw1' })).toBeTruthy()
  })

  it('marks an overdue homework in the error colour and says Past due in the detail', async () => {
    s.server.on('GET', '/v1/homework/child/c1', () => page([homework('hw1', { dueDate: '2026-12-01' })]))
    await open()
    const row = await screen.findByRole('button', { name: /^Exercise hw1/ })
    const due = within(row).getByText(/^Was due /)
    expect(flat(due).color).toBe('#BA1A1A')
    await fireEvent.press(row)
    expect(await screen.findByText('Past due')).toBeTruthy()
  })

  it('gives a subject the same pill colour every time', () => {
    expect(subjectTone('sub-mat')).toBe(subjectTone('sub-mat'))
    expect(['warn', 'info', 'good']).toContain(subjectTone('sub-eng'))
  })
})

describe('Learning in Kannada', () => {
  it('draws the title, the line over it and the tabs in the Noto Kannada face', async () => {
    teardownLearning()
    s = await setupLearning('kn')
    s.server.on('GET', '/v1/homework/child/c1', () => page([homework('hw1')]))
    await open()
    await screen.findByText('Exercise hw1')
    const title = screen.getByRole('header', { name: translate('kn', 'parentLearn', 'title') })
    expect(flat(title).fontFamily).toMatch(/^NotoSansKannada_/)
    const eyebrow = screen.getByText(new RegExp(`^${translate('kn', 'parentLearn', 'native.learning.eyebrow')}`))
    expect(flat(eyebrow).fontFamily).toMatch(/^NotoSansKannada_/)
    const tab = screen.getByRole('tab', { name: translate('kn', 'parentLearn', 'native.learning.tab.marks') })
    const label = within(tab).getByText(translate('kn', 'parentLearn', 'native.learning.tab.marks'))
    expect(flat(label).fontFamily).toMatch(/^NotoSansKannada_/)
    expect(flat(label).letterSpacing).toBe(0)
    await waitFor(() => expect(screen.getByRole('checkbox')).toBeTruthy())
  })
})
