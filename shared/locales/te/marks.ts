import type { Translation } from '../types'
import type en from '../en/marks'

const te: Translation<typeof en> = {
  // Page (TeacherMarks)
  'empty.noClasses.title': 'ఇంకా తరగతులు కేటాయించలేదు',
  'empty.noClasses.desc': 'ఆఫీసు మిమ్మల్ని టైమ్‌టేబుల్‌లో చేర్చిన తర్వాత మీ తరగతులు, వాటి పరీక్షలు ఇక్కడ కనిపిస్తాయి.',
  backToToday: 'ఈ రోజు పేజీకి తిరిగి వెళ్ళండి',
  'empty.noExams.title': '{section} కి ఇంకా పరీక్షలు లేవు',
  'empty.noExams.desc': 'ఎగ్జామ్ సెల్ షెడ్యూల్ చేసిన తర్వాత పరీక్షలు ఇక్కడ కనిపిస్తాయి.',

  // Selectors
  'select.exam': 'పరీక్ష',
  'select.classSubject': 'తరగతి, సబ్జెక్టు',
  'examStatus.draft': 'డ్రాఫ్ట్',
  'examStatus.marks_entry': 'మార్కుల నమోదు',
  'examStatus.moderation': 'మోడరేషన్‌లో ఉంది',
  'examStatus.published': 'ప్రకటించారు, చూడటానికి మాత్రమే',
  'examStatus.submitted': 'సమర్పించారు',
  'examStatus.moderated': 'మోడరేట్ చేశారు',
  'empty.notInExam.title': '{subject} {exam} లో భాగం కాదు',
  'empty.notInExam.desc': 'మార్కులు నమోదు చేయడానికి లేదా చూడటానికి వేరే పరీక్ష ఎంచుకోండి.',
  'empty.openExam': '{exam} తెరవండి',

  // Header status and actions
  'pill.published': 'ప్రకటించారు',
  'pill.publishedOn': '{date} న ప్రకటించారు',
  'pill.approvedPrincipal': 'ప్రిన్సిపాల్ ఆమోదించారు',
  'pill.moderatedCell': 'ఎగ్జామ్ సెల్ మోడరేట్ చేసింది',
  'pill.awaitingHod': 'సమర్పించారు · HOD కోసం వేచి ఉంది',
  'pill.inModeration': 'మోడరేషన్‌లో ఉంది',
  'pill.notOpen': 'మార్కుల నమోదు ఇంకా తెరవలేదు',
  'pill.unsaved': 'సేవ్ చేయని మార్పులు',
  'pill.notSubmitted': 'సమర్పించలేదు',
  'action.import': 'Excel నుండి ఇంపోర్ట్ చేయండి',
  'action.saveDraft': 'డ్రాఫ్ట్ సేవ్ చేయండి',
  'action.submit': 'మోడరేషన్‌కు సమర్పించండి',

  // Locked banner
  'lock.published': 'తల్లిదండ్రులకు ప్రకటించారు. ఈ మార్కులు చూడటానికి మాత్రమే.',
  'lock.publishedOn': '{date} న తల్లిదండ్రులకు ప్రకటించారు. ఈ మార్కులు చూడటానికి మాత్రమే.',
  'lock.moderatedBy': '{name} పూర్తి చేసి మోడరేట్ చేశారు, {when}. మార్కులు లాక్ అయి ఉంటాయి.',
  'lock.approvedBy': '{name} సమర్పించారు, {when}, {approver} ఆమోదించారు. మార్కులు లాక్ అయి ఉంటాయి.',
  'lock.submittedBy': '{name} సమర్పించారు, {when}. HOD మోడరేట్ చేసే వరకు మార్కులు లాక్ అయి ఉంటాయి.',
  'lock.inModeration': 'ఈ పరీక్ష మోడరేషన్‌లో ఉంది. మార్కులు చూడటానికి మాత్రమే.',
  'lock.notOpen': 'ఈ పరీక్షకు మార్కుల నమోదు ఇంకా తెరవలేదు. ఎగ్జామ్ సెల్ దాన్ని తెరుస్తుంది.',
  'lock.theExamCell': 'ఎగ్జామ్ సెల్',
  'lock.theTeacher': 'టీచర్',
  'lock.thePrincipal': 'ప్రిన్సిపాల్',
  // Prompt 26: what the exam cell or the principal did with the paper: sent it back, or changed marks on it.
  'sentBack.note': '{name} తిరిగి పంపారు, {when}. అవసరమైన మార్కులు మార్చి మళ్ళీ సమర్పించండి.',
  'sentBack.reason': 'కారణం: {reason}',
  'moderated.title': {
    one: 'ఎగ్జామ్ సెల్ ఈ పేపర్‌లో {count} మార్కు మార్చింది',
    other: 'ఎగ్జామ్ సెల్ ఈ పేపర్‌లో {count} మార్కులు మార్చింది',
  },
  'moderated.row': 'రోల్ {roll} · {name}: {from} → {to}',
  'moderated.noMark': 'మార్కు లేదు',
  'moderated.afterPublishing': 'ప్రకటించిన తర్వాత సరిచేశారు',

  // Summary strip
  'summary.aria': 'మార్కుల సారాంశం',
  'summary.max': 'గరిష్ఠ మార్కులు',
  'summary.maxSub': '{subject} పేపర్ · {term}',
  'summary.date': 'పరీక్ష తేదీ',
  'summary.entered': 'నమోదైనవి',
  'summary.enteredOf': '{total} లో {entered} నమోదయ్యాయి',
  'summary.enteredAria': 'నమోదైన మార్కులు',
  'summary.everyone': 'అందరివీ నమోదయ్యాయి',
  'summary.left': '{count} మిగిలాయి',
  'summary.absent': '{count} గైర్హాజరు',
  'summary.toFix': '{count} సరిచేయాలి',
  'summary.average': 'తరగతి సగటు',
  'summary.averageEmpty': 'మార్కులు నమోదు చేస్తున్న కొద్దీ కనిపిస్తుంది',
  'summary.averageSub': '{pct}% · {count} మందికి మార్కులు',

  // Entry table
  keyboardHint:
    'Enter లేదా ↓ తదుపరి విద్యార్థి · ↑ వెనక్కి · Tab తో గైర్హాజరు · టైప్ చేస్తే విలువ మారుతుంది · Excel నుండి కాలమ్ పేస్ట్ చేస్తే కిందికి నిండుతుంది',
  continueFrom: 'రోల్ {roll} నుండి కొనసాగించండి',
  'col.marks': 'మార్కులు ({max} కి)',
  notEntered: 'నమోదు కాలేదు',
  'input.aria': '{name}, రోల్ {roll} మార్కులు, {max} కి',
  'absent.aria': '{name} గైర్హాజరు',
  'table.label': '{label} {exam} మార్కులు',
  'table.empty.title': 'ఈ తరగతిలో విద్యార్థులు లేరు',
  'table.empty.desc': 'సెక్షన్‌లో చేర్చిన తర్వాత విద్యార్థులు ఇక్కడ కనిపిస్తారు.',

  // Validation (grading.ts)
  'error.range': '0 నుండి {max} వరకు నమోదు చేయండి',
  'error.aboveMax': 'గరిష్ఠం {max} కంటే ఎక్కువ',
  'names.more': '{names} +{count} మంది',

  // Toasts
  'toast.pasted': { one: '{count} మార్కు పేస్ట్ చేశారు', other: '{count} మార్కులు పేస్ట్ చేశారు' },
  'toast.pastedRange': 'రోల్ {from} నుండి {to} వరకు',
  'toast.pastedExtra': {
    one: 'అదనంగా ఉన్న {count} విలువను వదిలేశాము',
    other: 'అదనంగా ఉన్న {count} విలువలను వదిలేశాము',
  },
  'toast.fixFirst': { one: 'ముందు {count} మార్కు సరిచేయండి', other: 'ముందు {count} మార్కులు సరిచేయండి' },
  'toast.fixFirstDesc': 'మార్కులు 0 నుండి {max} మధ్య ఉండాలి.',
  'toast.draftSaved': 'డ్రాఫ్ట్ సేవ్ అయింది',
  'toast.submitFailed': 'మార్కులు సమర్పించబడలేదు',
  'toast.saveFailed': 'మార్కులు సేవ్ కాలేదు',
  'toast.draftSavedDesc': '{label} · {total} లో {entered} నమోదయ్యాయి',
  'toast.submitted': 'మార్కులు సమర్పించారు',
  'toast.submittedDesc': '{exam} · {label} · మోడరేషన్ కోసం HOD కి పంపారు',
  'toast.imported': 'సరైన వరుసలు ఇంపోర్ట్ అయ్యాయి',
  'toast.importedDesc': { one: '{count} మార్కు నింపబడింది', other: '{count} మార్కులు నింపబడ్డాయి' },
  'toast.importedSkipped': {
    one: '{count} వరుస వదిలేశాము, దాన్ని చేతితో నమోదు చేయండి',
    other: '{count} వరుసలు వదిలేశాము, వాటిని చేతితో నమోదు చేయండి',
  },

  // Submit dialog
  'submit.title': '{label} కి {exam} మార్కులు సమర్పించాలా?',
  'submit.desc': 'సమర్పించిన తర్వాత మార్కులు లాక్ అయి, మోడరేషన్ కోసం HOD కి వెళ్తాయి.',
  'submit.confirm': 'మార్కులు సమర్పించండి',
  'submit.highest': 'అత్యధికం',
  'submit.lowest': 'అత్యల్పం',
  'submit.counts': '{present} మందికి మార్కులు · {absent} గైర్హాజరు · {total} విద్యార్థులు',

  // Import dialog
  'import.steps.upload': 'అప్‌లోడ్',
  'import.steps.preview': 'ప్రివ్యూ',
  'import.title': 'Excel నుండి మార్కులు ఇంపోర్ట్ చేయండి',
  'import.desc.upload': '{section} లో ప్రతి విద్యార్థికి ఒక వరుస: రోల్, పేరు, {max} కి మార్కులు.',
  'import.desc.preview': '{file} నుండి {rows} వరుసలు చదివాము · {ready} సిద్ధం · {problems} సరిచేయాలి',
  'import.previewAction': 'ప్రివ్యూ',
  'import.importValid': 'సరైన వరుసలు ఇంపోర్ట్ చేయండి ({count})',
  'import.ready': 'ప్రివ్యూకు సిద్ధం',
  'import.removeFile': '{file} తీసివేయండి',
  'import.drop': 'మీ Excel ఫైల్‌ను ఇక్కడ వదలండి',
  'import.browse': 'లేదా ఎంచుకోవడానికి క్లిక్ చేయండి · .xlsx లేదా .csv',
  'import.templateToast': 'టెంప్లేట్ డౌన్‌లోడ్ అయింది',
  'import.readFailed': 'ఫైల్ చదవలేకపోయాము',
  'import.templateDesc': 'Marks-template.xlsx · రోల్, పేరు, మార్కులు',
  'import.template': 'టెంప్లేట్ డౌన్‌లోడ్ చేయండి',
  'import.problemsAria': 'సరిచేయాల్సిన వరుసలు',
  'import.row': 'వరుస {roll}',
  'import.skipped': 'వదిలేశాము',
  'import.caption': '{file} నుండి చదివిన వరుసలు',
  'import.col.name': 'పేరు',
  'import.col.check': 'తనిఖీ',
  'import.pillReady': 'సిద్ధం',
  'import.error.overMax': 'మార్కులు {marks} గరిష్ఠం {max} కంటే ఎక్కువ',
  'import.error.notFound': 'రోల్ {roll} కనిపించలేదు',
  'import.error.duplicate': 'రోల్ {roll} ఒకటి కంటే ఎక్కువసార్లు ఉంది',
  'import.error.blank': 'రోల్ {roll} కి మార్కులు లేవు',
  'import.error.notAMark': '{value} 0 నుండి {max} మధ్య మార్కు కాదు',
  // Native app Phase 2 (staff app): the Marks tab on the phone.
  'native.staff.marks.pickExam': 'పరీక్ష',
  'native.staff.marks.pickPaper': 'తరగతి, సబ్జెక్టు',
  'native.staff.marks.noPapers.title': '{exam} లో మీకు పేపర్లు లేవు',
  'native.staff.marks.noPapers.desc':
    'ఎగ్జామ్ సెల్ పరీక్షకు జోడించిన తర్వాత మీరు బోధించే తరగతి-సబ్జెక్టులు ఇక్కడ కనిపిస్తాయి.',
  'native.staff.marks.paperMeta': '{date} · {total} లో {entered} నమోదయ్యాయి · {max} కి',
  'native.staff.marks.back': 'అన్ని పేపర్లు',
  'native.staff.marks.needsNetwork':
    'మార్కులు సర్వర్‌లో సేవ్ అవుతాయి, కాబట్టి సేవ్ చేయడానికి, సమర్పించడానికి ఇంటర్నెట్ కనెక్షన్ అవసరం.',
  'native.staff.marks.error.offline':
    'కనెక్షన్ లేదు. మీ మార్కులు ఇంకా ఈ స్క్రీన్‌పైనే ఉన్నాయి. ఆన్‌లైన్‌లోకి వచ్చాక మళ్ళీ ప్రయత్నించండి.',
  'native.staff.marks.error.locked': 'మీరు మార్చుతుండగా ఈ పేపర్ లాక్ అయింది. దాన్ని మళ్ళీ లోడ్ చేశాము.',
  'native.staff.marks.error.invalid': 'సర్వర్ కొన్ని మార్కులను అంగీకరించలేదు. ఎరుపు రంగులో ఉన్న వరుసలను చూడండి.',
  'native.staff.marks.error.generic': 'ఏదో పొరపాటు జరిగింది. మళ్ళీ ప్రయత్నించండి.',
  'native.staff.marks.leave.title': 'సేవ్ చేయని మార్కులతో వెళ్ళిపోవాలా?',
  'native.staff.marks.leave.desc':
    'మీరు టైప్ చేసిన మార్కులు ఇంకా సేవ్ కాలేదు. మార్చడం కొనసాగించండి, లేదా వాటిని వదిలేయండి.',
  'native.staff.marks.leave.keep': 'మార్చడం కొనసాగించండి',
  'native.staff.marks.leave.discard': 'వదిలేయండి',
}

export default te
