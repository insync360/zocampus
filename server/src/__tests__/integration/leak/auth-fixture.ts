// Rows in the sign-in school tables (user_roles, staff_invites) for a leak-suite school, written the way the API
// writes them: users as app_user (a platform-level table), roles and invites inside withSchool.
import { randomBytes } from 'node:crypto'
import { userRoles, users, staffInvites } from '../../../db/auth-schema'
import { staff } from '../../../db/core-schema'
import type { Database } from '../../../db/pool'
import { withSchool } from '../../../db/school-scope'
import { uuidv7 } from '../../../lib/uuid'

export async function loadAuthFixture(app: Database, schoolId: string, key: string): Promise<{ userId: string }> {
  const now = new Date()
  const userId = uuidv7()
  await app.insert(users).values({ id: userId, name: `Leak ${key}`, email: `${key}@leak.example` })
  await withSchool(app, schoolId, async ({ tx }) => {
    await tx.insert(userRoles).values([
      { id: uuidv7(), schoolId, userId, role: 'admin', scope: 'school' },
      { id: uuidv7(), schoolId, userId, role: 'teacher', scope: 'own_sections' },
    ])
    const [person] = await tx.select({ id: staff.id }).from(staff).limit(1)
    await tx.insert(staffInvites).values({
      id: uuidv7(),
      schoolId,
      staffId: person!.id,
      roles: ['teacher'],
      channel: 'email',
      sentToHash: randomBytes(32).toString('hex'),
      tokenHash: randomBytes(32),
      createdBy: userId,
      createdAt: now,
      expiresAt: new Date(now.getTime() + 7 * 24 * 3600 * 1000),
    })
  })
  return { userId }
}
