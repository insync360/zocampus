// API fee setup → the app's shapes (Prompt 16). Pure. The API speaks integer paise; the screens speak rupees (the mock's
// unit), so amounts are divided by 100 here and multiplied back (rounded to the paisa) on the way out.
import type { ApiFeeHead, ApiRouteFee } from '@shared/fee-setup'
import type { FeeHeadCategory } from '@shared/fee-ledger'
import type { BusRoute, FeeHeadSetting } from '@/mock/types'

export const toRupees = (paise: number) => paise / 100
export const toPaise = (rupees: number) => Math.round(rupees * 100)

/** An API head as the Structure tab's row: transport is for bus users only. */
export function headSetting(head: ApiFeeHead): FeeHeadSetting {
  return {
    name: head.name,
    amount: toRupees(head.amountPaise),
    frequency: head.frequency,
    ...(head.category === 'transport' ? { busOnly: true } : {}),
  }
}

/** A head's category when the app doesn't know it (a copied or renamed head): by its name. */
export function categoryByName(name: string): FeeHeadCategory {
  const key = name.trim().toLowerCase()
  return key === 'tuition' ? 'tuition' : key === 'transport' ? 'transport' : 'other'
}

/**
 * The route a fee row is for. The demo school's route keys are the mock's ids ("rt-3"), so it shows the mock's route
 * (area, stops); any other school gets a route built from what the API says (no stops: transport is v1.1).
 */
export function routeOf(row: ApiRouteFee, mockRoute: BusRoute | undefined, demo: boolean): BusRoute {
  if (demo && mockRoute) return mockRoute
  return { id: demo ? row.key : row.id, name: row.name, area: row.area ?? '', vehicleNo: '', stops: [] }
}
