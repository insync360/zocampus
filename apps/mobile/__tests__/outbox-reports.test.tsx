// What the outbox couldn't send in the background is told to the person (lane T1, fix round 1): a register someone
// else marked first, a refusal (a check-in not for today), and a write that waited too long, naming the register.
import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react-native'
import { ApiError } from '@shared/api/client'
import type { DrainOutcome, OutboxItem } from '@shared/outbox'
import {
  describeOutcome,
  OutboxReports,
  useOutboxReporter,
  useOutboxReports,
} from '../src/components/staff/outboxReports'
import { sendThroughOutbox } from '../src/data/staff/attendance'
import { enqueueOutbox, flushOutbox, resetOutboxForTests, setOutboxIdentity } from '../src/data/staff/outbox'
import { t as translate, type TFunction } from '../src/i18n'
import { ToastProvider } from '../src/ui'
import { signedInStaff, TODAY } from './helpers/staffFixtures'
import { newClient } from './helpers/laneAScreen'

jest.setTimeout(40_000)

const t: TFunction = (key, vars) => translate('teacher', key, vars)
const item = (over: Partial<OutboxItem>): OutboxItem => ({
  id: 'k1',
  kind: 'register',
  userId: 'u-priya',
  schoolId: 'aarambh',
  idempotencyKey: 'k1',
  body: {},
  target: `sec-10a:${TODAY}:6`,
  createdAt: Date.now(),
  attempts: 0,
  label: '10-A · Period 6',
  ...over,
})
const taken = new ApiError({
  status: 409,
  code: 'conflict',
  message: 'This register was already submitted.',
  details: { reason: 'already_submitted', registerId: 'reg-1', markedBy: 'Ravi Kumar', markedAt: '09:05' },
})

afterEach(() => {
  resetOutboxForTests()
  useOutboxReports.getState().clear()
})

describe('describeOutcome', () => {
  it('names the register someone else marked first', () => {
    const o: DrainOutcome<OutboxItem> = { kind: 'taken', item: item({}), error: taken }
    expect(describeOutcome(o, t)).toBe(
      "10-A · Period 6 was already marked by Ravi Kumar at 9:05 AM. Your marks weren't saved.",
    )
  })

  it('a refused register and one that waited too long', () => {
    const refused = new ApiError({
      status: 422,
      code: 'validation_failed',
      message: 'A student on this register has left.',
    })
    expect(describeOutcome({ kind: 'refused', item: item({}), error: refused }, t)).toBe(
      "The 10-A · Period 6 register wasn't sent. A student on this register has left.",
    )
    expect(describeOutcome({ kind: 'expired', item: item({}) }, t)).toBe(
      "The 10-A · Period 6 register wasn't sent. It waited on this phone for more than a week without a connection. Mark it again.",
    )
  })

  it('a refused or expired correction', () => {
    const c = item({ kind: 'correction', target: 'reg-1' })
    const refused = new ApiError({
      status: 403,
      code: 'forbidden',
      message: 'Only today’s registers can be corrected.',
    })
    expect(describeOutcome({ kind: 'refused', item: c, error: refused }, t)).toBe(
      "Changes to 10-A · Period 6 weren't saved. Only today’s registers can be corrected.",
    )
    expect(describeOutcome({ kind: 'expired', item: c }, t)).toBe(
      "Changes to 10-A · Period 6 weren't saved. It waited on this phone for more than a week without a connection.",
    )
  })

  it('a check-in refused as not today says so; other check-in failures name the day', () => {
    const notToday = new ApiError({
      status: 400,
      code: 'bad_request',
      message: 'Check in for today.',
      details: { reason: 'not_today', today: '2026-12-08' },
    })
    const ci = item({ kind: 'checkIn', target: TODAY, label: undefined })
    expect(describeOutcome({ kind: 'refused', item: ci, error: notToday }, t)).toBe(
      "Your check-in for Mon, 7 Dec wasn't sent: you can only check in on the day. Ask the office to record it.",
    )
    expect(
      describeOutcome({ kind: 'expired', item: item({ kind: 'checkOut', target: TODAY, label: undefined }) }, t),
    ).toBe("You weren't checked out (Mon, 7 Dec). It waited on this phone for more than a week without a connection.")
  })

  it('nothing to tell for a sent, replayed or waiting write', () => {
    expect(describeOutcome({ kind: 'sent', item: item({}), result: {} }, t)).toBeNull()
    expect(describeOutcome({ kind: 'resolved', item: item({}), error: taken }, t)).toBeNull()
    expect(describeOutcome({ kind: 'kept', item: item({}), error: new TypeError('offline') }, t)).toBeNull()
  })
})

function Harness() {
  useOutboxReporter()
  return <OutboxReports />
}

describe('background reports', () => {
  it('a register taken in a background flush is reported; one a screen is waiting on is not', async () => {
    const server = await signedInStaff()
    server.on('POST', '/v1/attendance/registers', () => ({
      status: 409,
      body: {
        error: {
          code: 'conflict',
          message: 'This register was already submitted.',
          details: { reason: 'already_submitted', markedBy: 'Ravi Kumar', markedAt: '09:05' },
        },
      },
    }))
    setOutboxIdentity({ userId: 'u-priya', schoolId: 'aarambh', role: 'teacher' })
    await act(async () => void (await flushOutbox()))
    await render(
      <QueryClientProvider client={newClient()}>
        <ToastProvider>
          <Harness />
        </ToastProvider>
      </QueryClientProvider>,
    )

    // Saved earlier, sent in the background on reconnect.
    await enqueueOutbox({
      kind: 'register',
      idempotencyKey: 'k-bg',
      body: { sectionId: 'sec-10a', date: TODAY, period: 6, marks: [] },
      target: `sec-10a:${TODAY}:6`,
      label: '10-A · Period 6',
    })
    await act(async () => void (await flushOutbox()))
    const text = "10-A · Period 6 was already marked by Ravi Kumar at 9:05 AM. Your marks weren't saved."
    expect((await screen.findAllByText(text)).length).toBeGreaterThan(0)
    expect(useOutboxReports.getState().reports).toHaveLength(1)

    // A submit the mark screen is waiting on: the screen tells the person, the background report doesn't.
    let sent: Awaited<ReturnType<typeof sendThroughOutbox>> | undefined
    await act(async () => {
      sent = await sendThroughOutbox({
        kind: 'register',
        idempotencyKey: 'k-screen',
        body: { sectionId: 'sec-9b', date: TODAY, period: 3, marks: [] },
        target: `sec-9b:${TODAY}:3`,
        label: '9-B · Period 3',
      })
    })
    expect(sent).toMatchObject({ kind: 'taken', markedBy: 'Ravi Kumar' })
    await waitFor(() => expect(useOutboxReports.getState().reports.map((r) => r.id)).toEqual(['k-bg']))
  })
})
