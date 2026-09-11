import type { Translation } from '../types'
import type en from '../en/shell'

const hi: Translation<typeof en> = {
  'nav.home': 'होम',
  'nav.attendance': 'उपस्थिति',
  'nav.learning': 'पढ़ाई',
  'nav.fees': 'फ़ीस',
  'nav.inbox': 'इनबॉक्स',
  'nav.today': 'आज',
  'nav.class': 'कक्षा',
  'nav.marks': 'अंक',
  'nav.students': 'छात्र',
  'nav.me': 'मेरा खाता',
  'nav.academics': 'शैक्षणिक',
  'nav.people': 'लोग',
  'nav.money': 'वित्त',
  'nav.askAi': 'AI से पूछें',

  mainNavigation: 'मुख्य नेविगेशन',
  expandSidebar: 'साइडबार खोलें',
  collapseSidebar: 'साइडबार छोटा करें',
  collapse: 'छोटा करें',
  unreadCount: '{label}, {count} अपठित',
  unreadTooltip: '{label} · {count} अपठित',

  viewing: 'देख रहे हैं',
  viewingChild: '{child} देख रहे हैं। बच्चा बदलें',
  yourChildren: 'आपके बच्चे',
  showingChild: '{name} दिखाया जा रहा है',
  selected: 'चुना गया',

  academicYear: 'शैक्षणिक वर्ष',
  viewingYear: '{year} देख रहे हैं',
  demoYearOnly: 'डेमो डेटा केवल {year} का है।',

  searchLabel: 'खोजें',
  searchParent: 'रसीदें और शिक्षक खोजें',
  searchStaff: 'छात्र, स्टाफ़, रसीदें खोजें',
  searchResults: 'खोज के नतीजे',
  searchNoMatch: '“{query}” के लिए कुछ नहीं मिला। नाम, प्रवेश संख्या या रसीद संख्या से खोजें।',
  'search.students': 'छात्र',
  'search.staff': 'स्टाफ़',
  'search.receipts': 'रसीदें',
  opening: '{name} खुल रहा है',

  notifications: 'सूचनाएँ',
  notificationsUnread: 'सूचनाएँ, {count} अपठित',
  unread: '{count} अपठित',
  allCaughtUp: 'सब पढ़ लिया',
  nothingNew: 'कुछ नया नहीं। सूचनाएँ और स्वीकृतियाँ यहाँ दिखेंगी।',
  markAllRead: 'सभी को पढ़ा हुआ करें',
  markedRead: 'सूचनाएँ पढ़ी हुई मानी गईं',
  viewAll: 'सभी देखें',
  unreadDot: 'अपठित',

  language: 'भाषा',
  languageSet: 'भाषा {language} में बदली गई',
  consoleEnglish: 'कंसोल अभी अंग्रेज़ी में ही रहेगा। आपकी पसंद अभिभावक और स्टाफ़ पोर्टल पर लागू होती है।',
  switchRole: 'भूमिका बदलें',
  dev: 'Dev',
  signOut: 'साइन आउट',
  signedOut: 'साइन आउट हो गया',
  parentOf: '{children} के अभिभावक',
  and: ' और ',

  skipToContent: 'मुख्य सामग्री पर जाएँ',

  'role.parent': 'अभिभावक',
  'role.teacher': 'शिक्षक',
  'role.principal': 'प्रधानाचार्य',
  'role.staff': 'गैर-शिक्षण स्टाफ़',
  'role.admin': 'एडमिन',
  'role.accountant': 'लेखाकार',
}

export default hi
