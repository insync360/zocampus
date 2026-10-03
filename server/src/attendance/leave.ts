// Approved student leave for a register's pre-fill (ATT-2). A seam: student leave requests (parent applies, class
// teacher approves) move to the API in Prompt 14 (ATT-5). Until then the API has no leave on file, so the default
// source answers none; the app adds the leave it still keeps on the mock store (the demo school's Kiara Agarwal),
// src/data/attendance/read.ts. Prompt 14 replaces `noApprovedLeave` with a query on its table, through this type.
import type { ApiRegisterLeave } from '@shared/attendance'
import type { SchoolScope } from '../db/school-scope'

/** Approved leave covering `date` for any of `studentIds` (API ids). */
export type ApprovedLeaveSource = (
  scope: SchoolScope,
  studentIds: readonly string[],
  date: string,
) => Promise<ApiRegisterLeave[]>

export const noApprovedLeave: ApprovedLeaveSource = async () => []
