import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Receipt, Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { getChildrenOf, searchAll, type SearchResult } from '@/mock'
import { useLiveData, useSession, type AppRole } from '@/store'
import { useT } from '@/i18n'
import { Avatar, toast } from '@/components/app'
import { Input } from '@/components/ui/input'
import { useVisibleNav } from './useVisibleNav'

/** Where a result opens, by preference, limited to paths in the role's menu. */
const DESTINATIONS: Record<SearchResult['kind'], string[]> = {
  student: ['/admin/students', '/staff/students', '/staff/people', '/parent'],
  staff: ['/admin/staff', '/staff/people'],
  receipt: ['/admin/fees', '/parent/fees', '/staff/money'],
}

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))

/** Top-bar search across students, staff and receipts. Press "/" to focus. Parents only see their own children's records. */
export function GlobalSearch({ role }: { role: AppRole }) {
  const menu = useVisibleNav(role)
  useLiveData()
  const t = useT('shell')
  const user = useSession((s) => s.currentUser)
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)

  const scope = role === 'parent' && user ? { studentIds: getChildrenOf(user.id).map((s) => s.id), teachingStaffOnly: true } : undefined
  const results = searchAll(query, scope)
  const groups: [string, SearchResult[]][] = [
    [t('search.students'), results.students],
    [t('search.staff'), results.staff],
    [t('search.receipts'), results.receipts],
  ]
  const flat = groups.flatMap(([, items]) => items)
  const showPanel = open && query.trim().length >= 2

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === '/' && !isTyping(e.target)) {
        e.preventDefault()
        inputRef.current?.focus()
      }
    }
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onDown)
    }
  }, [])

  function choose(r: SearchResult) {
    setOpen(false)
    setQuery('')
    inputRef.current?.blur()
    const paths = menu.flatMap((g) => g.items.map((i) => i.to))
    const to = DESTINATIONS[r.kind].find((p) => paths.includes(p))
    toast.info(t('opening', { name: r.title }))
    if (to) navigate(to)
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setOpen(true)
      setActiveIndex((i) => Math.min(i + 1, flat.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIndex((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter' && flat[activeIndex]) {
      e.preventDefault()
      choose(flat[activeIndex])
    } else if (e.key === 'Escape') {
      setOpen(false)
      inputRef.current?.blur()
    }
  }

  let index = -1
  return (
    <div ref={wrapRef} className="relative w-full max-w-md">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink3" aria-hidden />
      <Input
        ref={inputRef}
        role="combobox"
        aria-label={t('searchLabel')}
        aria-expanded={showPanel}
        aria-controls="global-search-results"
        aria-activedescendant={showPanel && flat[activeIndex] ? `gs-${flat[activeIndex].id}` : undefined}
        placeholder={role === 'parent' ? t('searchParent') : t('searchStaff')}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setOpen(true)
          setActiveIndex(0)
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        className="h-9 bg-paper2 pr-9 pl-9"
      />
      <kbd className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 rounded border border-line bg-paper px-1.5 font-sans text-[11px] text-ink3">
        /
      </kbd>

      {showPanel && (
        <div
          id="global-search-results"
          role="listbox"
          aria-label={t('searchResults')}
          className="absolute inset-x-0 top-full z-50 mt-1.5 max-h-[420px] overflow-y-auto rounded-card border border-line bg-paper p-1.5 shadow-lg"
        >
          {flat.length === 0 ? (
            <p className="px-3 py-6 text-center text-sm text-ink3">{t('searchNoMatch', { query: query.trim() })}</p>
          ) : (
            groups
              .filter(([, items]) => items.length > 0)
              .map(([label, items]) => (
                <div key={label} role="group" aria-label={label}>
                  <p className="px-2 pt-2 pb-1 text-[11px] font-bold tracking-wider text-ink3 uppercase">{label}</p>
                  {items.map((r) => {
                    index += 1
                    const i = index
                    return (
                      <div
                        key={r.id}
                        id={`gs-${r.id}`}
                        role="option"
                        aria-selected={i === activeIndex}
                        onMouseDown={(e) => e.preventDefault()}
                        onMouseEnter={() => setActiveIndex(i)}
                        onClick={() => choose(r)}
                        className={cn('flex cursor-pointer items-center gap-3 rounded-control px-2 py-2', i === activeIndex && 'bg-paper2')}
                      >
                        {r.kind === 'receipt' ? (
                          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-fin-tint text-fin">
                            <Receipt className="size-3.5" aria-hidden />
                          </span>
                        ) : (
                          <Avatar name={r.title} size="sm" />
                        )}
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-semibold text-ink">{r.title}</span>
                          <span className="block truncate text-xs text-ink3">{r.subtitle}</span>
                        </span>
                      </div>
                    )
                  })}
                </div>
              ))
          )}
        </div>
      )}
    </div>
  )
}
