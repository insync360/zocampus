// The shape of a seed file (server/db/seed/*.json, and the synthetic schools built in synthetic.ts). Records refer
// to each other by `key` (the mock's string ids, such as "stu-rahul"); the loader turns keys into stable UUIDs.
// Amounts are in rupees here, as in the mock; the loader stores paise.
import { z } from 'zod'
import { FEE_FREQUENCIES, FEE_HEAD_CATEGORIES } from '@shared/fee-ledger'
import { EXAM_STATUSES, PAPER_STATUSES } from '@shared/exams'

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD')
const hhmm = z.string().regex(/^\d{2}:\d{2}$/, 'must be HH:mm')
const key = z.string().min(1).max(80)
/** An IST wall-clock time, "YYYY-MM-DDTHH:mm". */
const istLocal = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
/** A payroll month, "2026-09". */
const payrollMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)
const payCode = z.string().regex(/^[a-z][a-z0-9_]{0,23}$/)
const yearLabel = z.string().regex(/^\d{4}-\d{2}$/)
/** Whole rupees or rupees and paise, positive. */
const rupees = z
  .number()
  .positive()
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'at most two decimals')

export const seedDataSchema = z.object({
  school: z.object({
    key,
    name: z.string().min(1),
    subdomain: z.string().regex(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/),
    lifecycleState: z.enum(['draft', 'setup', 'uat', 'handover', 'live', 'suspended', 'offboarded']),
    board: z.string().min(1),
    address: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    gstin: z.string().optional(),
    // The platform's columns (migration 0006). isDemo marks the one demo school (Aarambh: ./demo.ts sets it).
    isDemo: z.boolean().optional(),
    plan: z.enum(['monthly', 'annual']).optional(),
    monthlyPricePaise: z.number().int().nonnegative().optional(),
    /** A school seeded live: when it went live (set on insert only; afterwards only transition_school sets it). */
    goLiveOn: isoDate.optional(),
  }),
  academicYears: z
    .array(
      z.object({ label: z.string().regex(/^\d{4}-\d{2}$/), startsOn: isoDate, endsOn: isoDate, current: z.boolean() }),
    )
    .min(1),
  bellSchedule: z.array(z.object({ period: z.number().int().min(1), startTime: hhmm, endTime: hhmm })),
  subjects: z.array(
    z.object({ key, name: z.string().min(1), code: z.string().min(1), shortName: z.string().optional() }),
  ),
  sections: z.array(
    z.object({
      key,
      className: z.string().min(1),
      sectionName: z.string().min(1),
      room: z.string().optional(),
      classTeacherKey: key.optional(),
    }),
  ),
  staff: z.array(
    z.object({
      key,
      employeeId: z.string().min(1),
      name: z.string().min(1),
      type: z.enum(['teaching', 'non-teaching']),
      department: z.string().optional(),
      designation: z.string().optional(),
      joiningDate: isoDate,
      basicPay: z.number().int().nonnegative().optional(), // rupees a month
      phone: z.string().optional(),
      email: z.string().optional(),
      qualification: z.string().optional(),
      employmentType: z.enum(['Permanent', 'Probation', 'Contract']),
      status: z.enum(['Active', 'On probation', 'Notice period']),
      lastDay: isoDate.optional(),
      reportingToKey: key.optional(),
    }),
  ),
  staffDocuments: z.array(
    z.object({
      key,
      staffKey: key,
      name: z.string().min(1),
      fileName: z.string().min(1),
      uploadedOn: isoDate.optional(),
      masked: z.string().optional(),
    }),
  ),
  students: z.array(
    z.object({
      key,
      admissionNo: z.string().min(1),
      firstName: z.string().min(1),
      lastName: z.string().optional(),
      sectionKey: key,
      rollNo: z.number().int().positive(),
      dob: isoDate,
      gender: z.enum(['M', 'F']),
      house: z.string().optional(),
      apaarId: z.string().optional(),
    }),
  ),
  guardians: z.array(
    z.object({
      key,
      name: z.string().min(1),
      relation: z.enum(['father', 'mother', 'guardian']),
      phone: z.string().min(1),
      email: z.string().optional(),
      language: z.string().regex(/^[a-z]{2}$/),
      hasWhatsApp: z.boolean(),
    }),
  ),
  studentGuardians: z.array(z.object({ studentKey: key, guardianKey: key })),
  // The student file (Prompt 9): office notes, health records and documents. Optional, so older files still load.
  studentNotes: z
    .array(
      z.object({
        key,
        studentKey: key,
        date: isoDate,
        kind: z.enum(['remark', 'incident']),
        category: z.enum(['Academic', 'Behaviour', 'Sports', 'Health', 'Achievement', 'Discipline', 'Safety']),
        text: z.string().min(1),
        by: z.string().min(1),
      }),
    )
    .default([]),
  studentHealth: z
    .array(
      z.object({
        studentKey: key,
        bloodGroup: z.string(),
        allergies: z.string(),
        measurements: z.array(
          z.object({ term: z.string(), heightCm: z.number().nullable(), weightKg: z.number().nullable() }),
        ),
        emergencyContact: z.object({ name: z.string(), relation: z.string(), phone: z.string() }),
      }),
    )
    .default([]),
  studentDocuments: z
    .array(
      z.object({
        key,
        studentKey: key,
        name: z.string().min(1),
        fileName: z.string().min(1),
        uploadedOn: isoDate.optional(),
        masked: z.string().optional(),
      }),
    )
    .default([]),
  // Submitted attendance registers (Prompt 13): the morning register (no period) or a period's, with who marked it
  // and when (IST). `marks` lists only the students who weren't present; everyone else in the section was.
  attendanceRegisters: z
    .array(
      z.object({
        sectionKey: key,
        date: isoDate,
        period: z.number().int().min(1).max(20).optional(),
        markedAt: hhmm,
        markedByKey: key,
        marks: z.record(key, z.enum(['absent', 'late', 'halfday', 'leave'])),
      }),
    )
    .default([]),
  // Prompt 14. Head counts of sections still on paper (no students on ZoCampus), by a staff member or a teacher known
  // only by name.
  sectionHeadcounts: z
    .array(
      z.object({
        sectionKey: key,
        date: isoDate,
        present: z.number().int().min(0),
        total: z.number().int().min(1),
        markedAt: hhmm,
        markedByKey: key.optional(),
        markedByName: z.string().min(1),
      }),
    )
    .default([]),
  // Corrections to the registers above, by a staff member (no account), with the students they changed.
  attendanceCorrections: z
    .array(
      z.object({
        key,
        sectionKey: key,
        date: isoDate,
        period: z.number().int().min(1).max(20).optional(),
        reason: z.string().min(1).max(200),
        at: hhmm,
        byKey: key,
        changes: z
          .array(
            z.object({
              studentKey: key,
              // before/after, not from/to (see studentLeaves).
              before: z.enum(['present', 'absent', 'late', 'halfday', 'leave']),
              after: z.enum(['present', 'absent', 'late', 'halfday', 'leave']),
            }),
          )
          .min(1),
      }),
    )
    .default([]),
  // Parents' leave requests; a decided one was decided by the student's class teacher.
  studentLeaves: z
    .array(
      z.object({
        key,
        studentKey: key,
        // Not from/to: the seed is bundled into dist/seed.js, where a quoted from-key followed by a string reads as an import.
        firstDay: isoDate,
        lastDay: isoDate,
        reason: z.string().min(1).max(60),
        note: z.string().min(1).max(500).optional(),
        status: z.enum(['pending', 'approved', 'declined']),
        appliedOn: isoDate,
        guardianKey: key,
      }),
    )
    .default([]),
  // Staff days: check-ins from the app or a device.
  staffAttendance: z
    .array(
      z.object({
        staffKey: key,
        date: isoDate,
        status: z.enum(['present', 'late', 'halfday', 'absent', 'leave']),
        checkIn: hhmm.optional(),
        checkOut: hhmm.optional(),
        source: z.enum(['app', 'device']),
      }),
    )
    .default([]),
  // The timetable (Prompt 12): this year's weekly lessons and who teaches each subject in each section. Optional, so
  // older files still load; a school without them has no timetable.
  timetableSlots: z
    .array(
      z.object({
        sectionKey: key,
        day: z.number().int().min(1).max(6),
        period: z.number().int().min(1).max(12),
        subjectKey: key,
        teacherKey: key,
        room: z.string().min(1).max(60).optional(),
      }),
    )
    .default([]),
  subjectTeachers: z.array(z.object({ sectionKey: key, subjectKey: key, teacherKey: key })).default([]),
  // Communication (Prompt 22). The school's message templates (key: the template's id, "tpl-ptm-invite"), its holiday
  // list (HR's: the one list the calendar and attendance read), the calendar's own events, and the circulars sent
  // before, each with its recipients in the sample sections (read or not) and the rest of the school as totals.
  messageTemplates: z
    .array(
      z.object({
        key: z.string().regex(/^[a-z0-9-]{1,40}$/),
        name: z.string().min(1).max(80),
        use: z.string().max(200),
        title: z.string().min(1).max(120),
        variables: z.array(z.string().regex(/^\w{1,40}$/)).max(20),
        bodies: z.object({
          en: z.string().min(1),
          hi: z.string().min(1),
          kn: z.string().min(1),
          te: z.string().min(1),
        }),
      }),
    )
    .default([]),
  holidays: z
    .array(
      z.object({
        key,
        date: isoDate,
        endDate: isoDate.optional(),
        name: z.string().min(1).max(100),
        kind: z.enum(['national', 'state', 'festival', 'school']),
      }),
    )
    .default([]),
  calendarEvents: z
    .array(
      z.object({
        key,
        title: z.string().min(1).max(120),
        date: isoDate,
        endDate: isoDate.optional(),
        type: z.enum(['exam', 'ptm', 'event', 'fee_due']),
        audience: z.string().min(1).max(60),
      }),
    )
    .default([]),
  circulars: z
    .array(
      z.object({
        key,
        title: z.string().min(1).max(120),
        body: z.string().min(1).max(4000),
        audienceKind: z.enum(['all_parents', 'all_staff', 'class', 'section', 'class_range', 'route']),
        audienceValue: z.string().min(1).max(60).optional(),
        audienceLabel: z.string().min(1).max(120),
        channels: z.array(z.enum(['push', 'whatsapp', 'sms'])).min(1),
        // IST, "YYYY-MM-DDTHH:mm".
        sentAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
        sentBy: z.string().min(1).max(200),
        attachmentName: z.string().min(1).max(200).optional(),
        templateKey: z.string().optional(),
        templateVars: z.record(z.string(), z.string()).default({}),
        // One line per recipient, to keep the file small: "<g:guardian key or s:staff key>|<child keys, comma-separated>|
        // <app|whatsapp|sms>|<1 read, 0 not>", e.g. "g:gdn-suresh|stu-rahul,stu-ananya|whatsapp|0". Staff have no
        // children.
        recipients: z.array(
          z
            .string()
            .regex(/^[gs]:[\w-]{1,80}\|[\w,-]*\|(app|whatsapp|sms)\|[01]$/)
            .transform((line) => {
              const [who = '', kids = '', channel = 'app', read = '0'] = line.split('|')
              return {
                guardianKey: who.startsWith('g:') ? who.slice(2) : undefined,
                staffKey: who.startsWith('s:') ? who.slice(2) : undefined,
                studentKeys: kids ? kids.split(',') : [],
                channel: channel as 'app' | 'whatsapp' | 'sms',
                read: read === '1',
              }
            }),
        ),
        extraRecipients: z.number().int().min(0).default(0),
        extraDelivered: z.number().int().min(0).default(0),
        extraRead: z.number().int().min(0).default(0),
      }),
    )
    .default([]),
  // Homework and syllabus (Prompt 24). Optional, so older files still load. Homework as the mock posted it (IST,
  // "YYYY-MM-DDTHH:mm"), with the students whose parents have opened it (the student's first guardian is recorded as
  // the reader), and the parents' Done ticks. Syllabus plans with their chapters in order; a plan with `tracked` has no
  // chapter plan on ZoCampus, only the figures the teacher last reported (the demo's other classes).
  homework: z
    .array(
      z.object({
        key,
        sectionKey: key,
        subjectKey: key,
        teacherKey: key,
        title: z.string().min(1).max(120),
        description: z.string().max(2000),
        dueDate: isoDate,
        postedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/),
        attachmentName: z.string().min(1).max(200).optional(),
        seenBy: z.array(key).default([]),
      }),
    )
    .default([]),
  homeworkDone: z.array(z.object({ homeworkKey: key, studentKey: key })).default([]),
  syllabusPlans: z
    .array(
      z.object({
        key,
        sectionKey: key,
        subjectKey: key,
        teacherKey: key,
        lastUpdated: isoDate.optional(),
        tracked: z
          .object({ expectedPct: z.number().int().min(0).max(100), actualPct: z.number().int().min(0).max(100) })
          .optional(),
        chapters: z
          .array(
            z.object({
              key,
              title: z.string().min(1).max(120),
              targetStart: isoDate,
              targetEnd: isoDate,
              progressPct: z.number().int().min(0).max(100),
              actualEnd: isoDate.optional(),
              note: z.string().min(1).max(500).optional(),
            }),
          )
          .default([]),
      }),
    )
    .default([]),
  // Messages, queries and PTMs (Prompt 23). Times are IST, "YYYY-MM-DDTHH:mm". A thread is a child and a teacher; its
  // messages name their author (a guardian or a staff key). A query keeps its number (Q-1021 → 1021) and the team it is
  // with. A PTM is one of the calendar events (eventKey) with its times, teachers, classes and the slots other families
  // booked before the school was on ZoCampus.
  messageThreads: z
    .array(
      z.object({
        key,
        studentKey: key,
        staffKey: key,
        guardianKey: key,
        messages: z
          .array(
            z.object({
              key,
              sender: z.enum(['parent', 'staff']),
              authorKey: key,
              text: z.string().min(1).max(2000),
              at: istLocal,
            }),
          )
          .min(1),
      }),
    )
    .default([]),
  parentQueries: z
    .array(
      z.object({
        number: z.number().int().min(1),
        studentKey: key,
        guardianKey: key,
        category: z.enum(['Fees', 'Transport', 'Academics', 'Other']),
        status: z.enum(['open', 'in_progress', 'resolved']),
        assigneeKey: key.optional(),
        raisedAt: istLocal,
        updatedAt: istLocal,
        messages: z
          .array(
            z.object({
              key,
              sender: z.enum(['parent', 'school']),
              author: z.string().min(1).max(200),
              text: z.string().min(1).max(2000),
              at: istLocal,
            }),
          )
          .min(1),
      }),
    )
    .default([]),
  ptms: z
    .array(
      z.object({
        eventKey: key,
        start: hhmm,
        end: hhmm,
        slotMinutes: z.union([z.literal(10), z.literal(15), z.literal(20)]),
        teacherKeys: z.array(key).min(1),
        sectionKeys: z.array(key).min(1),
        invitedAt: istLocal.optional(),
        bookings: z.array(z.object({ staffKey: key, time: hhmm, studentKey: key, guardianKey: key })),
      }),
    )
    .default([]),
  // Exams and marks (Prompt 25). Optional, so older files still load. Each exam with its status (and the day results
  // went out, for a published one) and its papers (section × subject), each paper with its status and the marks entered
  // (a number, or absent; a student with neither has no mark yet). A submitted paper may name who submitted it and when
  // (Prompt 26); a published exam's papers are published with it.
  exams: z
    .array(
      z.object({
        key,
        name: z.string().min(1).max(80),
        term: z.string().min(1).max(40),
        status: z.enum(EXAM_STATUSES),
        publishedOn: isoDate.optional(),
        papers: z.array(
          z.object({
            sectionKey: key,
            subjectKey: key,
            maxMarks: z.number().int().min(1).max(200),
            date: isoDate,
            status: z.enum(PAPER_STATUSES).default('draft'),
            submittedByKey: key.optional(),
            submittedAt: istLocal.optional(),
            marks: z
              .array(
                z.object({
                  studentKey: key,
                  marks: z
                    .number()
                    .min(0)
                    .refine((v) => Number.isInteger(v * 2), 'whole or half marks')
                    .nullable(),
                  absent: z.boolean(),
                }),
              )
              .default([]),
          }),
        ),
      }),
    )
    .default([]),
  // Report cards (Prompt 26). The class teacher's term remark and co-scholastic grades (one per area of
  // shared/report-cards.ts CO_SCHOLASTIC_AREAS, in order) for a student, used on the card of every seeded exam.
  reportCardNotes: z
    .array(
      z.object({
        studentKey: key,
        remark: z.string().max(400),
        coScholastic: z.array(z.enum(['A', 'B', 'C'])).max(8),
      }),
    )
    .default([]),
  // Fees (Prompt 16). Optional, so older files still load; a school without them has no fee setup. Amounts in rupees.
  fees: z
    .object({
      /** The day the year's accounts were raised (their charges' date). */
      accountsRaisedOn: isoDate,
      /** Each class's structure, per year (this year's and last year's, for "Copy from previous year"). */
      structures: z.array(
        z.object({
          year: yearLabel,
          className: z.string().min(1),
          heads: z
            .array(
              z.object({
                name: z.string().min(1).max(40),
                category: z.enum(FEE_HEAD_CATEGORIES),
                amount: rupees,
                frequency: z.enum(FEE_FREQUENCIES),
              }),
            )
            .min(1),
          instalments: z.array(z.object({ name: z.string().min(1).max(40), dueDate: isoDate })).min(1),
        }),
      ),
      /** This year's route fees, and who rides which route. */
      routeFees: z.array(z.object({ key, name: z.string().min(1), area: z.string().optional(), amount: rupees })),
      studentRoutes: z.array(z.object({ studentKey: key, routeKey: key })),
      oneTimeHeads: z.array(
        z.object({ name: z.string().min(1).max(40), amount: rupees, refundable: z.boolean(), note: z.string() }),
      ),
      concessionRules: z.array(
        z.object({
          key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
          name: z.string().min(1),
          kind: z.enum(['percent', 'fixed', 'discretionary']),
          /** Percent for percent rules, rupees for fixed ones. */
          value: z.number().nonnegative(),
          appliesTo: z.enum(['tuition', 'all']),
          cap: rupees.optional(),
          eligibility: z.string().min(1),
          approver: z.enum(['accountant', 'principal', 'admin']),
          active: z.boolean(),
          automatic: z.enum(['sibling']).optional(),
        }),
      ),
      /** Concessions approved when the year opened (the sibling rule is applied by account generation itself). */
      approvedConcessions: z.array(z.object({ studentKey: key, ruleKey: z.string().min(1), amount: rupees })),
      /**
       * Concession requests waiting for approval (Prompt 18: the mock's three, Staff ward, Merit and Management
       * ₹8,000). Optional, so older files still load.
       */
      concessionRequests: z
        .array(
          z.object({
            key,
            studentKey: key,
            ruleKey: z.string().min(1),
            amount: rupees,
            reason: z.string().min(5).max(500),
            requestedByName: z.string().min(1).max(200),
            requestedOn: isoDate,
          }),
        )
        .default([]),
      /** The school's late-fee rule (Prompt 18). Optional: a school without one charges no late fees. */
      lateFeeRule: z
        .object({
          kind: z.enum(['fixed', 'percent']),
          /** fixed: rupees per period; percent: percent per period. */
          value: z.number().positive(),
          per: z.enum(['day', 'week']),
          graceDays: z.number().int().min(0).max(365),
          cap: rupees.optional(),
          active: z.boolean(),
          effectiveFrom: isoDate,
        })
        .optional(),
      /**
       * Payments made before ZoCampus (the demo's history), loaded as ledger entries of type imported_payment:
       * never as receipts, which only the counter numbers (Prompt 17).
       */
      /**
       * The receipt series the school's records left off at (Prompt 17): the counter's next receipt in that financial
       * year is `lastNumber + 1` (the demo's mock numbered its payments AY26-0001 to AY26-0335, so its counter goes on
       * from AY26-0336). Optional: a school without it starts its series at 1.
       */
      receiptSeries: z
        .object({ financialYear: yearLabel, lastNumber: z.number().int().min(0).max(9_999_999) })
        .optional(),
      priorPayments: z.array(
        z.object({
          key,
          studentKey: key,
          date: isoDate,
          amount: rupees,
          mode: z.enum(['upi', 'card', 'netbanking', 'cash', 'cheque', 'dd']),
          instalment: z.string().min(1).max(40),
        }),
      ),
    })
    .optional(),
  // Staff leave and claims (Prompt 28). The school's leave types (half days: a full day is 2); each person's days left
  // today per type (the loader turns them into ledger entries: the year's grant, the seeded approved requests' debits
  // and one "taken before ZoCampus" adjustment); leave requests (keys such as "lv-1"; a decided one names who
  // decided); reimbursement claims by their number ("CLM-0036" is 36), in rupees.
  leaveTypes: z
    .array(
      z.object({
        code: z.string().regex(/^[A-Z]{2,5}$/),
        name: z.string().min(1).max(60),
        paid: z.boolean(),
        quotaHalfDays: z.number().int().min(1).max(730).optional(),
        carryForwardMaxHalfDays: z.number().int().min(0).max(730),
        sortOrder: z.number().int().min(0).max(99),
      }),
    )
    .default([]),
  staffLeaveBalances: z
    .array(z.object({ staffKey: key, typeCode: z.string(), leftHalfDays: z.number().int().min(0).max(730) }))
    .default([]),
  staffLeaveRequests: z
    .array(
      z.object({
        key,
        staffKey: key,
        typeCode: z.string(),
        // Not from/to: see studentLeaves.
        firstDay: isoDate,
        lastDay: isoDate,
        halfDay: z.boolean().optional(),
        reason: z.string().min(1).max(500),
        status: z.enum(['pending', 'approved', 'rejected']),
        appliedOn: isoDate,
        decidedByKey: key.optional(),
      }),
    )
    .default([]),
  staffClaims: z
    .array(
      z.object({
        number: z.number().int().min(1).max(999_999),
        staffKey: key,
        type: z.enum(['travel', 'other']),
        amount: rupees,
        expenseDate: isoDate,
        description: z.string().min(1).max(300),
        receiptName: z.string().min(1).max(120).optional(),
        status: z.enum(['submitted', 'approved', 'rejected', 'paid']),
        submittedOn: isoDate,
        note: z.string().min(1).max(200).optional(),
        decidedByKey: key.optional(),
        payout: z.enum(['payroll', 'separate']).optional(),
        payrollMonth: z
          .string()
          .regex(/^\d{4}-\d{2}$/)
          .optional(),
        paidOn: isoDate.optional(),
        paidByKey: key.optional(),
      }),
    )
    .default([]),
  // Payroll (Prompt 29). Each person's salary structure (a template of shared/payroll.ts DEFAULT_SALARY_TEMPLATES, the
  // basic pay and monthly TDS in rupees, in force from a month); salary bank accounts (made-up numbers: the loader
  // seals them); loans being repaid from pay; and the months paid before ZoCampus, as their payslips were.
  salaryStructures: z
    .array(
      z.object({
        staffKey: key,
        templateKey: z
          .string()
          .regex(/^[a-z][a-z0-9_-]{0,23}$/)
          .optional(),
        effectiveMonth: payrollMonth,
        basicPay: z.number().int().nonnegative(),
        tdsMonthly: z.number().int().nonnegative().optional(),
      }),
    )
    .default([]),
  staffBankAccounts: z
    .array(
      z.object({
        staffKey: key,
        holderName: z.string().min(1).max(120),
        bankName: z.string().min(1).max(80),
        ifsc: z.string().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/),
        accountNumber: z.string().regex(/^[0-9]{9,18}$/),
      }),
    )
    .default([]),
  staffLoans: z
    .array(
      z.object({
        key,
        staffKey: key,
        kind: z.enum(['advance', 'loan']),
        description: z.string().min(1).max(120),
        principal: rupees,
        instalment: rupees,
        startMonth: payrollMonth,
        createdOn: isoDate,
        createdByKey: key.optional(),
      }),
    )
    .default([]),
  // Prompt 30: made-up identifiers (sealed by the loader, like the bank accounts), the school's registrations and
  // its own dated statutory rules.
  staffStatutoryIds: z
    .array(
      z.object({
        staffKey: key,
        pan: z
          .string()
          .regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/)
          .optional(),
        uan: z
          .string()
          .regex(/^[0-9]{12}$/)
          .optional(),
        esiIp: z
          .string()
          .regex(/^[0-9]{10}$/)
          .optional(),
      }),
    )
    .default([]),
  statutory: z
    .object({
      tan: z
        .string()
        .regex(/^[A-Z]{4}[0-9]{5}[A-Z]$/)
        .optional(),
      ptRegistration: z
        .string()
        .regex(/^[A-Z0-9/-]{5,25}$/)
        .optional(),
      rules: z
        .array(
          z.object({
            kind: z.enum(['epf', 'esi', 'pt']),
            effectiveMonth: payrollMonth,
            rule: z.record(z.string(), z.unknown()),
            note: z.string().min(1).max(300).optional(),
          }),
        )
        .default([]),
    })
    .optional(),
  payrollHistory: z
    .array(
      z.object({
        month: payrollMonth,
        lockedOn: isoDate,
        payslipsOn: isoDate,
        paidOn: isoDate,
        lockedByKey: key.optional(),
        payslips: z.array(
          z.object({
            staffKey: key,
            earnings: z.array(z.object({ code: payCode, name: z.string().min(1).max(120), amount: rupees })),
            deductions: z.array(z.object({ code: payCode, name: z.string().min(1).max(120), amount: rupees })),
          }),
        ),
      }),
    )
    .default([]),
  // Privacy (Prompt 35). Seed schools only: `consent.mode: 'granted'` writes an "agreed" answer for every guardian and
  // optional use, except the guardians named in `unanswered` (the app asks them at sign-in); `officer` is the
  // grievance officer parents see in Help. A file without it loads no answers and no officer.
  privacy: z
    .object({
      consent: z
        .object({ mode: z.enum(['none', 'granted']).default('none'), unanswered: z.array(key).default([]) })
        .default({ mode: 'none', unanswered: [] }),
      officer: z
        .object({
          name: z.string().min(1).max(120),
          email: z.string().max(254).optional(),
          phone: z
            .string()
            .regex(/^\+[1-9][0-9]{7,14}$/)
            .optional(),
        })
        .optional(),
    })
    .default({ consent: { mode: 'none', unanswered: [] } }),
})

/** A seed file as written (the student-file, timetable and attendance arrays may be left out). */
export type SeedData = z.input<typeof seedDataSchema>
