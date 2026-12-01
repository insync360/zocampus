import type { ReactNode } from 'react'
import { Search, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useT } from '@/i18n'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

export type FilterDef =
  | { type: 'search'; id: string; label?: string; placeholder?: string }
  | { type: 'select'; id: string; label: string; options: { value: string; label: string }[]; allLabel?: string }
  | { type: 'toggle'; id: string; label: string }

export type FilterValues = Record<string, string | boolean | undefined>

interface FilterBarProps {
  filters: FilterDef[]
  values: FilterValues
  onChange: (values: FilterValues) => void
  /** How many rows the filters leave (resultCount()), always shown under the filters, whether or not any is on. */
  summary?: string
  /** Right-aligned extras, e.g. an Export button. */
  actions?: ReactNode
  className?: string
}

const ALL = '__all'

export function FilterBar({ filters, values, onChange, summary, actions, className }: FilterBarProps) {
  const t = useT('ui')
  const c = useT('common')
  const set = (id: string, value: string | boolean | undefined) => onChange({ ...values, [id]: value })

  const applied = filters.flatMap((f) => {
    const v = values[f.id]
    if (v === undefined || v === '' || v === false) return []
    if (f.type === 'search') return [{ id: f.id, text: `${f.label ?? c('search')}: “${v}”` }]
    if (f.type === 'toggle') return [{ id: f.id, text: f.label }]
    const option = f.options.find((o) => o.value === v)
    return [{ id: f.id, text: `${f.label}: ${option?.label ?? v}` }]
  })

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <div className="flex flex-wrap items-center gap-2">
        {filters.map((f) => {
          if (f.type === 'search') {
            return (
              <div key={f.id} className="relative w-64 max-w-full">
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink3" aria-hidden />
                <Input
                  aria-label={f.label ?? c('search')}
                  placeholder={f.placeholder ?? c('search')}
                  value={(values[f.id] as string | undefined) ?? ''}
                  onChange={(e) => set(f.id, e.target.value || undefined)}
                  className="bg-paper pl-9"
                />
              </div>
            )
          }
          if (f.type === 'select') {
            return (
              <Select
                key={f.id}
                value={(values[f.id] as string | undefined) ?? ALL}
                onValueChange={(v) => set(f.id, v === ALL ? undefined : v)}
              >
                <SelectTrigger aria-label={f.label} className="min-w-36 bg-paper">
                  <span className="text-ink3">{f.label}:</span>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>{f.allLabel ?? c('all')}</SelectItem>
                  {f.options.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )
          }
          const on = values[f.id] === true
          return (
            <button
              key={f.id}
              type="button"
              aria-pressed={on}
              onClick={() => set(f.id, on ? undefined : true)}
              className={cn(
                'inline-flex h-control cursor-pointer items-center gap-2 rounded-control border px-3 text-sm font-semibold transition-colors',
                on ? 'border-role bg-role-tint text-role' : 'border-line bg-paper text-ink2 hover:bg-paper2',
              )}
            >
              <span className={cn('size-2 rounded-full', on ? 'bg-role' : 'bg-line')} aria-hidden />
              {f.label}
            </button>
          )
        })}
        {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
      </div>

      {(summary || applied.length > 0) && (
        <div className="flex flex-wrap items-center gap-2" role={applied.length > 0 ? 'group' : undefined} aria-label={applied.length > 0 ? t('filterBar.applied') : undefined}>
          {summary && (
            <p className="mr-1 text-sm font-bold text-ink tabular-nums" aria-live="polite" data-testid="result-count">
              {summary}
            </p>
          )}
          {applied.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => set(a.id, undefined)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-paper2 py-1 pr-1.5 pl-2.5 text-xs font-semibold text-ink2 ring-1 ring-line ring-inset hover:bg-line"
              aria-label={t('filterBar.remove', { filter: a.text })}
            >
              {a.text}
              <X className="size-3.5" aria-hidden />
            </button>
          ))}
          {applied.length > 0 && (
            <button
              type="button"
              onClick={() => onChange({})}
              className="cursor-pointer rounded-sm px-1 text-xs font-semibold text-role hover:underline"
            >
              {t('filterBar.clear')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
