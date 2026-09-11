// Console Communication fixtures (Prompt 23): message templates, message rates, query teams and the parents who
// took the fixture PTM slots. Fixed seed, so every reload is identical.
import type { MessageTemplate, QueryCategory } from '../types'
import { ptmTakenSlots } from './comms'
import { sections } from './school'
import { guardians, students } from './students'
import { createRng } from './util'

/** Per-message cost. Push notifications in the app are free. */
export const MESSAGE_RATES = { whatsapp: 0.15, sms: 0.17 }

/** Variables the composer offers as chips. Templates may also use {date}, {month} and {receipt_no}. */
export const COMPOSE_VARIABLES = ['student_name', 'class', 'due_amount', 'due_date'] as const

export const COMM_TEMPLATES: MessageTemplate[] = [
  {
    id: 'tpl-absent',
    name: 'Attendance absent',
    use: 'Sent when a child is marked absent in the morning register',
    title: 'Absent today',
    variables: ['student_name', 'class', 'date'],
    bodies: {
      en: 'Dear parent, {student_name} of Class {class} was marked absent today ({date}). If you did not expect this, please call the school office.',
      hi: 'प्रिय अभिभावक, कक्षा {class} के {student_name} आज ({date}) अनुपस्थित रहे। यदि आपको इसकी जानकारी नहीं थी, तो कृपया विद्यालय कार्यालय को फ़ोन करें।',
      kn: 'ಆತ್ಮೀಯ ಪೋಷಕರೇ, ತರಗತಿ {class} ರ {student_name} ಇಂದು ({date}) ಗೈರುಹಾಜರಾಗಿದ್ದಾರೆ. ಇದು ನಿಮಗೆ ತಿಳಿದಿಲ್ಲದಿದ್ದರೆ, ದಯವಿಟ್ಟು ಶಾಲಾ ಕಚೇರಿಗೆ ಕರೆ ಮಾಡಿ.',
    },
  },
  {
    id: 'tpl-fee-reminder',
    name: 'Fee reminder',
    use: 'Before an instalment falls due, and for defaulters',
    title: 'Fee reminder',
    variables: ['student_name', 'class', 'due_amount', 'due_date'],
    bodies: {
      en: 'Dear parent, {due_amount} is due for {student_name} (Class {class}) on {due_date}. Pay from the Fees page in the app or at the school counter.',
      hi: 'प्रिय अभिभावक, {student_name} (कक्षा {class}) की {due_amount} फ़ीस {due_date} तक देय है। ऐप के फ़ीस पेज से या विद्यालय काउंटर पर भुगतान करें।',
      kn: 'ಆತ್ಮೀಯ ಪೋಷಕರೇ, {student_name} (ತರಗತಿ {class}) ಅವರ {due_amount} ಶುಲ್ಕವನ್ನು {due_date} ರೊಳಗೆ ಪಾವತಿಸಬೇಕು. ಆ್ಯಪ್‌ನ ಶುಲ್ಕ ಪುಟದಿಂದ ಅಥವಾ ಶಾಲಾ ಕೌಂಟರ್‌ನಲ್ಲಿ ಪಾವತಿಸಿ.',
    },
  },
  {
    id: 'tpl-fee-receipt',
    name: 'Fee receipt',
    use: 'After a payment at the counter or online',
    title: 'Fee received',
    variables: ['student_name', 'class', 'due_amount', 'receipt_no'],
    bodies: {
      en: 'Thank you. We have received {due_amount} for {student_name} (Class {class}). Receipt {receipt_no} is on the Fees page of the app.',
      hi: 'धन्यवाद। {student_name} (कक्षा {class}) के लिए {due_amount} प्राप्त हुए। रसीद {receipt_no} ऐप के फ़ीस पेज पर है।',
      kn: 'ಧನ್ಯವಾದಗಳು. {student_name} (ತರಗತಿ {class}) ಅವರಿಗಾಗಿ {due_amount} ಸ್ವೀಕರಿಸಲಾಗಿದೆ. ರಸೀದಿ {receipt_no} ಆ್ಯಪ್‌ನ ಶುಲ್ಕ ಪುಟದಲ್ಲಿದೆ.',
    },
  },
  {
    id: 'tpl-monthly-report',
    name: 'Monthly report',
    use: 'When the class teacher publishes the monthly report',
    title: 'Monthly progress report',
    variables: ['student_name', 'class', 'month'],
    bodies: {
      en: "The {month} progress report for {student_name} (Class {class}) is ready. Open Learning → Reports in the app to read the class teacher's remarks.",
      hi: '{student_name} (कक्षा {class}) की {month} की प्रगति रिपोर्ट तैयार है। कक्षा अध्यापक की टिप्पणियाँ पढ़ने के लिए ऐप में Learning → Reports खोलें।',
      kn: '{student_name} (ತರಗತಿ {class}) ಅವರ {month} ಪ್ರಗತಿ ವರದಿ ಸಿದ್ಧವಾಗಿದೆ. ತರಗತಿ ಶಿಕ್ಷಕರ ಅಭಿಪ್ರಾಯಗಳನ್ನು ಓದಲು ಆ್ಯಪ್‌ನಲ್ಲಿ Learning → Reports ತೆರೆಯಿರಿ.',
    },
  },
  {
    id: 'tpl-ptm-invite',
    name: 'PTM invite',
    use: 'When a parent-teacher meeting is scheduled',
    title: 'Parent-teacher meeting',
    variables: ['class', 'date'],
    bodies: {
      en: 'Dear parent, the parent-teacher meeting for Class {class} is on {date}. Book a 15-minute slot with the class teacher from Inbox → Calendar in the app.',
      hi: 'प्रिय अभिभावक, कक्षा {class} की अभिभावक-शिक्षक बैठक {date} को है। ऐप में Inbox → Calendar से कक्षा अध्यापक के साथ 15 मिनट का समय चुनें।',
      kn: 'ಆತ್ಮೀಯ ಪೋಷಕರೇ, ತರಗತಿ {class} ರ ಪೋಷಕ-ಶಿಕ್ಷಕರ ಸಭೆ {date} ರಂದು ನಡೆಯಲಿದೆ. ಆ್ಯಪ್‌ನ Inbox → Calendar ನಿಂದ ತರಗತಿ ಶಿಕ್ಷಕರೊಂದಿಗೆ 15 ನಿಮಿಷಗಳ ಸಮಯವನ್ನು ಕಾಯ್ದಿರಿಸಿ.',
    },
  },
  {
    id: 'tpl-emergency',
    name: 'Emergency',
    use: 'Early closure, weather or safety alerts',
    title: 'Early closure today',
    variables: ['student_name'],
    bodies: {
      en: 'Urgent: because of heavy rain, school closes early today. Please collect {student_name} from the main gate by 1:30 PM. School buses leave at 1:15 PM.',
      hi: 'ज़रूरी सूचना: भारी बारिश के कारण आज विद्यालय जल्दी बंद हो रहा है। कृपया {student_name} को दोपहर 1:30 बजे तक मुख्य द्वार से ले जाएँ। स्कूल बसें 1:15 बजे निकलेंगी।',
      kn: 'ತುರ್ತು ಸೂಚನೆ: ಭಾರೀ ಮಳೆಯ ಕಾರಣ ಇಂದು ಶಾಲೆ ಬೇಗ ಮುಚ್ಚಲಿದೆ. ದಯವಿಟ್ಟು {student_name} ಅವರನ್ನು ಮಧ್ಯಾಹ್ನ 1:30 ರೊಳಗೆ ಮುಖ್ಯ ದ್ವಾರದಿಂದ ಕರೆದುಕೊಂಡು ಹೋಗಿ. ಶಾಲಾ ಬಸ್‌ಗಳು 1:15 ಕ್ಕೆ ಹೊರಡುತ್ತವೆ.',
    },
  },
]

/** Who answers parents' queries by default, and the name replies go out under. Academics goes to the class teacher. */
export const QUERY_TEAM: Record<QueryCategory, { staffId?: string; label: string }> = {
  Fees: { staffId: 'stf-shalini', label: 'Accounts office' },
  Transport: { staffId: 'stf-ramesh', label: 'Transport desk' },
  Academics: { label: 'Class teacher' },
  Other: { staffId: 'stf-ramesh', label: 'Office' },
}

/** The families behind the fixture PTM slots other parents took (ptmTakenSlots), from the teacher's own class. */
function buildTakenBy(): Record<string, { guardianName: string; studentName: string }> {
  const rng = createRng(1212)
  const out: Record<string, { guardianName: string; studentName: string }> = {}
  for (const [staffId, times] of Object.entries(ptmTakenSlots)) {
    const sectionId = sections.find((s) => s.classTeacherId === staffId)?.id
    const pool = students.filter((s) => s.sectionId === sectionId && s.id !== 'stu-rahul' && s.id !== 'stu-ananya')
    const used = new Set<string>()
    for (const time of times) {
      let s = rng.pick(pool)
      while (used.has(s.id) && used.size < pool.length) s = rng.pick(pool)
      used.add(s.id)
      const g = guardians.find((x) => x.id === s.guardianIds[0])
      out[`${staffId}|${time}`] = { guardianName: g?.name ?? 'Parent', studentName: `${s.firstName} ${s.lastName}` }
    }
  }
  return out
}

/** "stf-priya|09:00" → the family that booked it. */
export const ptmTakenBy = buildTakenBy()
