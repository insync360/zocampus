import type { Translation } from '../types'
import type en from '../en/shell'

const kn: Translation<typeof en> = {
  'nav.home': 'ಮುಖಪುಟ',
  'nav.attendance': 'ಹಾಜರಾತಿ',
  'nav.learning': 'ಕಲಿಕೆ',
  'nav.fees': 'ಶುಲ್ಕ',
  'nav.inbox': 'ಇನ್‌ಬಾಕ್ಸ್',
  'nav.today': 'ಇಂದು',
  'nav.class': 'ತರಗತಿ',
  'nav.marks': 'ಅಂಕಗಳು',
  'nav.students': 'ವಿದ್ಯಾರ್ಥಿಗಳು',
  'nav.me': 'ನನ್ನ ಖಾತೆ',
  'nav.academics': 'ಶೈಕ್ಷಣಿಕ',
  'nav.people': 'ಜನರು',
  'nav.money': 'ಹಣಕಾಸು',
  'nav.askAi': 'AI ಕೇಳಿ',

  mainNavigation: 'ಮುಖ್ಯ ಸಂಚರಣೆ',
  expandSidebar: 'ಸೈಡ್‌ಬಾರ್ ತೆರೆಯಿರಿ',
  collapseSidebar: 'ಸೈಡ್‌ಬಾರ್ ಕುಗ್ಗಿಸಿ',
  collapse: 'ಕುಗ್ಗಿಸಿ',
  unreadCount: '{label}, {count} ಓದಿಲ್ಲ',
  unreadTooltip: '{label} · {count} ಓದಿಲ್ಲ',

  viewing: 'ನೋಡುತ್ತಿರುವುದು',
  viewingChild: '{child} ಅವರನ್ನು ನೋಡುತ್ತಿದ್ದೀರಿ. ಮಗುವನ್ನು ಬದಲಿಸಿ',
  yourChildren: 'ನಿಮ್ಮ ಮಕ್ಕಳು',
  showingChild: '{name} ಅವರ ವಿವರ ತೋರಿಸಲಾಗುತ್ತಿದೆ',
  selected: 'ಆಯ್ಕೆಮಾಡಲಾಗಿದೆ',

  academicYear: 'ಶೈಕ್ಷಣಿಕ ವರ್ಷ',
  viewingYear: '{year} ನೋಡುತ್ತಿದ್ದೀರಿ',
  demoYearOnly: 'ಡೆಮೊ ಡೇಟಾ {year} ಕ್ಕೆ ಮಾತ್ರ.',

  searchLabel: 'ಹುಡುಕಿ',
  searchParent: 'ರಸೀದಿಗಳು ಮತ್ತು ಶಿಕ್ಷಕರನ್ನು ಹುಡುಕಿ',
  searchStaff: 'ವಿದ್ಯಾರ್ಥಿಗಳು, ಸಿಬ್ಬಂದಿ, ರಸೀದಿಗಳನ್ನು ಹುಡುಕಿ',
  searchResults: 'ಹುಡುಕಾಟದ ಫಲಿತಾಂಶಗಳು',
  searchNoMatch: '“{query}” ಗೆ ಯಾವುದೂ ಸಿಗಲಿಲ್ಲ. ಹೆಸರು, ಪ್ರವೇಶ ಸಂಖ್ಯೆ ಅಥವಾ ರಸೀದಿ ಸಂಖ್ಯೆಯಿಂದ ಹುಡುಕಿ.',
  'search.students': 'ವಿದ್ಯಾರ್ಥಿಗಳು',
  'search.staff': 'ಸಿಬ್ಬಂದಿ',
  'search.receipts': 'ರಸೀದಿಗಳು',
  opening: '{name} ತೆರೆಯಲಾಗುತ್ತಿದೆ',

  notifications: 'ಅಧಿಸೂಚನೆಗಳು',
  notificationsUnread: 'ಅಧಿಸೂಚನೆಗಳು, {count} ಓದಿಲ್ಲ',
  unread: '{count} ಓದಿಲ್ಲ',
  allCaughtUp: 'ಎಲ್ಲವನ್ನೂ ಓದಿದ್ದೀರಿ',
  nothingNew: 'ಹೊಸದೇನೂ ಇಲ್ಲ. ಸೂಚನೆಗಳು ಮತ್ತು ಅನುಮೋದನೆಗಳು ಇಲ್ಲಿ ಕಾಣಿಸುತ್ತವೆ.',
  markAllRead: 'ಎಲ್ಲವನ್ನೂ ಓದಲಾಗಿದೆ ಎಂದು ಗುರುತಿಸಿ',
  markedRead: 'ಅಧಿಸೂಚನೆಗಳನ್ನು ಓದಲಾಗಿದೆ ಎಂದು ಗುರುತಿಸಲಾಗಿದೆ',
  viewAll: 'ಎಲ್ಲವನ್ನೂ ನೋಡಿ',
  unreadDot: 'ಓದಿಲ್ಲ',

  language: 'ಭಾಷೆ',
  languageSet: 'ಭಾಷೆಯನ್ನು {language} ಗೆ ಬದಲಿಸಲಾಗಿದೆ',
  consoleEnglish: 'ಕನ್ಸೋಲ್ ಸದ್ಯಕ್ಕೆ ಇಂಗ್ಲಿಷ್‌ನಲ್ಲೇ ಇರುತ್ತದೆ. ನಿಮ್ಮ ಆಯ್ಕೆ ಪೋಷಕರ ಮತ್ತು ಸಿಬ್ಬಂದಿ ಪೋರ್ಟಲ್‌ಗಳಿಗೆ ಅನ್ವಯಿಸುತ್ತದೆ.',
  switchRole: 'ಪಾತ್ರ ಬದಲಿಸಿ',
  dev: 'Dev',
  signOut: 'ಸೈನ್ ಔಟ್',
  signedOut: 'ಸೈನ್ ಔಟ್ ಆಗಿದೆ',
  parentOf: '{children} ಅವರ ಪೋಷಕರು',
  and: ' ಮತ್ತು ',

  skipToContent: 'ಮುಖ್ಯ ವಿಷಯಕ್ಕೆ ಹೋಗಿ',

  'role.parent': 'ಪೋಷಕರು',
  'role.teacher': 'ಶಿಕ್ಷಕರು',
  'role.principal': 'ಪ್ರಾಂಶುಪಾಲರು',
  'role.staff': 'ಬೋಧಕೇತರ ಸಿಬ್ಬಂದಿ',
  'role.admin': 'ಆಡಳಿತ',
  'role.accountant': 'ಲೆಕ್ಕಿಗರು',
}

export default kn
