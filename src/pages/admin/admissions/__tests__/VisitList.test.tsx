// Phase 4, lane W: the enquiry panel's Visits section renders a lead's visits from fixture data: the photo (from the
// visit's photo link), the time, who visited, the outcome, every flag as a pill with its one-line explanation, and
// the place as coordinates with the accuracy and an "Open in Google Maps" link. A visit without coordinates (front
// office, or anonymised) shows no place. Rendered to HTML with react-dom/server (no DOM).
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ApiVisit } from '@shared/admissions-field'
import { admissionsKeys } from '@/data/admissions/hooks'
import { FLAG_META, flagMeta } from '@/data/admissions/view'
import { VisitList } from '../VisitList'

// The app's i18n sets <html lang> when it loads; Node has no document.
vi.hoisted(() => {
  const g = globalThis as { document?: unknown }
  g.document ??= { documentElement: {} }
})

const base: ApiVisit = {
  id: 'v-1',
  leadId: 'lead-1',
  visitedBy: 'stf-1',
  visitedByName: 'Ravi Kumar',
  hasPhoto: true,
  consent: { given: true, parentName: 'Kiran Rao', version: 'v1', lang: 'en' },
  lat: 12.9254,
  lng: 77.5936,
  accuracyM: 18.4,
  locationAt: '2026-12-08T05:29:00.000Z',
  capturedAt: '2026-12-08T05:30:00.000Z',
  receivedAt: '2026-12-09T06:00:00.000Z',
  mockLocation: true,
  outcome: 'interested',
  note: 'Wants the bus from Jayanagar.',
  flags: ['late_upload', 'mock_location'],
}

function render(visits: ApiVisit[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(admissionsKeys.photo('v-1'), { url: 'https://files.example/visit-1.jpg?sig=x', expiresAt: '2026-12-08T06:00:00Z' })
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <VisitList visits={visits} />
    </QueryClientProvider>,
  )
}

describe('VisitList', () => {
  it('shows the photo, time, person, outcome, note, flags and the map link', () => {
    const html = render([base])
    expect(html).toContain('src="https://files.example/visit-1.jpg?sig=x"')
    expect(html).toContain('11:00 AM') // 05:30 UTC is 11:00 in India
    expect(html).toContain('Ravi Kumar')
    expect(html).toContain('Interested')
    expect(html).toContain('Wants the bus from Jayanagar.')
    for (const f of base.flags) {
      expect(html).toContain(FLAG_META[f].label)
      expect(html).toContain(FLAG_META[f].explain.replace(/'/g, '&#x27;'))
    }
    expect(html).toContain('12.92540, 77.59360 · ±18 m')
    expect(html).toContain('href="https://www.google.com/maps?q=12.9254,77.5936"')
    expect(html).toContain('Open in Google Maps')
    expect(html).toContain('consent of Kiran Rao')
  })

  it('a visit without coordinates or a photo shows neither, and no flags when there are none', () => {
    const html = render([{ ...base, id: 'v-2', hasPhoto: false, consent: { ...base.consent, given: false, parentName: null }, lat: null, lng: null, flags: [] }])
    expect(html).not.toContain('google.com/maps')
    expect(html).not.toContain('<img')
    expect(html).toContain('did not agree to a photo')
    expect(html).not.toContain('aria-label="Flags"')
  })

  it('a visit accepted after the sender was switched off shows that flag (Phase 5a, review m4)', () => {
    const html = render([{ ...base, flags: ['after_switch_off'] }])
    expect(html).toContain('After switch-off')
    expect(html).toContain(FLAG_META.after_switch_off.explain.replace(/'/g, '&#x27;').replace(/"/g, '&quot;'))
  })

  it('a flag this build does not know renders as a generic pill, never a crash (fix round 1, M1)', () => {
    const unknown = { ...base, flags: ['something_new', 'late_upload'] } as unknown as ApiVisit
    const html = render([unknown])
    expect(html).toContain('Something new')
    expect(html).toContain(flagMeta('something_new').explain)
    expect(html).toContain(FLAG_META.late_upload.label)
  })

  it('an empty list says so', () => {
    expect(render([])).toContain('No visits')
  })
})
