// The student file (Prompt 9): office notes and incidents, and the health record. Documents are in documents.ts.
import { desc, eq, sql } from 'drizzle-orm'
import type { ApiStudentHealth, ApiStudentNote, HealthMeasurement, NoteCategoryName, NoteKind } from '@shared/people'
import { studentHealth, studentNotes } from '../db/people-schema'
import type { SchoolScope } from '../db/school-scope'
import type { Clock } from '../lib/clock'
import { uuidv7 } from '../lib/uuid'

type NoteRow = typeof studentNotes.$inferSelect

const toNote = (n: NoteRow): ApiStudentNote => ({
  id: n.id,
  studentId: n.studentId,
  date: n.noteDate,
  kind: n.kind,
  category: n.category,
  text: n.body,
  by: n.byName,
  createdAt: n.createdAt.toISOString(),
})

/** A student's notes, newest first. */
export async function listNotes({ tx }: SchoolScope, studentId: string): Promise<ApiStudentNote[]> {
  const rows = await tx
    .select()
    .from(studentNotes)
    .where(eq(studentNotes.studentId, studentId))
    .orderBy(desc(studentNotes.noteDate), desc(studentNotes.createdAt), desc(studentNotes.id))
  return rows.map(toNote)
}

export async function addNote(
  { tx, schoolId }: SchoolScope,
  clock: Clock,
  input: {
    studentId: string
    kind: NoteKind
    category: NoteCategoryName
    text: string
    date: string
    userId: string
    byName: string
  },
): Promise<ApiStudentNote> {
  const [row] = await tx
    .insert(studentNotes)
    .values({
      id: uuidv7(clock.now().getTime()),
      schoolId,
      studentId: input.studentId,
      noteDate: input.date,
      kind: input.kind,
      category: input.category,
      body: input.text,
      createdBy: input.userId,
      byName: input.byName,
    })
    .returning()
  return toNote(row!)
}

/** The health record as the API shows it; blank (updatedAt null) until someone records it. */
export async function getHealth({ tx }: SchoolScope, studentId: string): Promise<Required<ApiStudentHealth>> {
  const [row] = await tx.select().from(studentHealth).where(eq(studentHealth.studentId, studentId))
  return {
    studentId,
    bloodGroup: row?.bloodGroup ?? '',
    allergies: row?.allergies ?? '',
    measurements: row?.measurements ?? [],
    emergencyContact: {
      name: row?.emergencyName ?? '',
      relation: row?.emergencyRelation ?? '',
      phone: row?.emergencyPhone ?? '',
    },
    updatedAt: row ? row.updatedAt.toISOString() : null,
  }
}

export interface HealthChanges {
  bloodGroup?: string
  allergies?: string
  measurements?: HealthMeasurement[]
  /** `phone` undefined keeps the stored number; null clears it. */
  emergencyContact?: { name: string; relation: string; phone?: string | null }
}

/** Creates or updates the record with the given parts. */
export async function saveHealth({ tx, schoolId }: SchoolScope, studentId: string, changes: HealthChanges) {
  const values = {
    ...(changes.bloodGroup !== undefined ? { bloodGroup: changes.bloodGroup } : {}),
    ...(changes.allergies !== undefined ? { allergies: changes.allergies } : {}),
    ...(changes.measurements !== undefined ? { measurements: changes.measurements } : {}),
    ...(changes.emergencyContact
      ? {
          emergencyName: changes.emergencyContact.name || null,
          emergencyRelation: changes.emergencyContact.relation || null,
          ...(changes.emergencyContact.phone !== undefined ? { emergencyPhone: changes.emergencyContact.phone } : {}),
        }
      : {}),
  }
  await tx
    .insert(studentHealth)
    .values({ schoolId, studentId, ...values })
    .onConflictDoUpdate({
      target: [studentHealth.schoolId, studentHealth.studentId],
      // A no-op update still bumps updated_at (the trigger); harmless.
      set: Object.keys(values).length ? values : { studentId: sql`excluded.student_id` },
    })
}
