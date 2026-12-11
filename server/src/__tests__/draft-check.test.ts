// What a model's circular may say (src/ai/draft-check.ts). Today is Tuesday, 1 December 2026.
import { describe, expect, it } from 'vitest'
import type { DraftLanguage } from '@shared/circular-draft'
import { checkDraft, datesIn, numbersIn } from '../ai/draft-check'

const SCHOOL = "St. Mary's Public School"

function check(given: string, body: string, more: { title?: string; language?: DraftLanguage; school?: string } = {}) {
  const school = more.school ?? SCHOOL
  const r = checkDraft(
    { title: more.title ?? (more.language === 'hi' ? 'सूचना' : 'Notice'), body: `${body}\n\n${school}` },
    { given, schoolName: school, language: more.language ?? 'en', todayISO: '2026-12-01' },
  )
  return 'problem' in r ? r.problem : 'ok'
}

describe('dates', () => {
  it('accepts those the office named or that follow from its words', () => {
    const ok: [string, string][] = [
      ['holiday today because of rain', 'Closed today, Tuesday, 1 December 2026.'],
      ['holiday tomorrow', 'Closed on Wednesday, 2 December 2026.'],
      ['holiday tomorrow and day after', 'Closed on 2 and 3 December 2026.'],
      ['PTM on Saturday', 'PTM on Saturday, 5 December 2026.'],
      ['camp Thursday to Saturday', 'The camp is from 3 to 5 December 2026, and Friday too.'],
      ['PTM on 20 December', 'PTM on Sunday, 20th of December 2026.'],
      ['annual day on 5 January', 'Annual day on Tuesday, January 5, 2027.'],
      ['closed 4/12/2026', 'Closed on 04-12-2026, 4 December.'],
      ['fees by 10 Dec', 'Pay by 10 December 2026.'],
      ['exams from 14 December to 18 December', 'Exams from 14 to 18 December 2026.'],
      ['exams from 14 to 18 December', 'Exams from Monday, 14 December 2026 to Friday, 18 December 2026.'],
      ['exams dec 14 to 18', 'Exams from 14 to 18 December 2026.'],
      ['exams dec 14-18', 'Exams from 14 to 18 December 2026.'],
      ['exams 14th till 18th december', 'Exams from 14 to 18 December 2026.'],
      ['PTM on 20th at 10 am', 'PTM on Sunday, 20 December 2026 at 10 am.'],
      ['pay fees by 10th', 'Pay by 10 December 2026.'],
      ['meeting on 5/12', 'Meeting on Saturday, 5 December 2026.'],
      ['fees overdue from 20 november', 'Overdue since 20 November 2026.'],
      ['holiday tmrw', 'Closed on 2 December 2026.'],
      ['holiday thurs', 'Closed on Thursday, 3 December 2026.'],
      ['holiday tomorrow and friday', 'Closed on Wednesday, 2 and Friday, 4 December 2026.'],
      ['exams monday to friday', 'Exams from Monday, 7 December to Friday, 11 December 2026.'],
      ['class 5 can leave early today', 'Class 5 may leave early today.'],
      ['holiday tomorrow for classes 1 to 5', 'Holiday for Classes 1 to 5, 2 December 2026.'],
      ['holiday on 5 may', 'Closed on 5 May 2027.'],
      ['holiday tomorrow', 'Closed tomorrow, Wednesday, 2 December 2026.'],
      ['holiday tomorrow and day after', 'Closed tomorrow and the day after.'],
      ['PTM on Wednesday', 'PTM tomorrow, Wednesday.'],
      ['today inform that school is closed tomorrow', 'As of 1 December 2026: closed tomorrow.'],
    ]
    expect(ok.map((c) => [...c, check(...c)])).toEqual(ok.map((c) => [...c, 'ok']))
    expect(check('tomorrow holiday', '2 दिसम्बर 2026, बुधवार को अवकाश है।', { language: 'hi' })).toBe('ok')
    expect(check('kal school band rahega', '2 दिसंबर 2026, बुधवार को बंद।', { language: 'hi' })).toBe('ok')
    expect(check('tomorrow holiday', '२ दिसंबर 2026 को अवकाश है।', { language: 'hi' })).toBe('ok')
    // Telugu: the office's own words ("రేపు" tomorrow), Telugu month and weekday names, Telugu digits.
    expect(check('రేపు సెలవు', '2 డిసెంబర్ 2026, బుధవారం సెలవు.', { language: 'te' })).toBe('ok')
    expect(check('tomorrow holiday', '౨ డిసెంబర్ 2026 సెలవు.', { language: 'te' })).toBe('ok')
    expect(check('ఈరోజు సెలవు', 'ఈరోజు, 1 డిసెంబర్ 2026, పాఠశాలకు సెలవు.', { language: 'te' })).toBe('ok')
    expect(check('holiday today', 'పాఠశాల 4 డిసెంబర్ 2026 న తిరిగి తెరుచుకుంటుంది.', { language: 'te' })).toBe('date')
    expect(check('holiday tomorrow', '2 డిసెంబర్ 2026, శుక్రవారం సెలవు.', { language: 'te' })).toBe('weekday')
    // The -రు spellings are as common as the -ర్ ones.
    expect(check('రేపు సెలవు', '2 డిసెంబరు 2026, బుధవారం సెలవు.', { language: 'te' })).toBe('ok')
    expect(check('holiday today', 'పాఠశాల 4 డిసెంబరు 2026 న తిరిగి తెరుచుకుంటుంది.', { language: 'te' })).toBe('date')
    expect(check('PTM 10 December', 'PTM 10 నవంబరు 2026 న.', { language: 'te' })).toBe('date')
    expect(check('PTM 10 October', 'PTM 10 అక్టోబరు 2026 న.', { language: 'te' })).toBe('ok')
    expect(check('PTM 10 September', 'PTM 10 సెప్టెంబరు 2026 న.', { language: 'te' })).toBe('ok')
    expect(check('PTM 10 August', 'PTM 10 ఆగస్ట్ 2026 న.', { language: 'te' })).toBe('ok')
  })
  it('refuses the rest, whole', () => {
    const bad: [string, string, string][] = [
      ['holiday today', 'Closed. School reopens on 4 December 2026.', 'date'],
      ['holiday today', 'Closed. School reopens on 2 December.', 'date'],
      ['PTM 10 December', 'PTM on 10 January.', 'date'],
      ['PTM on 20 December', 'PTM on 20 December 2027.', 'date'],
      ['holiday today', 'Closed. We reopen on Monday.', 'weekday'],
      ['camp Thursday to Saturday', 'Camp from 3 to 6 December.', 'date'],
      ['exams monday to friday', 'Exams from Friday, 4 December to Monday, 7 December 2026.', 'date'],
      ['exams 14 to 18 December', 'Exams on 19 December.', 'date'],
      ['holiday for class 5 today', 'Closed on 5 December.', 'date'],
      ['holiday today because of rain', 'Closed today. Classes will resume tomorrow.', 'date'],
      ['holiday today', 'Closed. We reopen the day after tomorrow.', 'date'],
      ['holiday tomorrow', 'Closed on Tuesday, 1 December 2026.', 'date'],
      ['holiday tomorrow', 'Closed on Tuesday, 2 December 2026.', 'weekday'],
    ]
    expect(bad.map(([given, body]) => [given, body, check(given, body)])).toEqual(bad)
  })
  it('are read in every shape', () => {
    expect(datesIn('3rd to 5th of December 2026; December 9; 2026-12-11; 1/2/27').dates).toEqual([
      { day: 11, month: 12, year: 2026 },
      { day: 1, month: 2, year: 2027 },
      { day: 3, month: 12, year: 2026 },
      { day: 4, month: 12, year: 2026 },
      { day: 5, month: 12, year: 2026 },
      { day: 9, month: 12 },
    ])
    // "may" the verb is not a month, and a class is not a day.
    expect(datesIn('Class 5 may come. 5 may attend. Classes 1 to 5, 6 December').dates).toEqual([{ day: 6, month: 12 }])
    expect(datesIn('on 5 May 2027, 6 may at 10').dates).toEqual([
      { day: 5, month: 5, year: 2027 },
      { day: 6, month: 5 },
    ])
  })
})

describe('times, amounts and other numbers', () => {
  it('accepts what was given, however it is written', () => {
    const ok: [string, string][] = [
      ['PTM today 9 to 12', 'From 9:00 am to 12:00 pm.'],
      ['closes at noon today', 'We close at 12 noon.'],
      ['classes 9,10 and 11 off today', 'Classes 9, 10 and 11 are off.'],
      ['pay 5000', 'Pay ₹5,000.00.'],
      ['starts at 9.00', 'Starts at 9 am.'],
      ['call 9845012345 10 am to 4 pm', 'Call 98450 12345 between 10 am and 4 pm.'],
      ['call +91 98765 43210', 'Call 98765 43210.'],
      ['meeting 3 pm', 'At 3 p.m. in the hall.'],
      ['buses half an hour late', 'Buses will be 30 minutes late.'],
      ['remind about fees', '{student_name} has {due_amount} due on {due_date}.'],
    ]
    expect(ok.map((c) => [...c, check(...c)])).toEqual(ok.map((c) => [...c, 'ok']))
    expect([...numbersIn('1,00,000 and 9,10')]).toEqual([100000, 9, 10])
  })
  it('refuses any other', () => {
    for (const [given, body] of [
      ['buses 30 minutes late', 'They come at 8:30 am.'],
      ['holiday today', 'Closed until 4 pm.'],
      ['class 10 at 8:30', 'Come at 10:30.'],
      ['class 10, 8:30 am test today', 'Class 10, 10:30 am test.'],
      ['holiday today', 'Reopens at nine thirty.'],
      ['school starts 8.30', 'School starts at 8 am.'],
      ['fees due', 'Pay five hundred rupees.'],
    ] as const) {
      expect([body, check(given, body)]).toEqual([body, 'number'])
    }
    expect(check('आज अवकाश', 'विद्यालय कल खुलेगा।', { language: 'hi' })).toBe('date')
    expect(check('unit test today', 'यह दो हफ्तों में होगा।', { language: 'hi' })).toBe('number')
  })
})

describe('contacts and blanks', () => {
  it('keeps the ones that were given', () => {
    expect(check('register at https://s.in/form', 'Please register at https://s.in/form.')).toBe('ok')
    expect(check('see www.s.in', 'Details (www.s.in), thank you.')).toBe('ok')
    expect(check('call 9845012345', 'Call 98450-12345 for help.')).toBe('ok')
  })
  it('drops a line that is only a blank', () => {
    const r = checkDraft(
      { title: 'Holiday', body: `Closed today.\n[Principal's name]\n${SCHOOL}` },
      { given: 'holiday today', schoolName: SCHOOL, language: 'en', todayISO: '2026-12-01' },
    )
    expect(r).toEqual({ draft: { title: 'Holiday', body: `Closed today.\n${SCHOOL}` } })
  })
  it('refuses the draft when the made-up part is in the message', () => {
    expect(check('holiday today', 'School is closed today. For help call 080-12345678.')).toBe('contact')
    expect(check('holiday today', 'Closed. Visit bit.ly/abc')).toBe('contact')
    expect(check('holiday today', 'Closed.\nPhone: 98765 43210')).toBe('contact')
    expect(check('forms by email before friday', 'Email the medical form to office@x.in by Friday.')).toBe('contact')
    expect(check('holiday today', 'आज [कारण] के कारण विद्यालय बंद रहेगा।', { language: 'hi' })).toBe('blank')
    expect(check('fill form today', 'कृपया फॉर्म website www.x.in पर भरें।', { language: 'hi' })).toBe('contact')
    expect(check('see www.s.in', 'देखें www.s.in।', { language: 'hi' })).toBe('ok')
    expect(check('holiday today', 'Dear [name], closed today.')).toBe('blank')
    expect(check('say dear [name]', 'Dear [name], pay [amount].')).toBe('blank')
  })
})

describe('the name and the script', () => {
  it('finds the school through look-alike quotes, hyphens and spaces', () => {
    const r = checkDraft(
      { title: 'Holiday', body: 'Closed.\n\nSt. Mary’s  Public School' },
      { given: 'holiday', schoolName: "St. Mary's  Public School", language: 'en', todayISO: '2026-12-01' },
    )
    expect('draft' in r).toBe(true)
    expect(
      checkDraft(
        { title: 'x', body: 'Closed. Another School' },
        { given: 'x', schoolName: SCHOOL, language: 'en', todayISO: '2026-12-01' },
      ),
    ).toEqual({ problem: 'name' })
  })
  it('allows a school named in another script, and nothing else from it', () => {
    expect(check('holiday today', 'Closed today.', { school: 'ಆರಂಭ ಶಾಲೆ' })).toBe('ok')
    expect(check('holiday today', 'आज Closed.')).toBe('script')
    expect(check('holiday today', 'संस્कृति अवकाश', { language: 'hi' })).toBe('script')
    expect(check('holiday today', 'ఈరోజు సెలవు.', { language: 'te' })).toBe('ok')
    expect(check('holiday today', 'ఈరోజు ರಜೆ.', { language: 'te' })).toBe('script')
  })
  it('stays fast on a very long line', () => {
    const started = Date.now()
    check('holiday today', 'a'.repeat(60_000))
    expect(Date.now() - started).toBeLessThan(1_000)
  })
})
