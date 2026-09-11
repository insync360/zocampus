import { cn } from '@/lib/utils'

export interface ChipOption<T extends string> {
  value: T
  label: string
  count?: number
}

/** Mutually exclusive filter chips (like the parent Homework filters), for lists filtered through ?filter=. */
export function FilterChips<T extends string>({ label, options, value, onChange }: { label: string; options: ChipOption<T>[]; value: T; onChange: (value: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex flex-wrap rounded-control border border-line bg-paper p-0.5">
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={cn('flex h-8 cursor-pointer items-center gap-1.5 rounded-[6px] px-3 text-sm font-semibold', on ? 'bg-role-tint text-role' : 'text-ink2 hover:bg-paper2')}
          >
            {o.label}
            {o.count != null && <span className="text-xs text-ink3 tabular-nums">{o.count}</span>}
          </button>
        )
      })}
    </div>
  )
}
