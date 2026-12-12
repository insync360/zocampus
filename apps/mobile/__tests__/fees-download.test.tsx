// "Parent can download the fee receipt, any time": the receipt sheet's Download, the history rows' one-tap download,
// payments made before ZoCampus as a "Payment record" (never a receipt), HTML escaping, and the error toasts.
import AsyncStorage from '@react-native-async-storage/async-storage'
import { act, configure, fireEvent, screen, waitFor } from '@testing-library/react-native'
import * as Print from 'expo-print'
import * as Sharing from 'expo-sharing'
import type { ApiAccountPayment } from '@shared/fee-setup'
import ParentFees from '../app/(parent)/fees/index'
import { clearTokens, saveTokens } from '../src/api/tokens'
import { escapeHtml, paymentRecordHtml, pdfFileName, receiptHtml } from '../src/components/parent/receiptPdf'
import { prefsReady, usePrefs } from '../src/store/prefs'
import { appTokens, fakeServer } from './helpers/fakeServer'
import { AARAMBH, account, receipt, renderScreen, serveParent } from './helpers/feeFixtures'

jest.mock('expo-print', () => ({ printToFileAsync: jest.fn() }))
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(), shareAsync: jest.fn() }))
// A small in-memory cache folder: the files on "disk" are the uris in mockFs.files.
const mockFs = { files: new Set<string>(), failMove: false }
jest.mock('expo-file-system', () => {
  class File {
    uri: string
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = parts.map((p) => (typeof p === 'string' ? p : p.uri)).join('/')
    }
    get name() {
      return this.uri.split('/').pop() ?? ''
    }
    get exists() {
      return mockFs.files.has(this.uri)
    }
    delete() {
      mockFs.files.delete(this.uri)
    }
    async move(dest: { uri: string }) {
      if (mockFs.failMove) throw new Error('move failed')
      mockFs.files.delete(this.uri)
      mockFs.files.add(dest.uri)
      this.uri = dest.uri
    }
  }
  const cache = {
    uri: 'file:///cache',
    list: () => [...mockFs.files].filter((u) => /^file:\/\/\/cache\/[^/]+$/.test(u)).map((u) => new File(u)),
  }
  return { File, Paths: { cache } }
})

jest.setTimeout(20_000)
configure({ asyncUtilTimeout: 5000 })

const printMock = Print.printToFileAsync as jest.Mock
const shareMock = Sharing.shareAsync as jest.Mock
const availableMock = Sharing.isAvailableAsync as jest.Mock
const htmlOf = (call = 0) => (printMock.mock.calls[call][0] as { html: string }).html

let server: ReturnType<typeof fakeServer>

const imported: ApiAccountPayment = {
  id: 'le1',
  kind: 'imported',
  receiptNo: null,
  date: '2026-06-10',
  time: null,
  amountPaise: 2_000_000,
  mode: 'cash',
  head: 'Term 1 · paid before ZoCampus',
  status: 'issued',
  collectedByName: null,
  reference: null,
  remarks: null,
  payerName: null,
  refundedPaise: 0,
}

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
  mockFs.files.clear()
  mockFs.failMove = false
  let printed = 0
  printMock.mockReset().mockImplementation(async () => {
    printed += 1
    const uri = `file:///cache/Print/p${printed}.pdf`
    mockFs.files.add(uri)
    return { uri, numberOfPages: 1 }
  })
  shareMock.mockReset().mockResolvedValue(undefined)
  availableMock.mockReset().mockResolvedValue(true)
})

describe('receipt PDF', () => {
  it('Download in the receipt sheet prints the receipt and opens the share sheet with a PDF', async () => {
    serveParent(server)
    server.on('GET', '/v1/fees/receipts/r2', () => ({ status: 200, body: receipt() }))
    await renderScreen(<ParentFees />)
    await fireEvent.press(await screen.findByRole('button', { name: 'View receipt AY26-0002' }))
    await fireEvent.press(await screen.findByRole('button', { name: 'Download receipt' }))
    await waitFor(() => expect(shareMock).toHaveBeenCalledTimes(1))
    expect(printMock).toHaveBeenCalledTimes(1)
    const html = htmlOf()
    expect(html).toContain('AY26-0002')
    expect(html).toContain('₹20,000')
    expect(html).toContain('Fee receipt')
    expect(html).toContain('Aarambh Public School')
    expect(html).toContain('Rupees twenty thousand only')
    expect(html).toContain('11:05 AM IST')
    expect(shareMock).toHaveBeenCalledWith(
      'file:///cache/Receipt-AY26-0002.pdf',
      expect.objectContaining({ mimeType: 'application/pdf', UTI: 'com.adobe.pdf' }),
    )
  })

  it('the history row downloads the receipt in one tap', async () => {
    serveParent(server)
    server.on('GET', '/v1/fees/receipts/r2', () => ({ status: 200, body: receipt() }))
    await renderScreen(<ParentFees />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Download receipt AY26-0002' }))
    await waitFor(() => expect(shareMock).toHaveBeenCalledTimes(1))
    expect(server.callsTo('GET', '/v1/fees/receipts/r2')).toHaveLength(1)
    expect(htmlOf()).toContain('AY26-0002')
  })

  it('a second tap while the PDF is being made does nothing', async () => {
    serveParent(server)
    server.on('GET', '/v1/fees/receipts/r2', () => ({ status: 200, body: receipt() }))
    let finish: (v: { uri: string }) => void = () => undefined
    printMock.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    await renderScreen(<ParentFees />)
    const button = await screen.findByRole('button', { name: 'Download receipt AY26-0002' })
    await fireEvent.press(button)
    await waitFor(() => expect(printMock).toHaveBeenCalledTimes(1))
    expect(screen.getByLabelText('Preparing the PDF')).toBeTruthy()
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(screen.queryByRole('button', { name: 'Download receipt AY26-0002' })).toBeNull()
    await act(async () => finish({ uri: 'file:///cache/Print/x.pdf' }))
    await waitFor(() => expect(shareMock).toHaveBeenCalledTimes(1))
    expect(printMock).toHaveBeenCalledTimes(1)
  })
})

describe('payment made before ZoCampus', () => {
  it('opens as a payment record and its PDF says "Payment record" with no receipt number', async () => {
    serveParent(server, account({ payments: [imported] }))
    await renderScreen(<ParentFees />)
    await fireEvent.press(await screen.findByRole('button', { name: 'View payment record, 10 Jun' }))
    expect(await screen.findByText('Payment record')).toBeTruthy()
    expect(screen.getByText(/Paid before ZoCampus/)).toBeTruthy()
    await fireEvent.press(screen.getByRole('button', { name: 'Download payment record' }))
    await waitFor(() => expect(shareMock).toHaveBeenCalledTimes(1))
    const html = htmlOf()
    expect(html).toContain('Payment record')
    expect(html).toContain('Paid before ZoCampus')
    expect(html).toContain('₹20,000')
    expect(html).toContain('Rahul Sharma')
    expect(html).not.toMatch(/receipt no/i)
    expect(html).not.toContain('Fee receipt')
    expect(html).not.toContain('AY26')
    expect(shareMock).toHaveBeenCalledWith(
      'file:///cache/Payment-record-2026-06-10-le1.pdf',
      expect.objectContaining({ mimeType: 'application/pdf' }),
    )
    expect(server.callsTo('GET', '/v1/fees/receipts/le1')).toHaveLength(0)
  })

  it('its row has a one-tap download too', async () => {
    serveParent(server, account({ payments: [imported] }))
    await renderScreen(<ParentFees />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Download payment record, 10 Jun' }))
    await waitFor(() => expect(shareMock).toHaveBeenCalledTimes(1))
    expect(htmlOf()).toContain('Payment record')
  })
})

describe('errors', () => {
  it('sharing unavailable: a toast, and no PDF is made', async () => {
    availableMock.mockResolvedValue(false)
    serveParent(server, account({ payments: [imported] }))
    await renderScreen(<ParentFees />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Download payment record, 10 Jun' }))
    expect(await screen.findByText('Sharing files isn’t available on this phone.')).toBeTruthy()
    expect(printMock).not.toHaveBeenCalled()
  })

  it('printing fails: a toast, and nothing is shared', async () => {
    printMock.mockRejectedValue(new Error('print failed'))
    serveParent(server, account({ payments: [imported] }))
    await renderScreen(<ParentFees />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Download payment record, 10 Jun' }))
    expect(await screen.findByText('Couldn’t make the PDF. Try again.')).toBeTruthy()
    expect(shareMock).not.toHaveBeenCalled()
    // Ready for another try.
    expect(screen.getByRole('button', { name: 'Download payment record, 10 Jun' })).toBeTruthy()
  })

  it('the receipt cannot be loaded: a toast', async () => {
    serveParent(server)
    server.on('GET', '/v1/fees/receipts/r2', () => ({ status: 500, body: { error: { code: 'internal' } } }))
    await renderScreen(<ParentFees />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Download receipt AY26-0002' }))
    expect(await screen.findByText(/Couldn’t load the receipt/)).toBeTruthy()
    expect(printMock).not.toHaveBeenCalled()
  })
})

describe('review fixes', () => {
  it('every caller shares the busy state: the sheet’s Download is disabled while a row download runs', async () => {
    serveParent(server)
    server.on('GET', '/v1/fees/receipts/r2', () => ({ status: 200, body: receipt() }))
    let finish: (v: { uri: string }) => void = () => undefined
    printMock.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    await renderScreen(<ParentFees />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Download receipt AY26-0002' }))
    await waitFor(() => expect(printMock).toHaveBeenCalledTimes(1))
    await fireEvent.press(screen.getByRole('button', { name: 'View receipt AY26-0002' }))
    const sheetButton = await screen.findByRole('button', { name: 'Download receipt' })
    expect(sheetButton).toBeDisabled()
    await fireEvent.press(sheetButton)
    await act(async () => finish({ uri: 'file:///cache/Print/x.pdf' }))
    await waitFor(() => expect(shareMock).toHaveBeenCalledTimes(1))
    expect(printMock).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Download receipt' })).toBeEnabled())
  })

  it('a share sheet that never settles does not block the next download', async () => {
    shareMock.mockReturnValueOnce(new Promise(() => undefined))
    serveParent(server, account({ payments: [imported] }))
    await renderScreen(<ParentFees />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Download payment record, 10 Jun' }))
    await waitFor(() => expect(shareMock).toHaveBeenCalledTimes(1))
    await fireEvent.press(await screen.findByRole('button', { name: 'Download payment record, 10 Jun' }))
    await waitFor(() => expect(shareMock).toHaveBeenCalledTimes(2))
  })

  it('a failed rename shares the printed file, which the next download deletes', async () => {
    mockFs.failMove = true
    serveParent(server, account({ payments: [imported] }))
    await renderScreen(<ParentFees />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Download payment record, 10 Jun' }))
    await waitFor(() => expect(shareMock).toHaveBeenCalledTimes(1))
    expect(shareMock.mock.calls[0][0]).toBe('file:///cache/Print/p1.pdf')
    mockFs.failMove = false
    await fireEvent.press(screen.getByRole('button', { name: 'Download payment record, 10 Jun' }))
    await waitFor(() => expect(shareMock).toHaveBeenCalledTimes(2))
    expect([...mockFs.files]).toEqual(['file:///cache/Payment-record-2026-06-10-le1.pdf'])
  })

  it('a failed share shows a toast', async () => {
    shareMock.mockRejectedValue(new Error('activity gone'))
    serveParent(server, account({ payments: [imported] }))
    await renderScreen(<ParentFees />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Download payment record, 10 Jun' }))
    expect(await screen.findByText('Couldn’t open sharing. Try again.')).toBeTruthy()
  })

  it('our PDFs are deleted before each new download and when the session ends', async () => {
    serveParent(server)
    server.on('GET', '/v1/fees/receipts/r2', () => ({ status: 200, body: receipt() }))
    await renderScreen(<ParentFees />)
    await fireEvent.press(await screen.findByRole('button', { name: 'Download receipt AY26-0002' }))
    await waitFor(() => expect(shareMock).toHaveBeenCalledTimes(1))
    expect(mockFs.files.has('file:///cache/Receipt-AY26-0002.pdf')).toBe(true)
    mockFs.files.add('file:///cache/Payment-record-2026-01-01-x.pdf')
    mockFs.files.add('file:///cache/someone-else.pdf')
    await fireEvent.press(screen.getByRole('button', { name: 'Download receipt AY26-0002' }))
    await waitFor(() => expect(shareMock).toHaveBeenCalledTimes(2))
    expect([...mockFs.files].sort()).toEqual(['file:///cache/Receipt-AY26-0002.pdf', 'file:///cache/someone-else.pdf'])
    await act(async () => usePrefs.setState({ role: null }))
    expect([...mockFs.files]).toEqual(['file:///cache/someone-else.pdf'])
  })
})

describe('document HTML', () => {
  it('a receipt that leaves credit shows Credit, not a zero balance', () => {
    const html = receiptHtml(receipt({ balanceAfterPaise: -150_000 }), { schoolName: null })
    expect(html).toContain('Credit')
    expect(html).toContain('₹1,500')
    expect(html).not.toContain('Balance due')
    expect(receiptHtml(receipt(), { schoolName: null })).toContain('Balance due')
  })

  it('escapes names and heads (they are data)', () => {
    const evil = '<script>alert("x")</script>'
    const html = receiptHtml(receipt({ student: { ...receipt().student, name: evil }, head: `Term & ${evil}` }), {
      schoolName: `<b>${evil}</b>`,
    })
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<b>')
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;')
    expect(html).toContain('Term &amp; ')
    const record = paymentRecordHtml(
      { ...imported, head: evil },
      { schoolName: null, studentName: evil, className: '10' },
    )
    expect(record).not.toContain('<script>')
    expect(escapeHtml(`a'b`)).toBe('a&#39;b')
  })

  it('a cancelled receipt says so', () => {
    const html = receiptHtml(
      receipt({ status: 'cancelled', cancellation: { reason: 'Cheque bounced', byName: 'Office', at: '' } }),
      { schoolName: null },
    )
    expect(html).toContain('CANCELLED')
    expect(html).toContain('Cheque bounced')
  })

  it('file names are safe', () => {
    expect(pdfFileName('receipt', 'AY26-0001')).toBe('Receipt-AY26-0001.pdf')
    expect(pdfFileName('record', '2026-06-10-le1')).toBe('Payment-record-2026-06-10-le1.pdf')
    expect(pdfFileName('receipt', '../x/y')).toBe('Receipt-x-y.pdf')
  })
})
