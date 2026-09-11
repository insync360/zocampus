import { useState } from 'react'
import { cn } from '@/lib/utils'
import { ROLE_ACCENTS, type AccentRole } from '@/lib/design'
import { school } from '@/mock'
import { useRoleAccent } from '@/components/app'
import { FormatSection, PaletteSection, TokensSection, TypographySection } from './Foundations'
import {
  AvatarSection,
  ButtonsSection,
  EmptyStateSection,
  LoadingErrorSection,
  ModuleChipSection,
  MoneyTextSection,
  PageHeaderSection,
  StatTileSection,
  StatusPillSection,
  AlertRowSection,
} from './DisplayStories'
import {
  DataTableSection,
  DialogSection,
  FilterBarSection,
  MasterDetailSection,
  SidePanelSection,
  TabsSection,
  ToastSection,
} from './InteractiveStories'

const NAV: { group: string; items: [string, string][] }[] = [
  {
    group: 'Foundations',
    items: [
      ['palette', 'Palette'],
      ['typography', 'Typography'],
      ['tokens', 'Radius and sizes'],
      ['format', 'Format helpers'],
    ],
  },
  {
    group: 'Components',
    items: [
      ['buttons', 'Buttons'],
      ['stat-tile', 'StatTile'],
      ['status-pill', 'StatusPill'],
      ['module-chip', 'ModuleChip'],
      ['alert-row', 'AlertRow'],
      ['page-header', 'PageHeader'],
      ['tabs', 'Tabs'],
      ['side-panel', 'SidePanel'],
      ['dialog', 'Dialog'],
      ['empty-state', 'EmptyState'],
      ['loading-error', 'Skeleton and errors'],
      ['data-table', 'DataTable'],
      ['filter-bar', 'FilterBar'],
      ['money-text', 'MoneyText'],
      ['avatar', 'Avatar'],
      ['master-detail', 'MasterDetail'],
      ['toast', 'Toast'],
    ],
  },
]

export default function Styleguide() {
  const [role, setRole] = useState<AccentRole>('principal')
  useRoleAccent(role)

  return (
    <div className="min-h-screen bg-paper">
      <header className="sticky top-0 z-20 border-b border-line bg-paper/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-6 py-3">
          <div>
            <p className="text-lg font-extrabold tracking-tight">
              School OS <span className="font-semibold text-ink3">· Design system</span>
            </p>
            <p className="text-xs text-ink3">{school.name}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Role accent">
            <span className="text-xs font-semibold text-ink3">Role accent</span>
            {Object.values(ROLE_ACCENTS).map((r) => (
              <button
                key={r.key}
                type="button"
                aria-pressed={role === r.key}
                onClick={() => setRole(r.key)}
                className={cn(
                  'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors',
                  role === r.key ? 'border-role bg-role-tint text-role' : 'border-line text-ink2 hover:bg-paper2',
                )}
              >
                <span className={cn('size-2 rounded-full', r.bg)} aria-hidden />
                {r.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-[1440px] grid-cols-[200px_minmax(0,1fr)] gap-10 px-6">
        <nav aria-label="Styleguide sections" className="sticky top-20 h-[calc(100vh-5rem)] self-start overflow-y-auto py-8">
          {NAV.map((g) => (
            <div key={g.group} className="mb-6">
              <p className="mb-2 text-[11px] font-bold tracking-wider text-ink3 uppercase">{g.group}</p>
              <ul className="space-y-0.5">
                {g.items.map(([id, label]) => (
                  <li key={id}>
                    <a href={`#${id}`} className="block rounded-md px-2 py-1 text-sm text-ink2 hover:bg-paper2 hover:text-ink">
                      {label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>

        <main className="min-w-0 pb-24 [&>section:first-child]:border-t-0">
          <PaletteSection />
          <TypographySection />
          <TokensSection />
          <FormatSection />
          <ButtonsSection />
          <StatTileSection />
          <StatusPillSection />
          <ModuleChipSection />
          <AlertRowSection />
          <PageHeaderSection />
          <TabsSection />
          <SidePanelSection />
          <DialogSection />
          <EmptyStateSection />
          <LoadingErrorSection />
          <DataTableSection />
          <FilterBarSection />
          <MoneyTextSection />
          <AvatarSection />
          <MasterDetailSection />
          <ToastSection />
        </main>
      </div>
    </div>
  )
}
