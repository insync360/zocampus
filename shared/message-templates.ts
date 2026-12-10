// The message templates every school starts with (Prompt 8; PRD CORE-7): six templates in English, Hindi, Kannada and
// Telugu.
// One source: the demo school's Communication → Templates (src/mock/data/communication.ts) reads them from here, and
// onboarding seeds them into a new school's message_templates. Variables are written {student_name} in every language.
// The Hindi, Kannada and Telugu were machine-written and still need a native speaker's review (CLAUDE.md). Telugu, like
// Kannada, never puts a case ending straight after a placeholder, so names come after a colon.

export type TemplateLanguage = 'en' | 'hi' | 'kn' | 'te'

export interface DefaultMessageTemplate {
  id: string
  name: string
  /** When it's used, shown on the card. */
  use: string
  title: string
  /** Without braces: "student_name". */
  variables: string[]
  bodies: Record<TemplateLanguage, string>
}

export const DEFAULT_MESSAGE_TEMPLATES: readonly DefaultMessageTemplate[] = [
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
      te: 'ప్రియమైన తల్లిదండ్రులకు, తరగతి {class} విద్యార్థి {student_name} ఈరోజు ({date}) గైర్హాజరుగా నమోదయ్యారు. ఇది మీకు తెలియకపోతే, దయచేసి పాఠశాల కార్యాలయానికి ఫోన్ చేయండి.',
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
      te: 'ప్రియమైన తల్లిదండ్రులకు, విద్యార్థి: {student_name} (తరగతి {class}). {due_amount} రుసుము {due_date} లోగా చెల్లించాలి. యాప్‌లోని ఫీజు పేజీ నుండి లేదా పాఠశాల కౌంటర్ వద్ద చెల్లించండి.',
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
      te: 'ధన్యవాదాలు. {due_amount} అందింది. విద్యార్థి: {student_name} (తరగతి {class}). రసీదు {receipt_no} యాప్‌లోని ఫీజు పేజీలో ఉంది.',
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
      te: '{month} ప్రగతి నివేదిక సిద్ధంగా ఉంది. విద్యార్థి: {student_name} (తరగతి {class}). తరగతి ఉపాధ్యాయుల వ్యాఖ్యలు చదవడానికి యాప్‌లో Learning → Reports తెరవండి.',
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
      te: 'ప్రియమైన తల్లిదండ్రులకు, తరగతి {class} తల్లిదండ్రులు-ఉపాధ్యాయుల సమావేశం {date} న జరుగుతుంది. యాప్‌లోని Inbox → Calendar నుండి తరగతి ఉపాధ్యాయులతో 15 నిమిషాల సమయాన్ని బుక్ చేసుకోండి.',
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
      te: 'అత్యవసరం: భారీ వర్షం కారణంగా ఈరోజు పాఠశాల త్వరగా మూసివేయబడుతుంది. దయచేసి మధ్యాహ్నం 1:30 లోపు ప్రధాన గేటు వద్ద నుండి మీ బిడ్డను తీసుకువెళ్లండి: {student_name}. పాఠశాల బస్సులు 1:15 కి బయలుదేరుతాయి.',
    },
  },
]
