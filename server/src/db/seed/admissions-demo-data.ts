// The Admissions field visits sample's families, notes and visits (./admissions-demo writes them). Times are relative
// to the seed's clock (minutes ago; follow-ups in days from today, IST), so a re-seed always shows today's work.
// Families: Tirupati and around, real localities and PIN codes, made-up people with +91 60000 000nn phones.
import type { ConsentLang, EnquiryStage } from '@shared/admissions-field'

export type Owner = 'kiran' | 'teacher' | 'counsellor' | null

export interface DemoLead {
  key: string
  child: string
  cls: string
  parent: string
  /** The last two digits of +91 60000 000nn. */
  n: number
  area: string
  pin: string
  address?: string
  currentSchool?: string
  source: 'field' | 'walk_in' | 'phone' | 'fair' | 'referral' | 'website'
  stage: EnquiryStage
  owner: Owner
  /** Who created it: an owner, or the admin (website enquiries). */
  createdBy: Exclude<Owner, null> | 'admin' | 'teacher2'
  /** Days before today it was created. */
  createdDaysAgo: number
  /** Days from today (negative: overdue); undefined: none. */
  followUp?: number
  followUpTime?: string
  lostReason?: string
}

// Tirupati and around: real localities and their PIN codes.
export const LEADS: DemoLead[] = [
  {
    key: 'L01',
    child: 'Charan Teja',
    cls: '1',
    parent: 'Venkata Ramana',
    n: 1,
    area: 'Tiruchanoor',
    pin: '517503',
    address: '4-12 Padmavathi Puram',
    currentSchool: 'Little Buds Play School',
    source: 'field',
    stage: 'contacted',
    owner: 'kiran',
    createdBy: 'kiran',
    createdDaysAgo: 0,
    followUp: 0,
    followUpTime: '17:30',
  },
  {
    key: 'L02',
    child: 'Harshini',
    cls: 'UKG',
    parent: 'Srinivasulu',
    n: 2,
    area: 'Korlagunta',
    pin: '517501',
    source: 'field',
    stage: 'contacted',
    owner: 'kiran',
    createdBy: 'kiran',
    createdDaysAgo: 4,
    followUp: -2,
  },
  {
    key: 'L03',
    child: 'Yashwanth',
    cls: '3',
    parent: 'Bhavani Shankar',
    n: 3,
    area: 'Balaji Colony',
    pin: '517502',
    address: '17 Gandhi Road Cross',
    currentSchool: 'Sri Vidya Niketan',
    source: 'field',
    stage: 'visit',
    owner: 'kiran',
    createdBy: 'kiran',
    createdDaysAgo: 3,
    followUp: 2,
    followUpTime: '11:00',
  },
  {
    key: 'L04',
    child: 'Sai Pranav',
    cls: '5',
    parent: 'Madhavi Latha',
    n: 4,
    area: 'Renigunta Road',
    pin: '517520',
    source: 'field',
    stage: 'contacted',
    owner: 'kiran',
    createdBy: 'kiran',
    createdDaysAgo: 1,
    followUp: 3,
  },
  {
    key: 'L05',
    child: 'Deekshitha',
    cls: '2',
    parent: 'Narasimha Rao',
    n: 5,
    area: 'Mangalam',
    pin: '517507',
    address: 'Flat 2B, Sai Residency',
    source: 'field',
    stage: 'contacted',
    owner: 'kiran',
    createdBy: 'kiran',
    createdDaysAgo: 2,
    followUp: -1,
  },
  {
    key: 'L06',
    child: 'Rishith',
    cls: '2',
    parent: 'Anusha',
    n: 6,
    area: 'Mangalam',
    pin: '517507',
    address: 'Flat 3A, Sai Residency',
    source: 'field',
    stage: 'applied',
    owner: 'kiran',
    createdBy: 'kiran',
    createdDaysAgo: 2,
    followUp: 5,
  },
  {
    key: 'L07',
    child: 'Lasya Sri',
    cls: '4',
    parent: 'Pavan Kumar',
    n: 7,
    area: 'Bairagipatteda',
    pin: '517501',
    currentSchool: 'Municipal High School',
    source: 'field',
    stage: 'contacted',
    owner: 'teacher',
    createdBy: 'teacher',
    createdDaysAgo: 0,
    followUp: 0,
    followUpTime: '18:00',
  },
  {
    key: 'L08',
    child: 'Mokshagna',
    cls: '6',
    parent: 'Swapna',
    n: 8,
    area: 'Alipiri',
    pin: '517507',
    source: 'field',
    stage: 'offered',
    owner: 'teacher',
    createdBy: 'teacher',
    createdDaysAgo: 6,
    followUp: 1,
  },
  // Recorded by Teacher Two, whose switch went off since: the switch-off unassigned the lead.
  {
    key: 'L09',
    child: 'Tanvi',
    cls: '1',
    parent: 'Ravi Teja',
    n: 9,
    area: 'Padmavathi Nagar',
    pin: '517502',
    source: 'field',
    stage: 'contacted',
    owner: null,
    createdBy: 'teacher2',
    createdDaysAgo: 0,
  },
  {
    key: 'L10',
    child: 'Akshaya',
    cls: '7',
    parent: 'Hemalatha',
    n: 10,
    area: 'KT Road',
    pin: '517501',
    currentSchool: 'Kendriya Vidyalaya',
    source: 'walk_in',
    stage: 'applied',
    owner: 'counsellor',
    createdBy: 'counsellor',
    createdDaysAgo: 9,
    followUp: -1,
    followUpTime: '10:30',
  },
  {
    key: 'L11',
    child: 'Varshith',
    cls: '1',
    parent: 'Kalyani',
    n: 11,
    area: 'Tiruchanoor',
    pin: '517503',
    source: 'field',
    stage: 'admitted',
    owner: 'kiran',
    createdBy: 'kiran',
    createdDaysAgo: 20,
  },
  {
    key: 'L12',
    child: 'Navya',
    cls: '8',
    parent: 'Suresh Babu',
    n: 12,
    area: 'Renigunta',
    pin: '517520',
    source: 'phone',
    stage: 'lost',
    owner: 'counsellor',
    createdBy: 'counsellor',
    createdDaysAgo: 14,
    lostReason: 'Chose a school nearer home',
  },
  {
    key: 'L13',
    child: 'Hasini',
    cls: 'LKG',
    parent: 'Prasanna Kumar',
    n: 13,
    area: 'Alipiri',
    pin: '517507',
    source: 'website',
    stage: 'new',
    owner: null,
    createdBy: 'admin',
    createdDaysAgo: 1,
    followUp: 0,
  },
  {
    key: 'L14',
    child: 'Jaswanth',
    cls: '9',
    parent: 'Rama Devi',
    n: 14,
    area: 'Korlagunta',
    pin: '517501',
    source: 'fair',
    stage: 'new',
    owner: 'counsellor',
    createdBy: 'counsellor',
    createdDaysAgo: 5,
    followUp: -3,
  },
]

export const NOTES: { key: string; lead: string; by: 'counsellor' | 'admin'; minutesAgo: number; body: string }[] = [
  {
    key: 'N1',
    lead: 'L10',
    by: 'counsellor',
    minutesAgo: 3 * 24 * 60,
    body: 'Wants the transport route through KT Road. Sent the fee sheet on WhatsApp.',
  },
  {
    key: 'N2',
    lead: 'L10',
    by: 'counsellor',
    minutesAgo: 26 * 60,
    body: 'Application form received; birth certificate still to come.',
  },
  {
    key: 'N3',
    lead: 'L08',
    by: 'admin',
    minutesAgo: 30 * 60,
    body: 'Offer letter sent. Mother asked about the hostel option for next year.',
  },
  {
    key: 'N4',
    lead: 'L12',
    by: 'counsellor',
    minutesAgo: 6 * 24 * 60,
    body: 'Father called back: they have taken a seat near Renigunta.',
  },
]

export type Visitor = 'kiran' | 'teacher' | 'teacher2'

export interface DemoVisit {
  key: string
  lead: string
  by: Visitor
  /** Minutes before now: the shutter, and the server's receipt (default a minute or two after). */
  capturedMinAgo: number
  receivedMinAgo?: number
  lat: number
  lng: number
  accuracyM: number
  consent: { given: true; parent: string; lang: ConsentLang } | { given: false; lang: ConsentLang }
  photo?: boolean
  mock?: boolean
  outcome: 'interested' | 'follow_up' | 'not_interested' | 'not_home'
  note?: string
  /** Days from today. */
  followUp?: number
  flags: ('late_upload' | 'mock_location' | 'duplicate_place' | 'after_switch_off')[]
}

export const VISITS: DemoVisit[] = [
  {
    key: 'V1',
    lead: 'L01',
    by: 'kiran',
    capturedMinAgo: 180,
    lat: 13.6059,
    lng: 79.4419,
    accuracyM: 9,
    consent: { given: true, parent: 'Venkata Ramana', lang: 'en' },
    photo: true,
    outcome: 'interested',
    note: 'Father keen; wants to see the campus on Saturday.',
    followUp: 0,
    flags: [],
  },
  {
    key: 'V2',
    lead: 'L02',
    by: 'kiran',
    capturedMinAgo: 4 * 24 * 60 - 30,
    lat: 13.6421,
    lng: 79.4093,
    accuracyM: 14,
    consent: { given: false, lang: 'en' },
    outcome: 'follow_up',
    note: 'Mother did not want a photo taken. Call after the 15th.',
    followUp: -2,
    flags: [],
  },
  // Captured two days ago, sent 30 hours later (the phone was offline): late_upload.
  {
    key: 'V3',
    lead: 'L03',
    by: 'kiran',
    capturedMinAgo: 50 * 60,
    receivedMinAgo: 20 * 60,
    lat: 13.6335,
    lng: 79.4231,
    accuracyM: 11,
    consent: { given: true, parent: 'Bhavani Shankar', lang: 'hi' },
    photo: true,
    outcome: 'interested',
    note: 'Campus visit booked.',
    followUp: 2,
    flags: ['late_upload'],
  },
  // The phone reported a mock location.
  {
    key: 'V4',
    lead: 'L04',
    by: 'kiran',
    capturedMinAgo: 22 * 60,
    lat: 13.6249,
    lng: 79.458,
    accuracyM: 5,
    consent: { given: true, parent: 'Madhavi Latha', lang: 'en' },
    mock: true,
    outcome: 'follow_up',
    followUp: 3,
    flags: ['mock_location'],
  },
  // Two families, 3 minutes and about 8 m apart, by the same person: both duplicate_place.
  {
    key: 'V5',
    lead: 'L05',
    by: 'kiran',
    capturedMinAgo: 26 * 60,
    lat: 13.6122,
    lng: 79.3967,
    accuracyM: 12,
    consent: { given: true, parent: 'Narasimha Rao', lang: 'en' },
    outcome: 'follow_up',
    followUp: -1,
    flags: ['duplicate_place'],
  },
  {
    key: 'V6',
    lead: 'L06',
    by: 'kiran',
    capturedMinAgo: 26 * 60 - 3,
    lat: 13.61225,
    lng: 79.39677,
    accuracyM: 15,
    consent: { given: true, parent: 'Anusha', lang: 'en' },
    outcome: 'interested',
    note: 'Neighbours of the Rao family; filled the form on the spot.',
    followUp: 5,
    flags: ['duplicate_place'],
  },
  {
    key: 'V7',
    lead: 'L07',
    by: 'teacher',
    capturedMinAgo: 240,
    lat: 13.6362,
    lng: 79.4137,
    accuracyM: 18,
    consent: { given: true, parent: 'Pavan Kumar', lang: 'kn' },
    outcome: 'interested',
    followUp: 0,
    flags: [],
  },
  {
    key: 'V8',
    lead: 'L08',
    by: 'teacher',
    capturedMinAgo: 6 * 24 * 60 - 60,
    lat: 13.651,
    lng: 79.4005,
    accuracyM: 22,
    consent: { given: true, parent: 'Swapna', lang: 'en' },
    outcome: 'interested',
    note: 'Visited after school hours with the brochure.',
    followUp: 1,
    flags: [],
  },
  // Captured before Teacher Two's switch went off (2 hours ago), sent after it: accepted, flagged.
  {
    key: 'V9',
    lead: 'L09',
    by: 'teacher2',
    capturedMinAgo: 6 * 60,
    receivedMinAgo: 60,
    lat: 13.6183,
    lng: 79.4301,
    accuracyM: 26,
    consent: { given: true, parent: 'Ravi Teja', lang: 'en' },
    outcome: 'not_home',
    note: 'Grandmother at home; parents at work.',
    flags: ['after_switch_off'],
  },
]

/** A fixed device id per visitor (the app's install id). */
export const DEVICE = { kiran: 'kiran-phone', teacher: 'teacher-one-phone', teacher2: 'teacher-two-phone' } as const
