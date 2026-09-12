import { Fragment, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Columns3, Rows2, Rows4, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatNumber } from '@/lib/format'
import { useIsPhone, useIsTablet } from '@/lib/responsive'
import { isConsoleRole, useT } from '@/i18n'
import { useSession } from '@/store'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EmptyState } from './EmptyState'

type SortValue = string | number | null | undefined
type SortDir = 'asc' | 'desc'
export type Density = 'comfortable' | 'dense'

export interface Column<T> {
  id: string
  header: string
  /** Custom cell renderer. Defaults to the accessor value. */
  cell?: (row: T) => ReactNode
  /** Value used for sorting and as the default cell text. */
  accessor?: (row: T) => SortValue
  sortable?: boolean
  align?: 'left' | 'right' | 'center'
  /** CSS width, e.g. "120px" or "20%". */
  width?: string
  /** Can be hidden from the Columns menu. Default true. */
  hideable?: boolean
  defaultHidden?: boolean
}

export interface BulkAction<T> {
  /** A function gets the selected rows, e.g. rows => `Send message (${rows.length})`. */
  label: string | ((rows: T[]) => string)
  icon?: LucideIcon
  variant?: 'default' | 'outline' | 'destructive'
  onClick: (rows: T[]) => void
}

interface DataTableProps<T> {
  data: T[]
  columns: Column<T>[]
  getRowId: (row: T) => string
  onRowClick?: (row: T) => void
  /** Checkbox selection; bulk actions appear in a bar when rows are selected. */
  selectable?: boolean
  bulkActions?: BulkAction<T>[]
  initialSort?: { id: string; dir: SortDir }
  pageSize?: number
  pageSizeOptions?: number[]
  defaultDensity?: Density
  /** Left side of the toolbar, typically a FilterBar. */
  toolbar?: ReactNode
  emptyState?: ReactNode
  /** Scroll height for the sticky header. */
  maxHeight?: string
  /** Accessible table name. */
  label?: string
  /** Summary row under the body, keyed by column id (e.g. totals). */
  footerRow?: Partial<Record<string, ReactNode>>
  /** false shows every row with no pagination bar. Default true. */
  pagination?: boolean
  /** false hides the density toggle and Columns menu. Default true. */
  controls?: boolean
  /** Extra classes per row, e.g. a status tint. */
  rowClassName?: (row: T) => string | undefined
  /** Makes rows focusable and hands their key presses to the page (keyboard-driven entry). Rows get data-row-index. */
  onRowKeyDown?: (e: KeyboardEvent<HTMLTableRowElement>, row: T, index: number) => void
  /**
   * Phones (Prompt 34) show one card per row instead of a table. Without this the card falls back to the
   * first visible column as its title plus the next three as label/value pairs.
   */
  mobileCard?: (row: T) => ReactNode
  className?: string
}

const ALIGN = { left: 'text-left', right: 'text-right', center: 'text-center' }

/** Tablets open with this many columns (Prompt 35); the Columns menu brings the rest back. */
const TABLET_COLUMNS = 4

function compare(a: string | number, b: string | number) {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), 'en-IN', { numeric: true, sensitivity: 'base' })
}

export function DataTable<T>({
  data,
  columns,
  getRowId,
  onRowClick,
  selectable = false,
  bulkActions = [],
  initialSort,
  pageSize: initialPageSize = 10,
  pageSizeOptions = [10, 25, 50],
  defaultDensity = 'comfortable',
  toolbar,
  emptyState,
  maxHeight = 'min(70vh, 720px)',
  label,
  footerRow,
  pagination = true,
  controls = true,
  rowClassName,
  onRowKeyDown,
  mobileCard,
  className,
}: DataTableProps<T>) {
  const [sort, setSort] = useState<{ id: string; dir: SortDir } | null>(initialSort ?? null)
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState(initialPageSize)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [hidden, setHidden] = useState<Set<string>>(() => new Set(columns.filter((c) => c.defaultHidden).map((c) => c.id)))
  const [density, setDensity] = useState<Density>(defaultDensity)
  // Columns the reader put back after the tablet default trimmed them.
  const [shown, setShown] = useState<Set<string>>(new Set())
  const t = useT('ui')
  const phone = useIsPhone()
  const tablet = useIsTablet()
  const isConsole = isConsoleRole(useSession((s) => s.currentRole))
  // The console keeps its table on phones: a row's columns only mean something side by side, so it scrolls
  // sideways with a sticky first column instead of collapsing into cards (Prompt 35).
  const asCards = phone && !isConsole

  const autoHidden = useMemo(() => {
    if (!tablet) return new Set<string>()
    const keep = new Set(columns.filter((c) => c.hideable === false).map((c) => c.id))
    for (const c of columns) {
      if (keep.size >= TABLET_COLUMNS) break
      keep.add(c.id)
    }
    return new Set(columns.filter((c) => !keep.has(c.id)).map((c) => c.id))
  }, [columns, tablet])

  const isHidden = (c: Column<T>) => hidden.has(c.id) || (autoHidden.has(c.id) && !shown.has(c.id))
  const visibleColumns = columns.filter((c) => !isHidden(c))
  const hideableColumns = columns.filter((c) => c.hideable !== false)

  function setColumnVisible(id: string, visible: boolean) {
    setHidden((prev) => {
      const next = new Set(prev)
      if (visible) next.delete(id)
      else next.add(id)
      return next
    })
    setShown((prev) => {
      const next = new Set(prev)
      if (visible) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const sorted = useMemo(() => {
    if (!sort) return data
    const col = columns.find((c) => c.id === sort.id)
    if (!col?.accessor) return data
    const acc = col.accessor
    const dir = sort.dir === 'asc' ? 1 : -1
    return [...data].sort((x, y) => {
      const a = acc(x)
      const b = acc(y)
      if (a == null || b == null) return a == null ? (b == null ? 0 : 1) : -1 // empty values last
      return dir * compare(a, b)
    })
  }, [data, columns, sort])

  const pageCount = Math.max(1, Math.ceil(sorted.length / pageSize))
  const safePage = Math.min(page, pageCount - 1)
  const pageRows = pagination ? sorted.slice(safePage * pageSize, (safePage + 1) * pageSize) : sorted
  const pageIds = pageRows.map(getRowId)

  const selectedRows = data.filter((r) => selected.has(getRowId(r)))
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id))
  const somePageSelected = pageIds.some((id) => selected.has(id))

  function toggleSort(col: Column<T>) {
    setSort((s) => {
      if (!s || s.id !== col.id) return { id: col.id, dir: 'asc' }
      if (s.dir === 'asc') return { id: col.id, dir: 'desc' }
      return null
    })
  }

  function togglePage(checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev)
      pageIds.forEach((id) => (checked ? next.add(id) : next.delete(id)))
      return next
    })
  }

  function toggleRow(id: string, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  function rowKey(e: KeyboardEvent<HTMLTableRowElement>, row: T) {
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter') onRowClick?.(row)
  }

  const cellHeight = density === 'dense' ? 'h-row-dense' : 'h-row'
  const colSpan = visibleColumns.length + (selectable ? 1 : 0)

  return (
    <div className={cn('flex min-w-0 flex-col gap-3', className)}>
      {(toolbar || controls) && (
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">{toolbar}</div>
        {controls && !asCards && (
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-control border border-line bg-paper p-0.5" role="group" aria-label={t('dataTable.rowDensity')}>
            {(
              [
                ['comfortable', Rows2, t('dataTable.comfortable')],
                ['dense', Rows4, t('dataTable.dense')],
              ] as const
            ).map(([value, Icon, text]) => (
              <button
                key={value}
                type="button"
                title={text}
                aria-label={text}
                aria-pressed={density === value}
                onClick={() => setDensity(value)}
                className={cn(
                  'inline-flex size-8 cursor-pointer items-center justify-center rounded-[6px] text-ink3 hover:text-ink',
                  density === value && 'bg-paper2 text-ink',
                )}
              >
                <Icon className="size-4" aria-hidden />
              </button>
            ))}
          </div>
          {hideableColumns.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" className="h-9">
                  <Columns3 />
                  {t('dataTable.columns')}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuLabel>{t('dataTable.showColumns')}</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {hideableColumns.map((c) => (
                  <DropdownMenuCheckboxItem
                    key={c.id}
                    checked={!isHidden(c)}
                    onSelect={(e) => e.preventDefault()}
                    onCheckedChange={(checked) => setColumnVisible(c.id, checked === true)}
                  >
                    {c.header}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        )}
      </div>
      )}

      {selectable && selectedRows.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-control bg-role-tint px-4 py-2 ring-1 ring-role/20 ring-inset" role="region" aria-label={t('dataTable.bulkActions')}>
          <span className="text-sm font-bold text-ink">{t('dataTable.selected', { count: formatNumber(selectedRows.length) })}</span>
          {selectedRows.length < data.length && (
            <button
              type="button"
              className="cursor-pointer rounded-sm text-sm font-semibold text-role hover:underline"
              onClick={() => setSelected(new Set(data.map(getRowId)))}
            >
              {t('dataTable.selectAll', { count: formatNumber(data.length) })}
            </button>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {bulkActions.map((a, i) => (
              <Button key={i} size="sm" variant={a.variant ?? 'default'} onClick={() => a.onClick(selectedRows)}>
                {a.icon && <a.icon />}
                {typeof a.label === 'function' ? a.label(selectedRows) : a.label}
              </Button>
            ))}
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              {t('dataTable.clearSelection')}
            </Button>
          </div>
        </div>
      )}

      {asCards ? (
        pageRows.length === 0 ? (
          <div className="rounded-card border border-line bg-paper">
            {emptyState ?? <EmptyState compact title={t('dataTable.emptyTitle')} description={t('dataTable.emptyDescription')} />}
          </div>
        ) : (
          <ul className="flex flex-col gap-2" aria-label={label}>
            {pageRows.map((row) => {
              const id = getRowId(row)
              const isSelected = selected.has(id)
              const [first, ...rest] = visibleColumns
              const value = (col: Column<T>) => (col.cell ? col.cell(row) : (col.accessor?.(row) ?? '—'))
              return (
                <li
                  key={id}
                  className={cn('flex items-start gap-3 rounded-card border border-line bg-paper p-3', rowClassName?.(row), isSelected && 'bg-role-tint')}
                >
                  {selectable && (
                    <span className="pt-0.5">
                      <Checkbox aria-label={t('dataTable.selectRow')} checked={isSelected} onCheckedChange={(c) => toggleRow(id, c === true)} />
                    </span>
                  )}
                  <div
                    role={onRowClick ? 'button' : undefined}
                    tabIndex={onRowClick ? 0 : undefined}
                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                    onKeyDown={
                      onRowClick
                        ? (e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              onRowClick(row)
                            }
                          }
                        : undefined
                    }
                    className={cn('min-w-0 flex-1', onRowClick && 'cursor-pointer')}
                  >
                    {mobileCard ? (
                      mobileCard(row)
                    ) : (
                      <>
                        {first && <div className="text-sm font-semibold text-ink">{value(first)}</div>}
                        {rest.length > 0 && (
                          <dl className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                            {rest.slice(0, 3).map((col) => (
                              <Fragment key={col.id}>
                                <dt className="text-xs font-semibold text-ink3">{col.header}</dt>
                                <dd className="min-w-0 text-ink">{value(col)}</dd>
                              </Fragment>
                            ))}
                          </dl>
                        )}
                      </>
                    )}
                  </div>
                </li>
              )
            })}
            {footerRow && (
              <li className="rounded-card border border-line bg-paper2 p-3">
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                  {visibleColumns
                    .filter((col) => footerRow[col.id] !== undefined && footerRow[col.id] !== null && footerRow[col.id] !== '')
                    .map((col) => (
                      <Fragment key={col.id}>
                        <dt className="text-xs font-semibold text-ink3">{col.header}</dt>
                        <dd className="min-w-0 font-bold text-ink">{footerRow[col.id]}</dd>
                      </Fragment>
                    ))}
                </dl>
              </li>
            )}
          </ul>
        )
      ) : (
      <div className="overflow-auto rounded-card border border-line bg-paper" style={{ maxHeight }}>
        <table className="w-full border-separate border-spacing-0 text-sm" aria-label={label}>
          <thead className="sticky top-0 z-10 bg-paper2">
            <tr>
              {selectable && (
                <th scope="col" className="sticky left-0 z-20 w-11 bg-paper2 px-3 shadow-[inset_0_-1px_0_var(--color-line)] lg:static lg:z-auto">
                  <Checkbox
                    aria-label={t('dataTable.selectPage')}
                    checked={allPageSelected ? true : somePageSelected ? 'indeterminate' : false}
                    onCheckedChange={(c) => togglePage(c === true)}
                  />
                </th>
              )}
              {visibleColumns.map((c, i) => {
                const active = sort?.id === c.id
                const SortIcon = !active ? ArrowUpDown : sort.dir === 'asc' ? ArrowUp : ArrowDown
                return (
                  <th
                    key={c.id}
                    scope="col"
                    style={{ width: c.width, left: i === 0 ? (selectable ? 44 : 0) : undefined }}
                    aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                    className={cn(
                      'h-10 px-3 text-xs font-bold whitespace-nowrap text-ink2 shadow-[inset_0_-1px_0_var(--color-line)]',
                      // The first column stays put while the rest scroll sideways (Prompt 35).
                      i === 0 && 'sticky z-20 bg-paper2 lg:static lg:z-auto',
                      ALIGN[c.align ?? 'left'],
                    )}
                  >
                    {c.sortable && c.accessor ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(c)}
                        className={cn(
                          'inline-flex cursor-pointer items-center gap-1 rounded-sm hover:text-ink',
                          c.align === 'right' && 'flex-row-reverse',
                          active && 'text-ink',
                        )}
                      >
                        {c.header}
                        <SortIcon className={cn('size-3.5', active ? 'text-role' : 'text-ink3/70')} aria-hidden />
                      </button>
                    ) : (
                      c.header
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {pageRows.length === 0 ? (
              <tr>
                <td colSpan={colSpan}>
                  {emptyState ?? (
                    <EmptyState compact title={t('dataTable.emptyTitle')} description={t('dataTable.emptyDescription')} />
                  )}
                </td>
              </tr>
            ) : (
              pageRows.map((row, index) => {
                const id = getRowId(row)
                const isSelected = selected.has(id)
                const focusable = Boolean(onRowClick || onRowKeyDown)
                return (
                  <tr
                    key={id}
                    data-row-index={index}
                    tabIndex={focusable ? 0 : undefined}
                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                    onKeyDown={
                      focusable
                        ? (e) => {
                            onRowKeyDown?.(e, row, index)
                            if (!e.defaultPrevented && onRowClick) rowKey(e, row)
                          }
                        : undefined
                    }
                    aria-selected={selectable ? isSelected : undefined}
                    className={cn(
                      // An opaque row background so the sticky first cell can inherit it.
                      'group/row bg-paper',
                      onRowClick && 'cursor-pointer hover:bg-paper2',
                      rowClassName?.(row),
                      onRowKeyDown && 'outline-none focus-visible:bg-role-tint focus-visible:shadow-[inset_4px_0_0_var(--role-accent)]',
                      isSelected && 'bg-role-tint hover:bg-role-tint',
                    )}
                  >
                    {selectable && (
                      <td
                        className={cn('sticky left-0 z-[1] border-b border-line bg-inherit px-3 group-last/row:border-0 lg:static lg:z-auto', cellHeight)}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Checkbox aria-label={t('dataTable.selectRow')} checked={isSelected} onCheckedChange={(c) => toggleRow(id, c === true)} />
                      </td>
                    )}
                    {visibleColumns.map((c, i) => (
                      <td
                        key={c.id}
                        style={{ left: i === 0 ? (selectable ? 44 : 0) : undefined }}
                        className={cn(
                          'border-b border-line px-3 text-ink group-last/row:border-0',
                          i === 0 && 'sticky z-[1] bg-inherit lg:static lg:z-auto',
                          cellHeight,
                          ALIGN[c.align ?? 'left'],
                        )}
                      >
                        {c.cell ? c.cell(row) : (c.accessor?.(row) ?? '—')}
                      </td>
                    ))}
                  </tr>
                )
              })
            )}
          </tbody>
          {footerRow && pageRows.length > 0 && (
            <tfoot>
              <tr className="bg-paper2">
                {selectable && <td className="border-t border-line" />}
                {visibleColumns.map((c, i) => (
                  <td
                    key={c.id}
                    style={{ left: i === 0 ? (selectable ? 44 : 0) : undefined }}
                    className={cn(
                      'h-row border-t border-line px-3 font-bold text-ink',
                      i === 0 && 'sticky z-[1] bg-paper2 lg:static lg:z-auto',
                      ALIGN[c.align ?? 'left'],
                    )}
                  >
                    {footerRow[c.id]}
                  </td>
                ))}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
      )}

      {pagination && sorted.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-ink3">
          <span className="tabular-nums">
            {t('dataTable.showing', {
              from: formatNumber(safePage * pageSize + 1),
              to: formatNumber(Math.min((safePage + 1) * pageSize, sorted.length)),
              total: formatNumber(sorted.length),
            })}
          </span>
          <div className="flex flex-wrap items-center gap-3">
            <span className="flex items-center gap-2">
              {t('dataTable.rowsPerPage')}
              <Select
                value={String(pageSize)}
                onValueChange={(v) => {
                  setPageSize(Number(v))
                  setPage(0)
                }}
              >
                <SelectTrigger size="sm" aria-label={t('dataTable.rowsPerPage')} className="bg-paper">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {pageSizeOptions.map((n) => (
                    <SelectItem key={n} value={String(n)}>
                      {n}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </span>
            <span className="tabular-nums">
              {t('dataTable.pageOf', { page: formatNumber(safePage + 1), pages: formatNumber(pageCount) })}
            </span>
            <div className="flex gap-1">
              <Button variant="outline" size="icon-sm" aria-label={t('dataTable.previousPage')} disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>
                <ChevronLeft />
              </Button>
              <Button
                variant="outline"
                size="icon-sm"
                aria-label={t('dataTable.nextPage')}
                disabled={safePage >= pageCount - 1}
                onClick={() => setPage(safePage + 1)}
              >
                <ChevronRight />
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
