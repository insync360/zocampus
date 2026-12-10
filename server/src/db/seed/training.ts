// Fake people for a training sandbox (Prompt 11; PRD PLAT-7): staff, students, guardians, their links and this year's
// enrolments, generated from the sandbox's sections only. It takes no people as input, on purpose: nothing about the
// real school's students, guardians or staff can reach a sandbox through here.
//
// The data is plainly not real, and can't reach anyone even if a guard failed:
//   - phones are +91 55555 xxxxx, which isn't an Indian mobile range: sign-in refuses them (normalizePhone) and no
//     SMS or WhatsApp provider would deliver to them;
//   - emails are @example.com (reserved for examples, RFC 2606);
//   - admission numbers start TRN-, employee ids TRN-S-.
// The sandbox is also always in test mode, so the gateway delivers only to its whitelist anyway.

export interface TrainingSection {
  id: string
  className: string
  name: string
}

export interface TrainingPeople {
  staff: {
    id: string
    employee_id: string
    name: string
    staff_type: 'teaching' | 'non_teaching'
    designation: string
    department: string
    phone: string
    email: string
    joining_date: string
  }[]
  students: {
    id: string
    admission_no: string
    first_name: string
    last_name: string
    dob: string
    gender: 'M' | 'F'
  }[]
  guardians: { id: string; name: string; phone: string; email: null; language: string; has_whatsapp: boolean }[]
  links: { student_id: string; guardian_id: string; relation: 'father' | 'mother'; is_primary: boolean }[]
  enrolments: { id: string; student_id: string; section_id: string; roll_no: number }[]
  class_teachers: { section_id: string; staff_id: string }[]
}

// Name lists of their own (not the synthetic schools' or the mock's), so a sandbox never looks like a copy.
const FIRST_BOYS = ['Aarav', 'Charan', 'Eshan', 'Gaurav', 'Imran', 'Kabir', 'Manoj', 'Omkar', 'Rohit', 'Tarun', 'Varun']
const FIRST_GIRLS = ['Bhavna', 'Deepa', 'Farah', 'Hema', 'Jaya', 'Lata', 'Nisha', 'Pooja', 'Sneha', 'Uma', 'Yamini']
const SURNAMES = ['Acharya', 'Bhandari', 'Chawla', 'Dutta', 'Gokhale', 'Hiremath', 'Jain', 'Kulkarni', 'Mathur', 'Naik']
const LANGUAGES = ['en', 'hi', 'kn', 'te']

/** At most this many students in a sandbox, whatever its number of sections. */
export const TRAINING_MAX_STUDENTS = 400
/** Students per section (fewer when the cap would be passed). */
export const TRAINING_STUDENTS_PER_SECTION = 8
/** Class teachers made: one per section, up to this many. */
const MAX_TEACHERS = 30

/** A phone outside every Indian mobile range: +91 55555 nnnnn. */
const fakePhone = (n: number) => `+9155555${String(n % 100_000).padStart(5, '0')}`
const employeeId = (id: string) => `TRN-S-${id.replace(/-/g, '').slice(-6).toUpperCase()}`

/** A date of birth fitting a class ("3" → about 8 years old in 2026; "LKG" → 4). */
function dobFor(className: string, i: number): string {
  const n = Number(className)
  const age = Number.isFinite(n) ? n + 5 : /ukg/i.test(className) ? 5 : /lkg/i.test(className) ? 4 : 3
  const year = 2026 - age - (i % 2)
  const month = String((i % 12) + 1).padStart(2, '0')
  const day = String((i % 27) + 1).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function buildTrainingPeople(input: {
  sections: readonly TrainingSection[]
  ids: () => string
  /** YYYY-MM-DD: the staff's joining date (the sandbox's year start). */
  joiningDate: string
  studentsPerSection?: number
}): TrainingPeople {
  const { ids } = input
  const perSection = Math.max(
    0,
    Math.min(
      input.studentsPerSection ?? TRAINING_STUDENTS_PER_SECTION,
      Math.floor(TRAINING_MAX_STUDENTS / Math.max(1, input.sections.length)),
    ),
  )
  let phone = 0
  const staffRow = (
    name: string,
    staffType: 'teaching' | 'non_teaching',
    designation: string,
    department: string,
  ): TrainingPeople['staff'][number] => {
    const id = ids()
    const n = phone++
    return {
      id,
      employee_id: employeeId(id),
      name,
      staff_type: staffType,
      designation,
      department,
      phone: fakePhone(n),
      email: `${name.toLowerCase().replace(/[^a-z]+/g, '.')}.${n}@example.com`,
      joining_date: input.joiningDate,
    }
  }
  const staff: TrainingPeople['staff'] = [
    staffRow('Training Principal', 'teaching', 'Principal', 'Academics'),
    staffRow('Training Office Admin', 'non_teaching', 'Office administrator', 'Administration'),
    staffRow('Training Accountant', 'non_teaching', 'Accountant', 'Accounts'),
  ]
  const class_teachers: TrainingPeople['class_teachers'] = []
  input.sections.slice(0, MAX_TEACHERS).forEach((section, i) => {
    const first = (i % 2 ? FIRST_GIRLS : FIRST_BOYS)[Math.floor(i / 2) % FIRST_BOYS.length]!
    const teacher = staffRow(`${first} ${SURNAMES[i % SURNAMES.length]}`, 'teaching', 'Teacher', 'Academics')
    staff.push(teacher)
    class_teachers.push({ section_id: section.id, staff_id: teacher.id })
  })

  const students: TrainingPeople['students'] = []
  const guardians: TrainingPeople['guardians'] = []
  const links: TrainingPeople['links'] = []
  const enrolments: TrainingPeople['enrolments'] = []
  let k = 0
  for (const section of input.sections) {
    for (let roll = 1; roll <= perSection; roll++, k++) {
      const girl = k % 2 === 1
      const first = (girl ? FIRST_GIRLS : FIRST_BOYS)[Math.floor(k / 2) % FIRST_BOYS.length]!
      const last = SURNAMES[Math.floor(k / 22) % SURNAMES.length]!
      const studentId = ids()
      students.push({
        id: studentId,
        admission_no: `TRN-${String(k + 1).padStart(4, '0')}`,
        first_name: first,
        last_name: last,
        dob: dobFor(section.className, k),
        gender: girl ? 'F' : 'M',
      })
      enrolments.push({ id: ids(), student_id: studentId, section_id: section.id, roll_no: roll })
      for (const relation of ['father', 'mother'] as const) {
        const guardianId = ids()
        const parentFirst =
          relation === 'father' ? FIRST_BOYS[(k + 3) % FIRST_BOYS.length]! : FIRST_GIRLS[(k + 5) % FIRST_GIRLS.length]!
        guardians.push({
          id: guardianId,
          name: `${parentFirst} ${last}`,
          phone: fakePhone(phone++),
          email: null,
          language: LANGUAGES[k % LANGUAGES.length]!,
          has_whatsapp: relation === 'father',
        })
        links.push({ student_id: studentId, guardian_id: guardianId, relation, is_primary: relation === 'father' })
      }
    }
  }
  return { staff, students, guardians, links, enrolments, class_teachers }
}
