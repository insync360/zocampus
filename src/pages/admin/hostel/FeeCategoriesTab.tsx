import { useState } from 'react'
import { Plus, Wallet } from 'lucide-react'
import { FEE_CATEGORY_NAME_MAX, type ApiHostelFeeCategory, type ApiHostelLayout } from '@shared/hostel'
import { formatRupeesFromPaise } from '@/lib/format'
import { useCreateFeeCategory, useFeeCategories, usePatchFeeCategory } from '@/data/hostel/hooks'
import { allotErrorText, parseRupees, rupeesInput } from '@/data/hostel/view'
import { EmptyState, SectionCard, SidePanel, Skeleton, toast } from '@/components/app'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

/** How many rooms name each category. */
function roomsByCategory(layout: ApiHostelLayout): Map<string, number> {
  const out = new Map<string, number>()
  for (const b of layout.buildings)
    for (const f of b.floors) for (const r of f.rooms) if (r.feeCategoryId) out.set(r.feeCategoryId, (out.get(r.feeCategoryId) ?? 0) + 1)
  return out
}

/**
 * The year's hostel fee categories (hostel.fees.edit: the admin and the accountant): a name and a yearly amount. A
 * change applies to hostel fees charged afterwards, never to ones already on accounts. Rooms pick one in the layout.
 */
export function FeeCategoriesTab({ layout }: { layout: ApiHostelLayout }) {
  const query = useFeeCategories()
  const [editing, setEditing] = useState<{ category: ApiHostelFeeCategory | null } | null>(null)

  if (query.isPending) return <Skeleton className="h-48 w-full" />
  if (query.isError) {
    return (
      <EmptyState
        module="hos"
        title="The fee categories did not load"
        description={allotErrorText(query.error)}
        action={{ label: 'Try again', onClick: () => void query.refetch() }}
      />
    )
  }
  const { year, categories } = query.data
  const rooms = roomsByCategory(layout)
  const add = () => setEditing({ category: null })

  return (
    <div className="space-y-4">
      {categories.length === 0 ? (
        <EmptyState
          module="hos"
          icon={Wallet}
          title={`No hostel fee categories for ${year.label}`}
          description="Add a category such as Non-AC 4-bed at ₹60,000 a year, then pick it on each room in the layout."
          action={{ label: 'Add category', onClick: add, icon: Plus }}
        />
      ) : (
        <SectionCard
          title={`Hostel fee categories, ${year.label}`}
          aside="A change applies to hostel fees charged afterwards"
          action={
            <Button size="sm" onClick={add}>
              <Plus className="size-4" aria-hidden /> Add category
            </Button>
          }
        >
          <ul className="divide-y divide-line">
            {categories.map((c) => {
              const n = rooms.get(c.id) ?? 0
              return (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-ink">{c.name}</p>
                    <p className="text-sm text-ink3">{n === 0 ? 'No rooms yet' : `${n} ${n === 1 ? 'room' : 'rooms'}`}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-sm font-semibold text-ink tabular-nums">{formatRupeesFromPaise(c.amountPaise)} a year</span>
                    <Button size="sm" variant="outline" onClick={() => setEditing({ category: c })} aria-label={`Edit ${c.name}`}>
                      Edit
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        </SectionCard>
      )}
      <SidePanel
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing?.category ? `Edit ${editing.category.name}` : 'Add category'}
        description={`For ${year.label}. Hostel fees already charged keep their amount.`}
      >
        {editing && <CategoryForm key={editing.category?.id ?? 'new'} category={editing.category} onDone={() => setEditing(null)} />}
      </SidePanel>
    </div>
  )
}

function CategoryForm({ category, onDone }: { category: ApiHostelFeeCategory | null; onDone: () => void }) {
  const create = useCreateFeeCategory()
  const patch = usePatchFeeCategory()
  const [name, setName] = useState(category?.name ?? '')
  const [amount, setAmount] = useState(category ? rupeesInput(category.amountPaise) : '')
  const [tried, setTried] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const amountPaise = parseRupees(amount)
  const nameBad = name.trim().length === 0
  const amountBad = amountPaise === null || amountPaise < 1
  const pending = create.isPending || patch.isPending

  function submit() {
    setTried(true)
    if (nameBad || amountBad || amountPaise === null) return
    setError(null)
    const onError = (e: unknown) => setError(allotErrorText(e))
    if (!category) {
      create.mutate({ name: name.trim(), amountPaise }, { onSuccess: () => (toast.success('Category added'), onDone()), onError })
      return
    }
    const body = {
      ...(name.trim() !== category.name ? { name: name.trim() } : {}),
      ...(amountPaise !== category.amountPaise ? { amountPaise } : {}),
    }
    if (Object.keys(body).length === 0) return onDone()
    patch.mutate({ id: category.id, body }, { onSuccess: () => (toast.success('Category saved'), onDone()), onError })
  }

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault()
        submit()
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="fc-name" className="text-ink2">Name</Label>
        <Input
          id="fc-name"
          value={name}
          maxLength={FEE_CATEGORY_NAME_MAX}
          placeholder="Non-AC 4-bed"
          onChange={(e) => setName(e.target.value)}
          aria-invalid={tried && nameBad}
          aria-describedby={tried && nameBad ? 'fc-name-err' : undefined}
          autoFocus
        />
        {tried && nameBad && <p id="fc-name-err" className="text-xs text-bad">Give the category a name.</p>}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="fc-amount" className="text-ink2">Yearly amount (₹)</Label>
        <Input
          id="fc-amount"
          inputMode="decimal"
          value={amount}
          placeholder="60000"
          onChange={(e) => setAmount(e.target.value)}
          aria-invalid={tried && amountBad}
          aria-describedby={tried && amountBad ? 'fc-amount-err' : undefined}
        />
        {tried && amountBad && <p id="fc-amount-err" className="text-xs text-bad">Enter an amount above ₹0, up to ₹10,00,000.</p>}
      </div>
      {error && (
        <p role="alert" className="rounded-control bg-bad/10 px-3 py-2 text-sm text-bad">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={pending}>{category ? 'Save category' : 'Add category'}</Button>
      </div>
    </form>
  )
}
