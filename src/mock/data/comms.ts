import type { Announcement, Enquiry, EnquirySource, EnquiryStage } from '../types'
import { TODAY_ISO } from './school'
import { addDays, createRng } from './util'

export const announcements: Announcement[] = [
  { id: 'an-1', title: 'PTM on Saturday, 12 September', body: "Parent-teacher meetings for all classes run from 9:00 AM to 12:30 PM. Please meet your child's class teacher and see the Mid-term answer sheets.", audience: 'All parents', channels: ['push', 'whatsapp'], sentAt: '2026-09-09T17:30', sentBy: 'Meera Nair', delivered: 2310, read: 1874, unread: true },
  { id: 'an-2', title: 'Unit Test 2 timetable', body: 'Unit Test 2 begins on Tuesday, 15 September. The subject-wise timetable is attached.', audience: 'All parents', channels: ['push', 'whatsapp'], sentAt: '2026-09-08T16:00', sentBy: 'Exam cell', delivered: 2305, read: 1720, attachmentName: 'UT2-timetable.pdf', unread: true },
  { id: 'an-3', title: 'Class 6-B: bring art supplies on Friday', body: 'Please send crayons, an A4 sheet and glue on Friday for the rangoli activity.', audience: 'Class 6-B parents', channels: ['push'], sentAt: '2026-09-08T18:00', sentBy: 'Farah Siddiqui', delivered: 76, read: 51, unread: true },
  { id: 'an-4', title: 'Fee instalment 3 due on 15 September', body: 'Instalment 3 for 2026-27 is due on Tuesday, 15 September. Pay online from the Fees page or at the school counter.', audience: 'All parents', channels: ['push', 'whatsapp', 'sms'], sentAt: '2026-09-07T10:00', sentBy: 'Accounts office', delivered: 2310, read: 1650, unread: true },
  { id: 'an-5', title: 'School closed on Monday for Ganesh Chaturthi', body: 'The school will remain closed on Monday, 14 September. Classes resume on Tuesday.', audience: 'All parents', channels: ['push', 'sms'], sentAt: '2026-09-07T12:00', sentBy: 'Office', delivered: 2312, read: 2011, unread: false },
  { id: 'an-6', title: 'Route 3: new bus from Monday', body: 'From Monday, 14 September, Route 3 runs on a new bus, KA-01-AF-4423. Pickup times stay the same.', audience: 'Route 3 parents', channels: ['push', 'sms'], sentAt: '2026-09-05T18:15', sentBy: 'Transport desk', delivered: 64, read: 58, unread: false },
  { id: 'an-7', title: 'Science exhibition: submit project ideas', body: 'Students of classes 6 to 10 can submit project ideas to their science teacher by 18 September.', audience: 'Classes 6–10 parents', channels: ['push'], sentAt: '2026-09-04T15:00', sentBy: 'Ravi Kumar', delivered: 1180, read: 802, unread: false },
  { id: 'an-8', title: 'Class 10 board exam registration', body: 'Please check the spelling of names and dates of birth on the attached list before 20 September.', audience: 'Class 10 parents', channels: ['push', 'whatsapp'], sentAt: '2026-09-03T11:00', sentBy: 'Exam cell', delivered: 318, read: 290, attachmentName: 'Board-registration-checklist.pdf', unread: false },
  { id: 'an-9', title: 'Dengue prevention advisory', body: 'Please send children in full-sleeve uniforms and apply mosquito repellent before school.', audience: 'All parents', channels: ['push', 'whatsapp'], sentAt: '2026-09-02T09:30', sentBy: 'Mary Thomas', delivered: 2308, read: 1590, unread: false },
  { id: 'an-10', title: 'House trials for sports day', body: 'House trials for track events run from 21 to 26 September during PE periods.', audience: 'Classes 6–10 parents', channels: ['push'], sentAt: '2026-08-31T16:30', sentBy: 'Harpreet Singh', delivered: 1176, read: 744, unread: false },
  { id: 'an-11', title: 'Staff meeting on Friday at 3:45 PM', body: 'All teaching staff: review of Unit Test 2 plans in the conference room.', audience: 'All staff', channels: ['push'], sentAt: '2026-09-09T12:00', sentBy: 'Meera Nair', delivered: 76, read: 70, unread: false },
  { id: 'an-12', title: 'Independence Day celebrations', body: 'Flag hoisting at 8:00 AM on 15 August, followed by a cultural programme. Parents are welcome.', audience: 'All parents', channels: ['push', 'whatsapp'], sentAt: '2026-08-13T17:00', sentBy: 'Meera Nair', delivered: 2301, read: 1966, attachmentName: 'Aug15-programme.pdf', unread: false },
]

// ── Admissions enquiries ──────────────────────────────────────────────────────
type EnquirySeed = [childName: string, classApplying: string, guardianName: string, source: EnquirySource, stage: EnquiryStage, nextFollowUp: string]

const SEEDS: EnquirySeed[] = [
  ['Advik Rao', '1', 'Sandeep Rao', 'website', 'new', '2026-09-11'],
  ['Myra Kapoor', 'LKG', 'Ritu Kapoor', 'walk-in', 'new', '2026-09-11'],
  ['Zayan Khan', '5', 'Imran Khan', 'whatsapp', 'new', '2026-09-12'],
  ['Tanishka Hegde', '3', 'Vidya Hegde', 'phone', 'new', '2026-09-12'],
  ['Aditya Menon', '9', 'Rajeev Menon', 'referral', 'new', '2026-09-15'],
  ['Ira Bose', 'UKG', 'Moumita Bose', 'website', 'contacted', '2026-09-11'],
  ['Kian Fernandes', '2', 'Wilson Fernandes', 'walk-in', 'contacted', '2026-09-12'],
  ['Saanvi Patil', '6', 'Madhuri Patil', 'whatsapp', 'contacted', '2026-09-15'],
  ['Reyansh Gupta', '8', 'Amit Gupta', 'phone', 'contacted', '2026-09-16'],
  ['Navya Reddy', '1', 'Swathi Reddy', 'referral', 'visit', '2026-09-12'],
  ['Arjun Nair', '4', 'Biju Nair', 'website', 'visit', '2026-09-12'],
  ['Hiba Siddiqui', 'LKG', 'Nazia Siddiqui', 'walk-in', 'visit', '2026-09-16'],
  ['Vihaan Joshi', '7', 'Ketan Joshi', 'website', 'visit', '2026-09-17'],
  ['Diya Kulkarni', '3', 'Rekha Kulkarni', 'referral', 'applied', '2026-09-11'],
  ['Kabir Malhotra', '9', 'Vikas Malhotra', 'website', 'applied', '2026-09-15'],
  ['Anika Iyer', '5', 'Gayathri Iyer', 'phone', 'applied', '2026-09-16'],
  ['Rudra Shetty', '8', 'Girish Shetty', 'walk-in', 'test', '2026-09-12'],
  ['Sara Thomas', '6', 'Francis Thomas', 'referral', 'test', '2026-09-12'],
  ['Parth Desai', '11', 'Nilesh Desai', 'website', 'test', '2026-09-15'],
  ['Aarohi Gowda', '1', 'Shobha Gowda', 'whatsapp', 'offered', '2026-09-11'],
  ['Ishaan Verma', '4', 'Sanjay Verma', 'referral', 'offered', '2026-09-15'],
  ['Meher Kaur', 'UKG', 'Manpreet Kaur', 'walk-in', 'admitted', '2026-09-21'],
  ['Rohan Das', '2', 'Partha Das', 'website', 'admitted', '2026-09-21'],
  ['Tara Pillai', '7', 'Asha Pillai', 'phone', 'lost', '2026-09-30'],
  ['Yuvan Krishnan', '9', 'Murali Krishnan', 'website', 'lost', '2026-09-30'],
]

export const ENQUIRY_STAGES: EnquiryStage[] = ['new', 'contacted', 'visit', 'applied', 'test', 'offered', 'admitted', 'lost']

const STEP_NOTES: [EnquiryStage, string][] = [
  ['contacted', 'Called the parent and shared the fee structure.'],
  ['visit', 'Campus visit booked with the counsellor.'],
  ['applied', 'Application form submitted.'],
  ['test', 'Entrance assessment scheduled.'],
  ['offered', 'Offer letter sent.'],
  ['admitted', 'Admission confirmed and first instalment paid.'],
]
const DOCS = ['Birth certificate', 'Transfer certificate', 'Previous report card', 'Aadhaar card', 'Passport photos']
const DOCS_RECEIVED: Record<EnquiryStage, number> = { new: 0, contacted: 0, visit: 1, applied: 3, test: 4, offered: 4, admitted: 5, lost: 1 }

const rng = createRng(2718)

export const enquiries: Enquiry[] = SEEDS.map(([childName, classApplying, guardianName, source, stage, nextFollowUp], i) => {
  const reached = stage === 'lost' ? 1 : STEP_NOTES.findIndex(([s]) => s === stage) + 1
  const start = addDays(TODAY_ISO, -(reached * 3 + rng.int(1, 3)))
  const notes = [{ at: `${start}T10:30`, text: `Enquiry received by ${source}.` }]
  STEP_NOTES.slice(0, reached).forEach(([, text], n) => notes.push({ at: `${addDays(start, (n + 1) * 3)}T${11 + n}:15`, text }))
  if (stage === 'lost') notes.push({ at: `${addDays(start, 6)}T16:00`, text: 'Parent chose a school closer to home.' })
  const digits = rng.pick(['98', '99', '97', '90', '80']) + String(rng.int(10_000_000, 99_999_999))
  return {
    id: `enq-${String(i + 1).padStart(2, '0')}`,
    childName,
    classApplying,
    guardianName,
    phone: `+91 ${digits.slice(0, 5)} ${digits.slice(5)}`,
    source,
    stage,
    counsellorId: 'stf-divya',
    nextFollowUp,
    notes,
    documents: DOCS.map((name, d) => ({ name, received: d < DOCS_RECEIVED[stage] })),
  }
})
