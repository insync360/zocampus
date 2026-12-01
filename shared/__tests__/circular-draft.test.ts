import { describe, expect, it } from 'vitest'
import { cleanDraft, sampleCircularDraft, withoutInvented, type CircularDraftRequest } from '../circular-draft'
import { MAX_CIRCULAR_BODY, MAX_CIRCULAR_TITLE } from '../circulars'

const context = { schoolName: 'Aarambh Public School', todayISO: '2026-09-10' }
const write = (prompt: string, more: Partial<CircularDraftRequest> = {}) =>
  sampleCircularDraft({ prompt, ...more }, context)

describe('cleanDraft', () => {
  it('keeps known variables and takes the braces off the rest', () => {
    expect(cleanDraft({ title: 'For {student_name}', body: 'Hello {parent_name}, {due_amount}' })).toEqual({
      title: 'For {student_name}',
      body: 'Hello parent name, {due_amount}',
    })
  })
  it('keeps the title on one line, trims blank lines and cuts to the limits', () => {
    const d = cleanDraft({ title: ` A\n B ${'x'.repeat(200)}`, body: `one\r\n\r\n\r\n\r\ntwo${'y'.repeat(5000)}` })!
    expect(d.title.startsWith('A B x')).toBe(true)
    expect(d.title.length).toBe(MAX_CIRCULAR_TITLE)
    expect(d.body.startsWith('one\n\ntwo')).toBe(true)
    expect(d.body.length).toBe(MAX_CIRCULAR_BODY)
  })
  it('is null without a title or a body', () => {
    expect(cleanDraft({ title: ' ', body: 'x' })).toBeNull()
    expect(cleanDraft({ title: 'x', body: '\n' })).toBeNull()
  })
})

describe('withoutInvented', () => {
  const clean = (body: string, given = 'holiday today') => withoutInvented({ title: 'Holiday', body }, given)?.body
  it('drops lines with blanks, and contacts nobody gave', () => {
    expect(
      clean('Closed today.\n[Principal\u2019s name]\nCall +91-XXXXXXXXXX\nWrite to info@school.edu\nRegards'),
    ).toBe('Closed today.\nRegards')
    expect(clean('Closed.\nCall 98450 12345 for help.\nSee www.school.in')).toBe('Closed.')
  })
  it('keeps contacts that were given, dates, times and family variables', () => {
    const body = 'Call 98450-12345.\nOn 10 September 2026 at 9:30 am, {student_name} pays {due_amount}.'
    expect(clean(body, 'ask parents to call 9845012345 at 9.30 on 10 September 2026 about the fees')).toBe(body)
  })
  it('refuses a draft with a time, date or amount nobody gave, rather than leave a hole in it', () => {
    const given = 'buses will be 30 minutes late tomorrow'
    const week = ['2026-12-01', '2026-12-02', '2026-12-04']
    const dated = (body: string, language: 'en' | 'hi' | 'kn' = 'en') =>
      withoutInvented(
        { title: language === 'en' ? 'Buses' : language === 'hi' ? 'बस' : 'ಬಸ್', body },
        given,
        language,
        week,
      )
    expect(dated('Buses will be 30 minutes late on 2 December 2026 (2nd December).')).not.toBeNull()
    expect(dated('बस 2 दिसंबर 2026 को 30 मिनट देर से आएगी।', 'hi')).not.toBeNull()
    expect(dated('ಬಸ್ 2 ಡಿಸೆಂಬರ್ 2026 ರಂದು ತಡ.', 'kn')).not.toBeNull()
    for (const bad of [
      'Late until 4 pm.',
      'At 2:30 on 2 December 2026.',
      'On 3 December 2026.',
      'On 2 December 2027.',
    ]) {
      expect([bad, dated(bad)]).toEqual([bad, null])
    }
    expect(clean('Buses will be late. They arrive at 8:30 am, not 8:00 am.', given)).toBeUndefined()
    expect(clean('Pay 5,000 rupees by Monday.', 'pay ₹5000 by Monday')).toBe('Pay 5,000 rupees by Monday.')
    expect(clean('From 9:00 am to 12:00 pm.', 'PTM 9 to 12')).toBe('From 9:00 am to 12:00 pm.')
    expect(withoutInvented({ title: 'बैठक', body: 'बैठक ९ बजे है।' }, 'meeting at 9', 'hi')).not.toBeNull()
    expect(withoutInvented({ title: 'बैठक', body: 'शुल्क ५०० है।' }, 'meeting at 9', 'hi')).toBeNull()
  })
  it('refuses a draft that strays into another script', () => {
    const kn = (body: string) => withoutInvented({ title: 'ರಜೆ', body }, 'x', 'kn')
    expect(kn('ಇಂದು ರಜೆ. Aarambh')?.body).toBe('ಇಂದು ರಜೆ. Aarambh')
    expect(kn('ಸಂસ્કೃತಿ')).toBeNull()
    expect(withoutInvented({ title: 'Holiday', body: 'आज छुट्टी' }, 'x', 'en')).toBeNull()
  })
  it('is null when nothing is left, or the title is invented', () => {
    expect(clean('[message]')).toBeUndefined()
    expect(withoutInvented({ title: 'Holiday [date]', body: 'Closed.' }, 'x')).toBeNull()
  })
})

describe('the sample writer', () => {
  it('writes the holiday the school asked for', () => {
    const d = write('write a holiday today because of rain')
    expect(d).toMatchObject({ title: 'Holiday today due to rain', source: 'sample' })
    expect(d.body).toContain('closed today, Thursday, 10 September 2026, because of rain')
    expect(d.body.startsWith('Dear Parents,')).toBe(true)
    expect(d.body.endsWith('Aarambh Public School')).toBe(true)
  })
  it('works out tomorrow, across a month end', () => {
    expect(write('holiday tomorrow').body).toContain('Friday, 11 September 2026')
    expect(
      sampleCircularDraft({ prompt: 'no school tomorrow' }, { ...context, todayISO: '2026-09-30' }).body,
    ).toContain('Thursday, 1 October 2026')
  })
  it('never turns another message into a closure notice', () => {
    for (const p of [
      'Buses will leave at 8 am tomorrow',
      'Remind parents about leave rules',
      'School is not closed tomorrow',
      'Tomorrow is not a holiday',
    ]) {
      const d = write(p)
      expect([p, /holiday for|will remain closed/i.test(d.title + d.body)]).toEqual([p, false])
    }
  })
  it('keeps the real reason, and who the holiday is for', () => {
    expect(write('Holiday tomorrow for all students due to rain').title).toBe('Holiday tomorrow due to rain')
    const d = write('Holiday for class 10 tomorrow')
    expect(d.title).toBe('Holiday tomorrow')
    expect(d.body).toContain('holiday for Class 10.')
    expect(d.body).not.toMatch(/because of|all classes|school will remain closed/)
  })
  it('takes only real class names as who it is for', () => {
    for (const p of [
      'No classes today because of rain',
      'no classes on Monday due to rain',
      'classes are closed tomorrow',
      'classes will remain closed today',
    ]) {
      expect([p, write(p).body.includes('This is a holiday for all classes.')]).toEqual([p, true])
    }
    expect(write('holiday for classes 1 to 5 tomorrow due to rain').body).toContain('holiday for Class 1 to 5.')
    expect(write('holiday today for class 10-A').body).toContain('holiday for Class 10-A.')
    expect(write('holiday for class LKG and UKG today').body).toContain('holiday for Class LKG and UKG.')
  })
  it('names no day the request does not name', () => {
    expect(write('declare a holiday due to elections').body).not.toMatch(/September|today|tomorrow/)
  })
  it('uses the family variables for fees and the request itself otherwise', () => {
    expect(write('remind parents about fees').body).toContain('{due_amount}')
    const d = write('write a message to all parents that school opens at 9 am from Monday')
    expect(d.title).toBe('School opens at 9 am from Monday')
    expect(d.body).toContain('School opens at 9 am from Monday.')
  })
  it('follows the tone and the audience', () => {
    const asked = 'holiday today because of rain'
    expect(write(asked, { tone: 'formal' }).body).toContain('Respected Parents,')
    expect(write(asked, { tone: 'shorter' }).body.length).toBeLessThan(write(asked).body.length)
    expect(write(asked, { audience: 'All staff' }).body).toContain('Dear colleagues,')
  })
})
