// The parent's hostel line (Hostel, Task 12; spec "Night roll call", the parent app line): where the parent's own
// child sleeps now, "Hostel: Boys Block A, room 104, bed B", and nothing else of the hostel (no other boarder, no
// roll call). Parents only (hostel.child.view, own children: another child is 403), and the school's Hostel switch on
// (409 module_unavailable).
//
//   GET /hostel/children/:studentId   hostel.child.view   { hostel: { buildingName, roomNumber, bedLabel } | null }
import { Hono } from 'hono'
import { z } from 'zod'
import type { ApiHostelChildLine } from '@shared/hostel-rollcall'
import { requireHostelOn } from '../hostel/gate'
import { hostelLineOf } from '../hostel/rollcall-office'
import { authorize, permission, withSchoolFor } from '../http/permission'
import type { AppEnv } from '../http/types'
import { validate } from '../http/validate'

const ACTION = 'hostel.child.view'

export function hostelChildRoutes() {
  const r = new Hono<AppEnv>()

  r.get(
    '/hostel/children/:studentId',
    permission(ACTION),
    validate('param', z.object({ studentId: z.uuid() })),
    async (c) => {
      const { studentId } = c.req.valid('param')
      // Their own child, or 403 (before anything is read).
      await authorize(c, ACTION, { studentId })
      const body = await withSchoolFor(c, async (scope): Promise<ApiHostelChildLine> => {
        await requireHostelOn(scope)
        return hostelLineOf(scope, studentId)
      })
      return c.json(body)
    },
  )

  return r
}
