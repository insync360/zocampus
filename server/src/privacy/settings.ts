// The school's own privacy settings (Prompt 35; PRD CMP-2): the grievance officer parents are shown in Help, and the
// school's target for answering a request. One row per school (privacy_settings), made on first save.
import { sql } from 'drizzle-orm'
import { DEFAULT_RESPONSE_TARGET_DAYS, type GrievanceOfficer, type PrivacySettings } from '@shared/privacy'
import type { SchoolScope } from '../db/school-scope'

type Row = {
  officer_name: string | null
  officer_email: string | null
  officer_phone: string | null
  response_target_days: number
}

const view = (row: Row | undefined): PrivacySettings => ({
  officer: row?.officer_name
    ? { name: row.officer_name, email: row.officer_email, phone: row.officer_phone }
    : null,
  responseTargetDays: row?.response_target_days ?? DEFAULT_RESPONSE_TARGET_DAYS,
})

export async function privacySettings({ tx }: SchoolScope): Promise<PrivacySettings> {
  const { rows } = await tx.execute<Row>(
    sql`SELECT officer_name, officer_email, officer_phone, response_target_days FROM privacy_settings`,
  )
  return view(rows[0])
}

export async function grievanceOfficer(scope: SchoolScope): Promise<GrievanceOfficer | null> {
  return (await privacySettings(scope)).officer
}

/** Saves the settings. Returns them as they were and as they are (for the audit entry). */
export async function savePrivacySettings(
  scope: SchoolScope,
  input: PrivacySettings,
  by: { userId: string; name: string },
): Promise<{ before: PrivacySettings; after: PrivacySettings }> {
  const before = await privacySettings(scope)
  const officer = input.officer
  await scope.tx.execute(sql`
    INSERT INTO privacy_settings (school_id, officer_name, officer_email, officer_phone, response_target_days,
                                  updated_by, updated_by_name)
    VALUES (${scope.schoolId}::uuid, ${officer?.name ?? null}, ${officer?.email ?? null}, ${officer?.phone ?? null},
            ${input.responseTargetDays}, ${by.userId}::uuid, ${by.name})
    ON CONFLICT (school_id) DO UPDATE
      SET officer_name = excluded.officer_name, officer_email = excluded.officer_email,
          officer_phone = excluded.officer_phone, response_target_days = excluded.response_target_days,
          updated_by = excluded.updated_by, updated_by_name = excluded.updated_by_name`)
  return { before, after: await privacySettings(scope) }
}
