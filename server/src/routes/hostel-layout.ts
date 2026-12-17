// Hostel layout (Hostel, Task 3; docs/superpowers/specs/2026-12-16-hostel-design.md "Designing the hostel"). The
// contract is shared/hostel.ts; the rules are src/hostel/layout*.ts. Every route needs the school's Hostel module on
// (409 module_unavailable), and every write answers with the building as it now is.
//
//   GET   /hostel/layout                     hostel.view          the layout and occupancy; a warden (or staff listed
//                                                                  as one) sees only their own buildings
//   POST  /hostel/buildings                  hostel.layout.edit   201 add a building (audited)
//   PATCH /hostel/buildings/:id              hostel.layout.edit   rename, gender, active (audited)
//   PUT   /hostel/buildings/:id/wardens      hostel.layout.edit   the building's warden list (audited, before and after)
//   POST  /hostel/buildings/:id/floors       hostel.layout.edit   201 add a floor (audited)
//   PATCH /hostel/floors/:id                 hostel.layout.edit   rename, move, retire with its rooms and beds
//   POST  /hostel/floors/:id/quick-rooms     hostel.layout.edit   201 N rooms of M beds from number X
//   POST  /hostel/floors/:id/rooms           hostel.layout.edit   201 one room with its beds
//   PATCH /hostel/rooms/:id                  hostel.layout.edit   facts, kind, bed count, retire
//   PATCH /hostel/beds/:id                   hostel.layout.edit   label, out of order, retire
//
// Building-scoped checks always name the building (authorize(c, action, { buildingId })): the hostel actions are
// fixed actions, and a warden's are bounded by their buildings only when the record names one.
import type { Context } from 'hono'
import { Hono } from 'hono'
import {
  bedPatchBody,
  buildingBody,
  buildingPatchBody,
  floorBody,
  floorPatchBody,
  quickRoomsBody,
  roomBody,
  roomPatchBody,
  wardensBody,
  type ApiHostelBuilding,
} from '@shared/hostel'
import { auditContextOf } from '../audit/audit'
import type { SchoolScope } from '../db/school-scope'
import { requireHostelOn } from '../hostel/gate'
import { readBuilding, readLayout } from '../hostel/layout'
import {
  createBuilding,
  createFloor,
  patchBuilding,
  patchFloor,
  putWardens,
  type EditContext,
} from '../hostel/layout-edit'
import { createRoom, patchBed, patchRoom, quickRooms } from '../hostel/layout-rooms'
import { completeIdempotentIn, idempotent } from '../http/idempotency'
import { authorize, authorizeList, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'
import { byId } from './hostel-schemas'

const EDIT = 'hostel.layout.edit'

/** Runs a layout edit in one transaction (module on, building checked) and answers with the building. */
async function edit(
  c: Context<AppEnv>,
  status: 200 | 201,
  run: (scope: SchoolScope, ec: EditContext) => Promise<string>,
) {
  const ec: EditContext = {
    clock: c.var.deps.clock,
    audit: auditContextOf(c),
    guard: (buildingId) => authorize(c, EDIT, { buildingId }),
  }
  const building = await withSchoolFor(c, async (scope): Promise<ApiHostelBuilding> => {
    await requireHostelOn(scope)
    const buildingId = await run(scope, ec)
    const building = await readBuilding(scope, buildingId)
    await completeIdempotentIn(c, scope.tx, status, building)
    return building
  })
  return c.json(building, status)
}

export function hostelLayoutRoutes() {
  const r = new Hono<AppEnv>()

  r.get('/hostel/layout', permission('hostel.view'), async (c) => {
    const list = await authorizeList(c, 'hostel.view')
    const layout = await withSchoolFor(c, async (scope) => {
      await requireHostelOn(scope)
      // A warden's own buildings, without the fees; school-wide readers get each room's category this year.
      return readLayout(scope, 'buildingIds' in list ? { buildingIds: list.buildingIds } : { withFees: true })
    })
    return c.json(layout)
  })

  r.post('/hostel/buildings', permission(EDIT), idempotent(), validate('json', buildingBody), async (c) => {
    const input = c.req.valid('json')
    return edit(c, 201, (scope, ec) => createBuilding(scope, ec, input))
  })

  r.patch(
    '/hostel/buildings/:id',
    permission(EDIT),
    idempotent(),
    validate('param', byId),
    validate('json', buildingPatchBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      return edit(c, 200, (scope, ec) => patchBuilding(scope, ec, id, input))
    },
  )

  r.put(
    '/hostel/buildings/:id/wardens',
    permission(EDIT),
    idempotent(),
    validate('param', byId),
    validate('json', wardensBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const { staffIds } = c.req.valid('json')
      return edit(c, 200, (scope, ec) => putWardens(scope, ec, id, staffIds))
    },
  )

  r.post(
    '/hostel/buildings/:id/floors',
    permission(EDIT),
    idempotent(),
    validate('param', byId),
    validate('json', floorBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      return edit(c, 201, (scope, ec) => createFloor(scope, ec, id, input))
    },
  )

  r.patch(
    '/hostel/floors/:id',
    permission(EDIT),
    idempotent(),
    validate('param', byId),
    validate('json', floorPatchBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      return edit(c, 200, (scope, ec) => patchFloor(scope, ec, id, input))
    },
  )

  r.post(
    '/hostel/floors/:id/quick-rooms',
    permission(EDIT),
    idempotent(),
    validate('param', byId),
    validate('json', quickRoomsBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      return edit(c, 201, (scope, ec) => quickRooms(scope, ec, id, input))
    },
  )

  r.post(
    '/hostel/floors/:id/rooms',
    permission(EDIT),
    idempotent(),
    validate('param', byId),
    validate('json', roomBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      return edit(c, 201, (scope, ec) => createRoom(scope, ec, id, input))
    },
  )

  r.patch(
    '/hostel/rooms/:id',
    permission(EDIT),
    idempotent(),
    validate('param', byId),
    validate('json', roomPatchBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      return edit(c, 200, (scope, ec) => patchRoom(scope, ec, id, input))
    },
  )

  r.patch(
    '/hostel/beds/:id',
    permission(EDIT),
    idempotent(),
    validate('param', byId),
    validate('json', bedPatchBody),
    async (c) => {
      const { id } = c.req.valid('param')
      const input = c.req.valid('json')
      return edit(c, 200, (scope, ec) => patchBed(scope, ec, id, input))
    },
  )

  return r
}
