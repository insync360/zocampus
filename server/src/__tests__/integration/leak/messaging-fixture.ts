// A spend hold (migration 0016: messaging_spend_holds) for a leak-suite school. The gateway writes them as app_user
// inside withSchool while a paid dispatch is with the providers; the fixture writes one as the superuser, like ground
// truth, since the leak checks only need a row for both schools to try to reach.
import type pg from 'pg'
import { uuidv7 } from '../../../lib/uuid'

export async function loadMessagingFixture(admin: pg.Pool, schoolId: string): Promise<void> {
  await admin.query(
    `INSERT INTO messaging_spend_holds (id, school_id, amount_paise, created_at, expires_at)
     VALUES ($1, $2, 16, now(), now() + interval '1 hour')`,
    [uuidv7(), schoolId],
  )
}
