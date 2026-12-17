import type { Translation } from '../types'
import type en from '../en/shell'

const te: Translation<typeof en> = {
  'nav.admissions': 'అడ్మిషన్లు',
  'nav.staff': 'సిబ్బంది',
  'nav.timetable': 'టైమ్‌టేబుల్',
  'nav.exams': 'పరీక్షలు',
  'nav.communication': 'సమాచారం',
  'nav.expenses': 'ఖర్చులు',
  'nav.payroll': 'జీతాలు',
  'nav.transport': 'రవాణా',
  'nav.library': 'లైబ్రరీ',
  'nav.gate': 'గేట్',
  'nav.hostel': 'వసతి గృహం',
  'nav.reports': 'నివేదికలు',
  'nav.home': 'హోమ్',
  'nav.attendance': 'హాజరు',
  'nav.learning': 'చదువు',
  'nav.fees': 'ఫీజు',
  'nav.inbox': 'ఇన్‌బాక్స్',
  'nav.today': 'ఈ రోజు',
  'nav.class': 'తరగతి',
  'nav.marks': 'మార్కులు',
  'nav.students': 'విద్యార్థులు',
  'nav.me': 'నా ఖాతా',
  'nav.academics': 'విద్యా వ్యవహారాలు',
  'nav.people': 'వ్యక్తులు',
  'nav.money': 'డబ్బు',
  'nav.askAi': 'AI ని అడగండి',
  'nav.more': 'మరిన్ని',
  'nav.moreMenu': 'మరిన్ని పేజీలు',

  openMenu: 'మెనూ తెరవండి',
  mainNavigation: 'ప్రధాన నావిగేషన్',
  expandSidebar: 'సైడ్‌బార్ విస్తరించండి',
  collapseSidebar: 'సైడ్‌బార్ కుదించండి',
  collapse: 'కుదించండి',
  unreadCount: '{label}, {count} చదవనివి',
  unreadTooltip: '{label} · {count} చదవనివి',

  viewing: 'చూస్తున్నది',
  viewingChild: '{child} వివరాలు చూస్తున్నారు. పిల్లలను మార్చండి',
  yourChildren: 'మీ పిల్లలు',
  showingChild: '{name} వివరాలు చూపిస్తున్నాము',
  selected: 'ఎంచుకున్నారు',

  academicYear: 'విద్యా సంవత్సరం',
  viewingYear: '{year} చూస్తున్నారు',
  demoYearOnly: 'డెమో డేటా {year} కి మాత్రమే.',

  // Prompt 34: the school's real years in the year select, and the banner while another year than the current one is
  // in view ({year} is a label such as 2026-27).
  'year.current': 'ప్రస్తుత సంవత్సరం',
  'year.archived': 'ఆర్కైవ్ చేయబడింది',
  'year.upcoming': 'ఇంకా ప్రారంభం కాలేదు',
  'year.past': 'గత సంవత్సరం',
  'yearBanner.archived':
    '{year} ఆర్కైవ్ చేయబడింది: మీరు చూడగలరు, మార్చలేరు. ఫీజు వసూలు చేయడానికి లేదా మార్చడానికి {current} కి మారండి.',
  'yearBanner.past':
    '{year} గత సంవత్సరం: మీరు చూడగలరు, మార్చలేరు. ఫీజు వసూలు చేయడానికి లేదా మార్చడానికి {current} కి మారండి.',
  'yearBanner.upcoming':
    'మీరు {year} ని సిద్ధం చేస్తున్నారు. ఇది ఇంకా ప్రారంభం కాలేదు: దీని సెటప్ (కొత్త అడ్మిషన్లు, విద్యార్థుల తరగతులు, ఫీజు నిర్మాణం, టైమ్‌టేబుల్, సెలవులు) మాత్రమే మార్చవచ్చు.',
  'yearBanner.other': 'మీరు {year} చూస్తున్నారు.',
  'yearBanner.back': '{year} కి తిరిగి వెళ్ళండి',
  'yearBanner.backToCurrent': 'ప్రస్తుత సంవత్సరానికి తిరిగి వెళ్ళండి',
  'yearBanner.readOnly': 'చూడటానికి మాత్రమే',
  'yearLock.upcoming': '{year} ఇంకా ప్రారంభం కాలేదు: అది ప్రారంభమైన తర్వాత ఇది చేయవచ్చు.',
  'yearLock.archivedNoCurrent': '{year} ఆర్కైవ్ చేయబడింది. మార్పులు చేయడానికి ప్రస్తుత సంవత్సరానికి మారండి.',
  'yearLock.archived': '{year} ఆర్కైవ్ చేయబడింది. మార్పులు చేయడానికి {current} కి మారండి.',
  'yearBanner.archivedNoCurrent':
    '{year} ఆర్కైవ్ చేయబడింది: మీరు చూడగలరు, మార్చలేరు. ఫీజు వసూలు చేయడానికి లేదా మార్చడానికి ప్రస్తుత సంవత్సరానికి మారండి.',

  searchLabel: 'వెతకండి',
  searchParent: 'రసీదులు, టీచర్లను వెతకండి',
  searchStaff: 'విద్యార్థులు, సిబ్బంది, రసీదులను వెతకండి',
  searchResults: 'వెతుకులాట ఫలితాలు',
  searchNoMatch: '“{query}” కి ఏమీ దొరకలేదు. పేరు, అడ్మిషన్ నంబర్ లేదా రసీదు నంబర్‌తో ప్రయత్నించండి.',
  'search.students': 'విద్యార్థులు',
  'search.staff': 'సిబ్బంది',
  'search.receipts': 'రసీదులు',
  opening: '{name} తెరుస్తున్నాము',

  notifications: 'నోటిఫికేషన్లు',
  notificationsUnread: 'నోటిఫికేషన్లు, {count} చదవనివి',
  unread: '{count} చదవనివి',
  allCaughtUp: 'అన్నీ చదివారు',
  nothingNew: 'కొత్తగా ఏమీ లేదు. నోటీసులు, ఆమోదాలు ఇక్కడ కనిపిస్తాయి.',
  markAllRead: 'అన్నీ చదివినట్లు గుర్తించండి',
  markedRead: 'నోటిఫికేషన్లు చదివినట్లు గుర్తించబడ్డాయి',
  markReadFailed: 'చదివినట్లు గుర్తించలేకపోయాము. మళ్ళీ ప్రయత్నించండి.',
  viewAll: 'అన్నీ చూడండి',
  unreadDot: 'చదవలేదు',
  'notice.leave': '{name} {type} కోరారు',
  'notice.payment': '{name} నుండి {amount} అందింది',
  'notice.marksPending': '{exam}: {classes} కు {subject} మార్కులు పెండింగ్‌లో ఉన్నాయి',
  // Prompt 15: written by the server (shared/notifications.ts PUSH_TEXT has the same text for the push).
  'notice.absent': '{date} న గైర్హాజరుగా నమోదు చేయబడింది: {name}',
  // Prompt 21: the admins' monthly messaging cap warning (shared/notifications.ts PUSH_TEXT, same text).
  'notice.messagingCap': 'SMS, WhatsApp ఈ నెల పరిమితిలో {percent}% వాడేశాయి (పరిమితి: {cap})',
  // Prompt 22: a circular's bell item. Its title is data, shown as written (PUSH_TEXT has the same body).
  'notice.circular': '{title}',
  // Prompt 24: new homework for the parent's child, and a nudge to a teacher (PUSH_TEXT has the same bodies).
  'notice.homework': '{subject}: {title}',
  'notice.syllabusNudge': 'దయచేసి సిలబస్ పురోగతిని అప్‌డేట్ చేయండి: {class}',
  // Prompt 23: a new message in a parent ↔ teacher thread (PUSH_TEXT has the same body). Never the message itself.
  'notice.message': 'కొత్త సందేశం: {name}',
  // Prompt 26: an exam's results are out for the parent's child (PUSH_TEXT has the same body). Never a mark.
  'notice.results': '{exam} ఫలితాలు వచ్చాయి: {name}',
  'notice.feeReminder': 'స్కూల్ ఫీజు {amount} గడువు దాటింది: {name}',
  // Prompt 19: an online fee payment (the push text in shared/notifications.ts is the same).
  'notice.feePaid': '{amount} అందింది. విద్యార్థి: {name}. రసీదు {receipt}',
  'notice.feePaymentFailed': '{amount} చెల్లింపు జరగలేదు. విద్యార్థి: {name}. ఫీజులో ఏమీ మారలేదు',
  'notice.feePaymentHeld': 'స్కూల్ ఆఫీసు {amount} చెల్లింపును పరిశీలిస్తోంది. విద్యార్థి: {name}',
  // Prompt 28: staff leave and claims, written by the server (PUSH_TEXT has the same bodies). {type} is the
  // leave type's code (CL); never the reason.
  'notice.leaveApproved': '{date} నుండి మీ {type} సెలవు ఆమోదించబడింది',
  'notice.leaveRejected': '{date} నుండి మీ {type} సెలవు ఆమోదించబడలేదు',
  'notice.leaveCancelled': '{date} నుండి మీ {type} సెలవును స్కూల్ ఆఫీసు రద్దు చేసింది',
  'notice.claim': '{amount} క్లెయిమ్ సమర్పించారు: {name}',
  'notice.claimApproved': '{amount} విలువైన మీ క్లెయిమ్ {number} ఆమోదించబడింది',
  'notice.claimRejected': '{amount} విలువైన మీ క్లెయిమ్ {number} ఆమోదించబడలేదు',
  'notice.claimPaid': '{amount} విలువైన మీ క్లెయిమ్ {number} చెల్లించబడింది',
  // Prompt 29: the same words as the push (PUSH_TEXT); the bell writes {monthName} in the reader's language from the
  // month the notice carries ("2026-09" → "September 2026"). Never an amount.
  'notice.payslip': '{monthName} నెల మీ పేస్లిప్ సిద్ధంగా ఉంది',
  'notice.supportRequest': 'ZoCampus సపోర్ట్ బృందం మీ స్కూల్ వివరాలు చూడటానికి అనుమతి కోరుతోంది: {name}',
  'notice.supportBreakGlass':
    'ZoCampus సపోర్ట్ బృందం ఆమోదం కోసం ఆగకుండా మీ స్కూల్‌కు చూడటానికి-మాత్రమే యాక్సెస్ తెరిచింది: {name}',
  'notice.ticketReply': 'ZoCampus సపోర్ట్ టికెట్ {number} కి సమాధానం ఇచ్చింది',
  'notice.ticketResolved': 'టికెట్ {number} పరిష్కరించబడినట్లు గుర్తించబడింది',
  'notice.admissionsAssigned': 'కలవాల్సిన కొత్త కుటుంబాలు: {count}',
  // Launch fix: a child's leave request decided by the class teacher (PUSH_TEXT has the same bodies). Never the reason.
  'notice.studentLeaveApproved': '{date} నుండి సెలవు ఆమోదించబడింది: {name}',
  'notice.studentLeaveDeclined': '{date} నుండి సెలవు ఆమోదించబడలేదు: {name}',
  'notice.hostelAbsent': '{date} న హాస్టల్ హాజరులో గైర్హాజరుగా నమోదు చేయబడింది: {firstName}',

  language: 'భాష',
  languageSet: 'భాష మార్చబడింది: {language}',
  consoleEnglish:
    'కన్సోల్ ప్రస్తుతానికి ఇంగ్లీష్‌లోనే ఉంటుంది. మీ ఎంపిక తల్లిదండ్రులు, సిబ్బంది పోర్టల్‌లకు వర్తిస్తుంది.',
  switchRole: 'పాత్ర మార్చండి',
  dev: 'Dev',
  help: 'సహాయం & సపోర్ట్',
  signOut: 'సైన్ అవుట్',
  signedOut: 'సైన్ అవుట్ అయ్యారు',
  parentOf: '{children} తల్లిదండ్రులు',
  and: ' మరియు ',

  installApp: 'యాప్ ఇన్‌స్టాల్ చేయండి',
  installHint: 'ZoCampus ఇన్‌స్టాల్ చేయడానికి బ్రౌజర్ మెనూ తెరిచి “Add to Home screen” ఎంచుకోండి.',
  installed: 'ZoCampus ఇన్‌స్టాల్ అయింది',

  // Prompt 15: device notifications (after sign-in) and installing the app for alerts (parents).
  'push.title': 'ఈ పరికరంలో అలర్ట్‌లు పొందండి',
  'push.body': 'గైర్హాజరు, స్కూల్ నోటీసుల గురించి వెంటనే తెలుసుకోవడానికి నోటిఫికేషన్లు ఆన్ చేయండి.',
  'push.allow': 'నోటిఫికేషన్లు ఆన్ చేయండి',
  'push.later': 'ఇప్పుడు వద్దు',
  'push.enabled': 'నోటిఫికేషన్లు ఆన్ అయ్యాయి',
  'push.blocked': 'ఈ సైట్‌కు నోటిఫికేషన్లు బ్లాక్ చేయబడ్డాయి. మీ బ్రౌజర్ సెట్టింగ్స్‌లో వాటిని అనుమతించవచ్చు.',
  'push.failed': 'నోటిఫికేషన్లు ఆన్ చేయలేకపోయాము. కాసేపటి తర్వాత మళ్ళీ ప్రయత్నించండి.',
  'install.title': 'అలర్ట్‌ల కోసం యాప్ ఇన్‌స్టాల్ చేయండి',
  'install.body': 'యాప్ మూసి ఉన్నా, ఈ పరికరంలో గైర్హాజరు అలర్ట్‌లు, నోటీసులు పొందండి.',
  'install.button': 'యాప్ ఇన్‌స్టాల్ చేయండి',
  'install.iosBody':
    'iPhone లో: Share నొక్కి, తర్వాత “Add to Home Screen” ఎంచుకోండి. అలర్ట్‌లు పొందడానికి హోమ్ స్క్రీన్ నుండి యాప్ తెరవండి.',
  'install.dismiss': 'మూసివేయండి',
  // Prompt 38: staff get the banner too; the Play listing once the app is public; moving to a new version.
  'install.staffBody': 'యాప్ మూసి ఉన్నా, ఈ పరికరంలో స్కూల్ నోటీసులు పొందండి.',
  'install.playBody': 'యాప్ మూసి ఉన్నా ఫోన్‌లో అలర్ట్‌లు పొందడానికి Google Play నుండి {app} యాప్ తీసుకోండి.',
  'install.playButton': 'Google Play తెరవండి',
  'install.iosHint': 'iPhone లో: Share నొక్కి, తర్వాత “Add to Home Screen” ఎంచుకోండి.',
  'update.title': 'అప్‌డేట్ అందుబాటులో ఉంది',
  'update.body': 'యాప్ కొత్త వెర్షన్ సిద్ధంగా ఉంది. అప్‌డేట్‌కు కొద్ది క్షణాలే పడుతుంది.',
  'update.action': 'అప్‌డేట్ చేయండి',
  'update.updating': 'అప్‌డేట్ అవుతోంది…',

  skipToContent: 'ముఖ్య విషయానికి వెళ్ళండి',

  'role.parent': 'తల్లిదండ్రులు',
  'role.teacher': 'టీచర్',
  'role.principal': 'ప్రిన్సిపాల్',
  'role.staff': 'బోధనేతర సిబ్బంది',
  'role.admin': 'అడ్మిన్',
  'role.accountant': 'అకౌంటెంట్',
  'role.front_office': 'ఫ్రంట్ ఆఫీస్',
  'role.counsellor': 'కౌన్సెలర్',
  'role.sales_executive': 'సేల్స్ ఎగ్జిక్యూటివ్',
  'role.warden': 'వార్డెన్',
  switchToRole: 'పాత్ర మార్చండి: {role}',
  roleSwitched: 'ప్రస్తుత పాత్ర: {role}',

  'suspended.title': 'ఈ స్కూల్ చూడటానికి మాత్రమే',
  'suspended.body':
    'స్కూల్ ZoCampus ఖాతా నిలిపివేయబడింది. మీరు అన్నీ చూడగలరు, కానీ ఖాతా తిరిగి ప్రారంభమయ్యే వరకు మార్పులు సేవ్ చేయలేరు.',

  'testMode.title.uat': 'టెస్ట్ మోడ్: ఈ స్కూల్ UAT దశలో ఉంది',
  'testMode.title.handover': 'టెస్ట్ మోడ్: ఈ స్కూల్ అప్పగింత జరుగుతోంది',
  'testMode.title.training': 'టెస్ట్ మోడ్: ఇది శిక్షణ శాండ్‌బాక్స్',
  'testMode.body':
    'సందేశాలు టెస్ట్ జాబితాకు మాత్రమే వెళ్తాయి, చెల్లింపులు టెస్ట్ చెల్లింపులు. ఇక్కడి నుండి ఏదీ తల్లిదండ్రులకు చేరదు, నిజమైన డబ్బు కూడా కదలదు.',
  'testMode.openHandover': 'అప్పగింత తెరవండి',
  // Prompt 33: incident and maintenance banners (the notice's title and its updates are data, shown as written).
  'banner.maintenance.scheduled':
    'ప్రణాళికాబద్ధమైన నిర్వహణ: {title}. {day}, {start} నుండి {end} వరకు. ఈ సమయంలో ZoCampus కొద్దిసేపు అందుబాటులో ఉండకపోవచ్చు.',
  'banner.maintenance.inProgress':
    'నిర్వహణ జరుగుతోంది: {title}. సుమారు {end} వరకు కొన్ని పనులు నెమ్మదిగా ఉండవచ్చు లేదా అందుబాటులో ఉండకపోవచ్చు.',
  'banner.incident': 'ఒక సమస్యను పరిశీలిస్తున్నాము: {title}.',
  'banner.statusPage': 'స్టేటస్ పేజీ',
  'banner.dismiss': 'ఈ నోటీసును దాచండి',
  'banner.more': '+{count} మరిన్ని',
  'banner.allTitle': 'ZoCampus నుండి నోటీసులు',
  // Native app (Phase 1): More and Privacy.
  'native.more.profile': 'మీ వివరాలు',
  'native.more.phone': 'ఫోన్',
  'native.more.noPhone': 'నమోదు కాలేదు',
  'native.more.children': 'మీ పిల్లలు',
  'native.more.noChildren': 'మీ నంబర్‌కు ఇంకా ఏ పిల్లలూ లింక్ కాలేదు.',
  'native.more.privacyHint': 'మీ ఎంపికలు, మీ అభ్యర్థనలు, స్కూల్‌లో ఎవరిని సంప్రదించాలి.',
  'native.more.helpHint': 'స్కూల్ సహాయ పేజీ మీ బ్రౌజర్‌లో తెరుచుకుంటుంది.',
  'native.more.version': 'వెర్షన్ {version}',
  'native.more.back': 'వెనక్కి',
  'native.more.offline': 'దీనికి ఇంటర్నెట్ కనెక్షన్ అవసరం. ఆన్‌లైన్‌లోకి వచ్చాక మళ్ళీ ప్రయత్నించండి.',
  // Parent redesign (Dec 2026): the tab header and Profile & settings.
  'native.parent.greeting.morning': 'శుభోదయం',
  'native.parent.greeting.afternoon': 'శుభ మధ్యాహ్నం',
  'native.parent.greeting.evening': 'శుభ సాయంత్రం',
  'native.parent.profileTitle': 'ప్రొఫైల్, సెట్టింగ్‌లు',
  'native.parent.switchChild': 'మార్చండి',
  'native.parent.applyLeaveFor': '{child} కోసం సెలవు దరఖాస్తు',
  'native.lock.title': 'ZoCampus లాక్ అయింది',
  'native.lock.hint': 'యాప్ తెరవడానికి మీ వేలిముద్ర, ముఖం, లేదా ఫోన్ PIN లేదా ప్యాటర్న్ ఉపయోగించండి.',
  'native.lock.prompt': 'ZoCampus అన్‌లాక్ చేయండి',
  'native.lock.confirm': 'వేలిముద్ర లేదా ముఖంతో అన్‌లాక్ ఆన్ చేయడానికి నిర్ధారించండి',
  'native.lock.unlock': 'అన్‌లాక్ చేయండి',
  'native.lock.tryAgain': 'మళ్ళీ ప్రయత్నించండి',
  'native.lock.setting': 'వేలిముద్ర లేదా ముఖంతో అన్‌లాక్',
  'native.lock.settingHint': 'యాప్ తెరిచినప్పుడు వేలిముద్ర, ముఖం లేదా ఫోన్ PIN అడగాలి.',
  'native.lock.notOn': 'వేలిముద్ర లేదా ముఖంతో అన్‌లాక్ ఆన్ కాలేదు.',
  'native.lock.turnedOff': 'వేలిముద్ర లేదా ముఖంతో అన్‌లాక్ ఆఫ్ చేయబడింది. ఈ ఫోన్‌లో వేలిముద్ర లేదా ముఖం సెటప్ చేయలేదు.',
  // Native app (Phase 3): a school web link for another school (app/link-other-school.tsx).
  'native.links.otherSchool.title': 'వేరే స్కూల్ లింక్',
  'native.links.otherSchool.body': 'ఈ లింక్ ఈ స్కూల్‌కు చెందినది: {school}. మీరు సైన్ ఇన్ అయిన స్కూల్: {current}.',
  'native.links.otherSchool.open': 'బ్రౌజర్‌లో తెరవండి',
  'native.links.otherSchool.back': 'ఇప్పుడు వద్దు',
}

export default te
