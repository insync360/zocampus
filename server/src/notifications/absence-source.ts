// THE SEAM BETWEEN THE ABSENT ALERT AND ATTENDANCE (Prompt 15 / Prompt 13). The absent-alert job (./absent-alert.ts)
// needs one thing from attendance: for a submitted register, its date and the students marked absent in it. Prompt 13
// owns the registers (attendance_registers, attendance_marks), so the job reads them only through this interface.
// Everything else the alert needs (the students' names, their guardians, languages and accounts) is read from tables
// that already exist (students, student_guardians, guardians, users), not through the seam.
//
// Wired (Prompt 13 merged): src/attendance/absences.ts registerAbsenceSource reads attendance_registers and
// attendance_marks, createRuntime uses it, and the register submit and correction routes enqueue the job in their own
// transaction (enqueueRegisterAlert).
import type { SchoolScope } from '../db/school-scope'

export interface RegisterAbsences {
  /** The register's day, YYYY-MM-DD (IST). */
  date: string
  /** The students marked absent in it (students.id). */
  studentIds: string[]
}

export interface AbsenceSource {
  /**
   * The register's date and absent students, read inside `scope` (the job's school, under RLS). Null when there is no
   * such register at this school, or it isn't submitted: the job then sends nothing.
   */
  absentStudents(scope: SchoolScope, registerId: string): Promise<RegisterAbsences | null>
}

/** Tests and demos: registers held in memory, each for one school. */
export class MemoryAbsenceSource implements AbsenceSource {
  private readonly registers = new Map<string, { schoolId: string } & RegisterAbsences>()

  /** Records (or replaces) a submitted register's absences. */
  set(schoolId: string, registerId: string, absences: RegisterAbsences): void {
    this.registers.set(registerId, { schoolId, date: absences.date, studentIds: [...absences.studentIds] })
  }

  async absentStudents(scope: SchoolScope, registerId: string): Promise<RegisterAbsences | null> {
    const register = this.registers.get(registerId)
    // Another school's register is not there, as RLS would have it.
    if (!register || register.schoolId !== scope.schoolId) return null
    return { date: register.date, studentIds: [...register.studentIds] }
  }
}
