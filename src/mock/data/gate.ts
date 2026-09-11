// Gate fixtures (Prompt 27): authorised pickup persons, today's early-exit passes and the visitor log. Times are on the
// app's fixed clock (today is 10 Sep, now is 1:10 PM).
import type { EarlyExitPass, PickupPerson, VisitorEntry } from '../types'
import { guardians, students } from './students'
import { createRng } from './util'

const rng = createRng(2828)

const RELATION = { father: 'Father', mother: 'Mother', guardian: 'Guardian' } as const
const EXTRA_RELATIONS = ['Grandfather', 'Grandmother', 'Uncle', 'Aunt', 'Family driver']
const EXTRA_NAMES = ['Mohan', 'Shanta', 'Ramesh', 'Geetha', 'Prakash', 'Usha', 'Suresh', 'Kamala', 'Manju', 'Raju']
const phone = () => {
  const digits = rng.pick(['98', '97', '99', '94', '90']) + String(rng.int(10_000_000, 99_999_999))
  return `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`
}

/** Every student's parents, plus a grandparent, relative or driver for about one in five. Rahul's grandfather can collect him too. */
export const pickupPersons: PickupPerson[] = students.flatMap((s) => {
  const people: PickupPerson[] = s.guardianIds.map((gid, i) => {
    const g = guardians.find((x) => x.id === gid)!
    return { id: `pk-${s.id}-${i + 1}`, studentId: s.id, name: g.name, relation: RELATION[g.relation], phone: g.phone }
  })
  if (s.id === 'stu-rahul') people.push({ id: 'pk-stu-rahul-3', studentId: s.id, name: 'Mohan Sharma', relation: 'Grandfather', phone: '+91 98450 22190' })
  else if (rng.chance(0.2)) {
    const relation = rng.pick(EXTRA_RELATIONS)
    people.push({ id: `pk-${s.id}-${people.length + 1}`, studentId: s.id, name: `${rng.pick(EXTRA_NAMES)} ${s.lastName}`, relation, phone: phone() })
  }
  return people
})

const firstPickup = (studentId: string) => pickupPersons.find((p) => p.studentId === studentId)!

/** Today's early exits: one student has left (fever), one pass is issued, and one request waits for the class teacher. */
export const earlyExits: EarlyExitPass[] = [
  {
    id: 'ex-1', studentId: 'stu-10a-14', pickupPersonId: firstPickup('stu-10a-14').id, pickupName: firstPickup('stu-10a-14').name,
    reason: 'Fever, sent home from the sick room', pickupTime: '11:30', requestedAt: '10:55', requestedBy: 'Front office',
    status: 'exited', approvedBy: 'stf-priya', approvedAt: '11:05', passNo: 'EX-0910-01', exitedAt: '11:32',
  },
  {
    id: 'ex-2', studentId: 'stu-8a-17', pickupPersonId: firstPickup('stu-8a-17').id, pickupName: firstPickup('stu-8a-17').name,
    reason: 'Family function in Mysuru', pickupTime: '13:30', requestedAt: '08:45', requestedBy: 'Parent app',
    status: 'approved', approvedBy: 'stf-rebecca', approvedAt: '09:20', passNo: 'EX-0910-02',
  },
  {
    id: 'ex-3', studentId: 'stu-9b-21', pickupPersonId: firstPickup('stu-9b-21').id, pickupName: firstPickup('stu-9b-21').name,
    reason: 'Dentist appointment', pickupTime: '14:30', requestedAt: '12:40', requestedBy: 'Parent app', status: 'requested',
  },
]

/** Today's visitor log. Three visitors are still inside at 1:10 PM. */
export const visitors: VisitorEntry[] = [
  { id: 'vis-1', name: 'Harish Rao', phone: '+91 98860 44120', purpose: 'Parent meeting', meeting: 'Priya Sharma (10-A)', badgeNo: 'V-01', inAt: '08:40', outAt: '09:15' },
  { id: 'vis-2', name: 'Blue Dart courier', phone: '+91 80472 11800', purpose: 'Delivery', meeting: 'Front office', badgeNo: 'V-02', inAt: '09:05', outAt: '09:12' },
  { id: 'vis-3', name: 'Suma Iyer', phone: '+91 99001 38275', purpose: 'Teacher interview', meeting: 'Meera Nair (Principal)', badgeNo: 'V-03', inAt: '10:30', outAt: '11:45' },
  { id: 'vis-4', name: 'Kiran Electricals', phone: '+91 97411 50922', purpose: 'Maintenance: lab wiring', meeting: 'Rohit Jain (IT)', badgeNo: 'V-04', inAt: '11:10' },
  { id: 'vis-5', name: 'Anjali Mehta', phone: '+91 90080 61437', purpose: 'Admission enquiry', meeting: 'Divya Shetty (Admissions)', badgeNo: 'V-05', inAt: '12:20' },
  { id: 'vis-6', name: 'Dr. S. Prakash', phone: '+91 98451 77304', purpose: 'Health camp planning', meeting: 'Ramesh Pai (Office)', badgeNo: 'V-06', inAt: '12:50' },
]
