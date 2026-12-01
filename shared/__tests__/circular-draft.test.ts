import { describe, expect, it } from 'vitest'
import { cleanDraft, sampleCircularDraft, type CircularDraftRequest } from '../circular-draft'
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
