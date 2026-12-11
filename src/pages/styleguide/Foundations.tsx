import { cn } from '@/lib/utils'
import { MODULE_KEYS, MODULES, NEUTRALS, ROLE_ACCENTS, STATUS, type StatusKey } from '@/lib/design'
import { amountInWords, formatDate, formatDateLong, formatINR, formatINRShort, formatTime, pct } from '@/lib/format'
import { TODAY } from '@/mock'
import { StatusPill } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Code, Section, Story } from './Story'

export function PaletteSection() {
  return (
    <Section id="palette" title="Palette" description="Every colour means something: module identity, status or role. Exact hex values from the product context.">
      <Story title="Neutrals">
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4 xl:grid-cols-7">
          {NEUTRALS.map((n) => (
            <div key={n.token}>
              <div className={cn('h-16 rounded-control ring-1 ring-line ring-inset', n.swatch)} />
              <p className="mt-2 text-sm font-bold">{n.token}</p>
              <p className="font-mono text-xs text-ink3">{n.hex}</p>
              <p className="text-xs text-ink3">{n.use}</p>
            </div>
          ))}
        </div>
      </Story>

      <Story title="Modules (colour + tint)">
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
          {MODULE_KEYS.map((key) => {
            const m = MODULES[key]
            const Icon = m.icon
            return (
              <div key={key} className="overflow-hidden rounded-card ring-1 ring-line ring-inset">
                <div className={cn('flex h-16 items-end justify-between p-3 text-white', m.bg)}>
                  <span className="text-sm font-bold">{m.name}</span>
                  <Icon className="size-5" aria-hidden />
                </div>
                <div className={cn('h-8', m.tint)} />
                <div className="space-y-0.5 p-3 text-xs">
                  <p className="font-mono text-ink2">{m.hex}</p>
                  {m.tintHex && <p className="font-mono text-ink3">tint {m.tintHex}</p>}
                  <p className="pt-1 text-ink3">
                    <Code>{m.bg}</Code> <Code>{key === 'ai' ? 'text-ai' : `${m.tint}`}</Code>
                  </p>
                </div>
              </div>
            )
          })}
        </div>
      </Story>

      <div className="grid gap-6 lg:grid-cols-2">
        <Story title="Status (pills and dots only, never backgrounds)">
          <div className="flex flex-col gap-3">
            {(['good', 'warn', 'bad'] as StatusKey[]).map((s) => (
              <div key={s} className="flex items-center gap-3">
                <span className={cn('size-3 rounded-full', STATUS[s].dot)} aria-hidden />
                <span className="w-24 text-sm font-bold">{s}</span>
                <span className="w-20 font-mono text-xs text-ink3">{STATUS[s].hex}</span>
                <StatusPill variant={s} />
                <Code>{STATUS[s].text}</Code>
              </div>
            ))}
          </div>
        </Story>
        <Story title="Role accents (primary button + active nav)">
          <div className="flex flex-col gap-3">
            {Object.values(ROLE_ACCENTS).map((r) => (
              <div key={r.key} className="flex items-center gap-3">
                <span className={cn('size-3 rounded-full', r.bg)} aria-hidden />
                <span className="w-32 text-sm font-bold">{r.label}</span>
                <span className="w-20 font-mono text-xs text-ink3">{r.hex}</span>
                <Code>{r.bg}</Code>
              </div>
            ))}
            <p className="text-xs text-ink3">
              Current accent (switch at the top): <span className="inline-block size-3 rounded-full bg-role align-middle" /> <Code>bg-role</Code>{' '}
              <Code>text-role</Code> <Code>bg-role-tint</Code>
            </p>
          </div>
        </Story>
      </div>

      <Story title="Utility class check">
        <div className="flex flex-wrap items-center gap-3 text-sm font-semibold">
          <span className="rounded-control bg-att px-3 py-2 text-white">bg-att</span>
          <span className="rounded-control border border-line px-3 py-2 text-fin">text-fin</span>
          <span className="rounded-control bg-adm-tint px-3 py-2 text-adm">bg-adm-tint</span>
          <span className="rounded-control border border-line px-3 py-2 text-good">text-good</span>
          <span className="rounded-control bg-ai px-3 py-2 text-white">bg-ai</span>
          <span className="rounded-control border border-line px-3 py-2 text-ai">text-ai</span>
          <span className="rounded-control bg-role px-3 py-2 text-white">bg-role</span>
        </div>
      </Story>
    </Section>
  )
}

export function TypographySection() {
  return (
    <Section id="typography" title="Typography" description="Plus Jakarta Sans for everything, Noto Sans as fallback so Indian scripts render.">
      <Story title="Scale">
        <div className="flex flex-col gap-4">
          <div className="flex items-baseline gap-4">
            <span className="w-40 shrink-0 text-xs text-ink3">Big number · 30/800</span>
            <span className="text-3xl font-extrabold tracking-tight tabular-nums">₹18,40,000</span>
          </div>
          <div className="flex items-baseline gap-4">
            <span className="w-40 shrink-0 text-xs text-ink3">Page title · 24/700</span>
            <span className="text-2xl font-bold tracking-tight">Fees counter</span>
          </div>
          <div className="flex items-baseline gap-4">
            <span className="w-40 shrink-0 text-xs text-ink3">Section title · 20/700</span>
            <span className="text-xl font-bold">Today's periods</span>
          </div>
          <div className="flex items-baseline gap-4">
            <span className="w-40 shrink-0 text-xs text-ink3">Body · 14/400</span>
            <span className="text-sm text-ink2">Rahul was marked present in all periods today.</span>
          </div>
          <div className="flex items-baseline gap-4">
            <span className="w-40 shrink-0 text-xs text-ink3">Caption · 12/500</span>
            <span className="text-xs font-medium text-ink3">Updated {formatDate(TODAY)}, {formatTime('08:55')}</span>
          </div>
        </div>
      </Story>
      <Story title="Indian scripts">
        <div className="grid gap-3 text-lg sm:grid-cols-2 lg:grid-cols-4">
          <p><span className="block text-xs text-ink3">Hindi</span>आज की उपस्थिति</p>
          <p><span className="block text-xs text-ink3">Kannada</span>ಇಂದಿನ ಹಾಜರಾತಿ</p>
          <p><span className="block text-xs text-ink3">Telugu</span>ఈరోజు హాజరు</p>
          <p><span className="block text-xs text-ink3">Tamil</span>இன்றைய வருகை</p>
        </div>
      </Story>
    </Section>
  )
}

export function TokensSection() {
  return (
    <Section id="tokens" title="Radius and sizes" description="8px controls, 12px cards, 16px panels and dialogs. Controls are 40px tall; table rows 44px (36px dense).">
      <div className="grid gap-6 lg:grid-cols-2">
        <Story title="Radius">
          <div className="flex flex-wrap gap-6">
            {[
              ['rounded-control', '8px · controls', 'rounded-control'],
              ['rounded-card', '12px · cards', 'rounded-card'],
              ['rounded-panel', '16px · panels, dialogs', 'rounded-panel'],
            ].map(([cls, text, code]) => (
              <div key={cls} className="flex flex-col items-center gap-2">
                <div className={cn('size-20 border-2 border-role bg-role-tint', cls)} />
                <Code>{code}</Code>
                <span className="text-xs text-ink3">{text}</span>
              </div>
            ))}
          </div>
        </Story>
        <Story title="Heights">
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-3">
              <Input placeholder="h-control (40px)" className="max-w-56" />
              <Button>Save</Button>
              <Code>h-control</Code>
            </div>
            <div className="flex h-row items-center rounded-control border border-line px-3 text-sm">
              Table row, comfortable · <Code>h-row</Code>
            </div>
            <div className="flex h-row-dense items-center rounded-control border border-line px-3 text-sm">
              Table row, dense · <Code>h-row-dense</Code>
            </div>
          </div>
        </Story>
      </div>
    </Section>
  )
}

const FORMAT_CASES: { call: string; expected: string; actual: string }[] = [
  { call: 'formatINR(620000)', expected: '₹6,20,000', actual: formatINR(620000) },
  { call: 'formatINR(2450000)', expected: '₹24,50,000', actual: formatINR(2450000) },
  { call: 'formatINRShort(620000)', expected: '₹6.2L', actual: formatINRShort(620000) },
  { call: 'formatINRShort(24500000)', expected: '₹2.45Cr', actual: formatINRShort(24500000) },
  { call: 'formatINRShort(45000)', expected: '₹45,000', actual: formatINRShort(45000) },
  { call: 'formatDate(TODAY)', expected: 'Thu, 10 Sep', actual: formatDate(TODAY) },
  { call: 'formatDateLong(TODAY)', expected: 'Thursday, 10 September 2026', actual: formatDateLong(TODAY) },
  { call: "formatTime('08:55')", expected: '8:55 AM', actual: formatTime('08:55') },
  { call: 'pct(0.945)', expected: '94.5%', actual: pct(0.945) },
  { call: 'amountInWords(20000)', expected: 'Rupees twenty thousand only', actual: amountInWords(20000) },
]

export function FormatSection() {
  return (
    <Section id="format" title="Format helpers" description="src/lib/format.ts. Indian number formatting always; dates like “Thu, 10 Sep”.">
      <Story title="Outputs (computed live)" className="overflow-x-auto p-0">
        <table className="w-full text-sm">
          <thead className="bg-paper2 text-left text-xs font-bold text-ink2">
            <tr>
              <th className="h-10 px-4">Call</th>
              <th className="px-4">Expected</th>
              <th className="px-4">Actual</th>
              <th className="px-4">Check</th>
            </tr>
          </thead>
          <tbody>
            {FORMAT_CASES.map((c) => (
              <tr key={c.call} className="border-t border-line">
                <td className="h-row px-4 font-mono text-xs text-ink2">{c.call}</td>
                <td className="px-4 text-ink3">{c.expected}</td>
                <td className="px-4 font-semibold">{c.actual}</td>
                <td className="px-4">
                  <StatusPill variant={c.actual === c.expected ? 'good' : 'bad'} size="sm">
                    {c.actual === c.expected ? 'Matches' : 'Mismatch'}
                  </StatusPill>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Story>
    </Section>
  )
}
