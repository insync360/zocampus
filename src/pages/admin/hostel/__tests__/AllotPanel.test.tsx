// Hostel, Task 9: the allotment form. It pre-fills the hostel fee from the bed's room category (₹60,000) due 15 days from
// today, shows the reason field only once the amount differs from that, and shows the server's refusal (bed_taken) in
// its own words. Rendered to HTML with react-dom/server (no DOM).
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ApiHostelFeeCategory, ApiHostelLayout } from '@shared/hostel'
import { allotErrorText, chargeDraft, checkCharge, findBed } from '@/data/hostel/view'
import { AllotForm, AllotFormView, type AllotFormViewProps, type AllotStudent } from '../AllotPanel'

// Enough of a document for the modules the panel imports (the i18n sets <html lang>; sonner adds its stylesheet).
vi.hoisted(() => {
  const node = () => ({ appendChild: () => undefined, setAttribute: () => undefined, style: {} })
  const g = globalThis as { document?: unknown }
  g.document ??= { documentElement: {}, head: node(), createElement: node, createTextNode: () => ({}), getElementsByTagName: () => [node()] }
})

/** This year's Non-AC 4-bed, as the layout resolves it for a room that still names last year's (cat-60-old). */
const NON_AC: ApiHostelFeeCategory = { id: 'cat-60', academicYearId: 'y', name: 'Non-AC 4-bed', amountPaise: 6_000_000 }

const LAYOUT: ApiHostelLayout = {
  buildings: [
    {
      id: 'bld',
      name: 'Boys Block A',
      gender: 'boys',
      active: true,
      position: 0,
      wardens: [],
      floors: [
        {
          id: 'fl',
          name: 'Ground floor',
          position: 0,
          rooms: [
            {
              id: 'rm',
              number: '101',
              kind: 'bedroom',
              feeCategoryId: 'cat-60-old',
              category: NON_AC,
              ac: false,
              attachedBath: false,
              notes: null,
              status: 'in_use',
              beds: [{ id: 'bed-a', label: 'A', status: 'in_use', position: 0, current: null }],
            },
          ],
        },
      ],
    },
  ],
  occupancy: { beds: 1, filled: 0 },
}

const ARJUN: AllotStudent = { id: 'stu-1', name: 'Arjun Rao', classLabel: '7-A', admissionNo: 'APS-1', gender: 'M' }

const decode = (html: string) => html.replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"')
const render = (node: ReactNode) =>
  decode(renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>))

function view(overrides: Partial<AllotFormViewProps>): string {
  const draft = overrides.draft ?? chargeDraft(6_000_000, '2026-12-17')
  const props: AllotFormViewProps = {
    presetPlace: findBed(LAYOUT, 'bed-a'),
    bedOptions: [],
    bedId: 'bed-a',
    onBed: () => {},
    query: '',
    onQuery: () => {},
    matches: [],
    student: ARJUN,
    onStudent: () => {},
    wrongBuilding: false,
    offered: 6_000_000,
    draft,
    onDraft: () => {},
    check: checkCharge(6_000_000, draft),
    showErrors: false,
    error: null,
    pending: false,
    onSubmit: () => {},
    onCancel: () => {},
    ...overrides,
  }
  return render(<AllotFormView {...props} />)
}

describe('AllotPanel', () => {
  it("pre-fills ₹60,000 from the bed's room category, due today + 15 days, with no reason field", () => {
    const html = render(
      <AllotForm layout={LAYOUT} bedId="bed-a" students={[ARJUN]} today="2026-12-17" onDone={() => {}} />,
    )
    expect(html).toContain('Boys Block A · Ground floor · Room 101 · Bed A')
    expect(html).toContain('₹60,000')
    expect(html).toMatch(/id="al-amount"[^>]*value="60000"/)
    expect(html).toMatch(/id="al-due"[^>]*value="2027-01-01"/)
    expect(html).not.toContain('Reason for this amount')
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Allot bed<\/button>/)
  })

  it('shows the reason field once the amount changes, and asks for it', () => {
    const draft = { amount: '50000', dueOn: '2027-01-01', reason: '' }
    const html = view({ draft, check: checkCharge(6_000_000, draft), showErrors: true })
    expect(html).toContain('Reason for this amount')
    expect(html).toContain('Give a reason for this amount.')
  })

  it("pre-fills 0 and says so when this year's hostel fee is already on the student's account", () => {
    const draft = chargeDraft(0, '2026-12-17')
    const html = view({ offered: 0, offerNote: "This year's hostel fee is already on the account.", draft, check: checkCharge(0, draft) })
    expect(html).toContain("This year's hostel fee is already on the account.")
    expect(html).not.toContain("The room's yearly hostel fee")
    expect(html).toMatch(/id="al-amount"[^>]*value="0"/)
    expect(html).not.toContain('Reason for this amount')
  })

  it("shows the server's bed_taken message", () => {
    const error = allotErrorText({ code: 'bed_taken', message: 'Bed A already has a boarder. Choose another bed.' })
    const html = view({ error })
    expect(html).toMatch(/role="alert"[^>]*>Bed A already has a boarder\. Choose another bed\./)
  })
})
