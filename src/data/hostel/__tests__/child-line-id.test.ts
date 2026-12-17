// Hostel, Task 14 (Chrome walk-through): the parent's hostel line asked GET /hostel/children/stu-ananya, the child's
// app id, and the server refused it (400), so no parent ever saw their child's bed. The line must ask with the API id,
// the same bridge every other parent loader uses (apiIdOf), and ask nothing for a child that is not on ZoCampus.
import { afterEach, describe, expect, it } from 'vitest'
import { usePeopleCache } from '@/store/peopleCache'
import { hostelLineStudentId } from '@/data/hostel/rollcall-hooks'

const API_ID = '019d4657-0000-7c0a-863a-ca89fe8e7900'

afterEach(() => usePeopleCache.getState().reset())

describe('hostelLineStudentId', () => {
  it("asks with the API id of a bridged demo child, never the app id", () => {
    usePeopleCache.setState({ apiId: { ...usePeopleCache.getState().apiId, 'stu-ananya': API_ID } })
    expect(hostelLineStudentId('stu-ananya')).toBe(API_ID)
  })

  it('passes an id that already is the API id', () => {
    expect(hostelLineStudentId(API_ID)).toBe(API_ID)
  })

  it('asks nothing for a child the API does not know', () => {
    expect(hostelLineStudentId('stu-unknown')).toBeUndefined()
    expect(hostelLineStudentId(undefined)).toBeUndefined()
  })
})
