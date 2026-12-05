// App push devices (native app Phase 0, lane 0c; migration 0041): the app's counterpart of the web push subscriptions
// in store.ts. One row per installed app that allowed notifications, holding its FCM registration token and the person
// and session it registered in. Reached by routes/push-devices.ts, and by the app's sign-out (deletePushDevicesOfSession).
import { sql } from 'drizzle-orm'
import type { SchoolScope } from '../db/school-scope'
import { uuidv7 } from '../lib/uuid'

export type DevicePlatform = 'android' | 'ios'
export type DeviceVariant = 'staging' | 'production'

/** An app install's newest devices a person keeps: a new one past this many replaces their oldest. */
export const MAX_APP_DEVICES_PER_PERSON = 10

/**
 * Saves this install for the person and their current session. The token names one install, so registering it again
 * at this school (the next sign-in, or another person on the same phone) moves the row to the new person and session.
 * Another school's row for the same token is never seen or touched (row-level security): each school has its own.
 * Run without an actor (the takeover updates another person's row).
 */
export async function saveDevice(
  { tx, schoolId }: SchoolScope,
  input: {
    userId: string
    sessionId: string
    fcmToken: string
    platform: DevicePlatform
    variant: DeviceVariant
  },
  now: Date,
): Promise<void> {
  const at = now.toISOString()
  await tx.execute(sql`
    INSERT INTO push_devices (id, school_id, user_id, session_id, fcm_token, platform, variant, created_at, updated_at)
    VALUES (${uuidv7(now.getTime())}, ${schoolId}, ${input.userId}, ${input.sessionId}, ${input.fcmToken},
            ${input.platform}, ${input.variant}, ${at}::timestamptz, ${at}::timestamptz)
    ON CONFLICT (school_id, fcm_token) DO UPDATE
       SET user_id = excluded.user_id, session_id = excluded.session_id, platform = excluded.platform,
           variant = excluded.variant, updated_at = excluded.updated_at`)
  // Keep the person's newest installs only: every push fans out to all of them.
  await tx.execute(sql`
    DELETE FROM push_devices
     WHERE user_id = ${input.userId}
       AND id NOT IN (SELECT id FROM push_devices WHERE user_id = ${input.userId}
                       ORDER BY updated_at DESC, id DESC LIMIT ${MAX_APP_DEVICES_PER_PERSON})`)
}

/** Removes this token's device, only if it is the person's own (and at this school). */
export async function removeDevice({ tx }: SchoolScope, userId: string, fcmToken: string): Promise<number> {
  const result = await tx.execute(sql`DELETE FROM push_devices WHERE user_id = ${userId} AND fcm_token = ${fcmToken}`)
  return result.rowCount ?? 0
}

/** Removes every device registered in a session (the app's sign-out). */
export async function deletePushDevicesOfSession({ tx }: SchoolScope, sessionId: string): Promise<number> {
  const result = await tx.execute(sql`DELETE FROM push_devices WHERE session_id = ${sessionId}`)
  return result.rowCount ?? 0
}
