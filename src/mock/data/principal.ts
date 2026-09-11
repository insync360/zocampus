// Principal fixtures (Prompts 14–15).

/** Suggested questions under the principal's Ask AI box. The Ask AI screen can reuse them. */
export const ASK_AI_SUGGESTIONS = [
  'Which classes are behind on syllabus?',
  'Who has fees pending above ₹20,000?',
  'How was staff attendance this week?',
]

/**
 * Expenses booked so far this month (1–10 Sep), for the principal's Money page. Salaries are paid at month end
 * through payroll and aren't included. A future Expenses screen should read these too.
 */
export const expensesThisMonth: { category: string; note: string; amount: number }[] = [
  { category: 'Transport and fuel', note: 'Diesel and bus servicing', amount: 2_36_000 },
  { category: 'Maintenance and repairs', note: 'Science lab wiring, classroom fans', amount: 1_18_500 },
  { category: 'Events and supplies', note: 'Ganesh Chaturthi, PTM, stationery', amount: 64_000 },
]
