import type { Dict } from '../types'

/** The app shell: sidebar, top bar, search, notifications, user menu. */
export default {
  'nav.home': 'Home',
  'nav.attendance': 'Attendance',
  'nav.learning': 'Learning',
  'nav.fees': 'Fees',
  'nav.inbox': 'Inbox',
  'nav.today': 'Today',
  'nav.class': 'Class',
  'nav.marks': 'Marks',
  'nav.students': 'Students',
  'nav.me': 'Me',
  'nav.academics': 'Academics',
  'nav.people': 'People',
  'nav.money': 'Money',
  'nav.askAi': 'Ask AI',
  'nav.more': 'More',
  'nav.moreMenu': 'More pages',

  openMenu: 'Open menu',
  mainNavigation: 'Main navigation',
  expandSidebar: 'Expand sidebar',
  collapseSidebar: 'Collapse sidebar',
  collapse: 'Collapse',
  unreadCount: '{label}, {count} unread',
  unreadTooltip: '{label} · {count} unread',

  viewing: 'Viewing',
  viewingChild: 'Viewing {child}. Switch child',
  yourChildren: 'Your children',
  showingChild: 'Showing {name}',
  selected: 'Selected',

  academicYear: 'Academic year',
  viewingYear: 'Viewing {year}',
  demoYearOnly: 'Demo data covers {year} only.',

  // Prompt 34: the school's real years in the year select, and the banner while another year than the current one is
  // in view ({year} is a label such as 2026-27).
  'year.current': 'current',
  'year.archived': 'archived',
  'year.upcoming': 'not started',
  'year.past': 'past year',
  'yearBanner.archived': 'You are looking at {year}. It is archived: nothing can be changed.',
  'yearBanner.past': 'You are looking at {year}. It is a past year: nothing can be changed.',
  'yearBanner.upcoming': 'You are setting up {year}. It has not started yet: only its setup (new admissions and students’ classes, fee structures, timetable, holidays) can be changed.',
  'yearBanner.other': 'You are looking at {year}.',
  'yearBanner.back': 'Back to {year}',
  'yearBanner.backToCurrent': 'Back to the current year',

  searchLabel: 'Search',
  searchParent: 'Search receipts and teachers',
  searchStaff: 'Search students, staff, receipts',
  searchResults: 'Search results',
  searchNoMatch: 'No matches for “{query}”. Try a name, admission number or receipt number.',
  'search.students': 'Students',
  'search.staff': 'Staff',
  'search.receipts': 'Receipts',
  opening: 'Opening {name}',

  notifications: 'Notifications',
  notificationsUnread: 'Notifications, {count} unread',
  unread: '{count} unread',
  allCaughtUp: 'All caught up',
  nothingNew: 'Nothing new. Notices and approvals will appear here.',
  markAllRead: 'Mark all as read',
  markedRead: 'Notifications marked as read',
  markReadFailed: 'Couldn’t mark as read. Try again.',
  viewAll: 'View all',
  unreadDot: 'Unread',
  'notice.leave': '{name} requested {type}',
  'notice.payment': '{amount} received from {name}',
  'notice.marksPending': '{exam}: {subject} marks pending for {classes}',
  // Prompt 15: written by the server (shared/notifications.ts PUSH_TEXT has the same text for the push).
  'notice.absent': '{name} was marked absent on {date}',
  // Prompt 21: the admins' monthly messaging cap warning (shared/notifications.ts PUSH_TEXT, same text).
  'notice.messagingCap': 'SMS and WhatsApp have used {percent}% of this month’s cap ({cap})',
  // Prompt 22: a circular's bell item. Its title is data, shown as written (PUSH_TEXT has the same body).
  'notice.circular': '{title}',
  // Prompt 24: new homework for the parent's child, and a nudge to a teacher (PUSH_TEXT has the same bodies).
  'notice.homework': '{subject}: {title}',
  'notice.syllabusNudge': 'Please update syllabus progress for {class}',
  // Prompt 23: a new message in a parent ↔ teacher thread (PUSH_TEXT has the same body). Never the message itself.
  'notice.message': 'New message from {name}',
  // Prompt 26: an exam's results are out for the parent's child (PUSH_TEXT has the same body). Never a mark.
  'notice.results': '{exam} results are out for {name}',
  'notice.feeReminder': '{amount} of school fees is overdue for {name}',
  // Prompt 19: an online fee payment (the push text in shared/notifications.ts is the same).
  'notice.feePaid': '{amount} received for {name}. Receipt {receipt}',
  'notice.feePaymentFailed': 'The payment of {amount} for {name} did not go through. Nothing was charged to the fees',
  'notice.feePaymentHeld': 'The school office is checking a payment of {amount} for {name}',
  // Prompt 28: staff leave and claims, written by the server (PUSH_TEXT has the same bodies). {type} is the
  // leave type's code (CL); never the reason.
  'notice.leaveApproved': 'Your {type} leave from {date} was approved',
  'notice.leaveRejected': 'Your {type} leave from {date} was not approved',
  'notice.leaveCancelled': 'Your {type} leave from {date} was cancelled by the school office',
  'notice.claim': '{name} submitted a claim of {amount}',
  'notice.claimApproved': 'Your claim {number} of {amount} was approved',
  'notice.claimRejected': 'Your claim {number} of {amount} was not approved',
  'notice.claimPaid': 'Your claim {number} of {amount} was paid',
  // Prompt 29: the same words as the push (PUSH_TEXT); the bell writes {monthName} in the reader's language from the
  // month the notice carries ("2026-09" → "September 2026"). Never an amount.
  'notice.payslip': 'Your payslip for {monthName} is ready',
  'notice.supportRequest': '{name} from School OS support asks to view your school',
  'notice.supportBreakGlass': '{name} from School OS support opened read-only access to your school without waiting for approval',
  'notice.ticketReply': 'School OS support replied to ticket {number}',
  'notice.ticketResolved': 'Ticket {number} was marked resolved',

  language: 'Language',
  languageSet: 'Language changed to {language}',
  consoleEnglish: 'The console stays in English for now. Your choice applies to the parent and staff portals.',
  switchRole: 'Switch role',
  dev: 'Dev',
  help: 'Help & support',
  signOut: 'Sign out',
  signedOut: 'Signed out',
  parentOf: 'Parent of {children}',
  and: ' and ',

  installApp: 'Install app',
  installHint: 'Open your browser menu and choose “Add to Home screen” to install School OS.',
  installed: 'School OS installed',

  // Prompt 15: device notifications (after sign-in) and installing the app for alerts (parents).
  'push.title': 'Get alerts on this device',
  'push.body': 'Turn on notifications to hear about absences and school notices as they happen.',
  'push.allow': 'Turn on notifications',
  'push.later': 'Not now',
  'push.enabled': 'Notifications turned on',
  'push.blocked': 'Notifications are blocked for this site. You can allow them in your browser settings.',
  'push.failed': 'Couldn’t turn on notifications. Try again later.',
  'install.title': 'Install the app for alerts',
  'install.body': 'Get absence alerts and notices on your phone, even when the app is closed.',
  'install.button': 'Install app',
  'install.iosBody': 'On iPhone: tap Share, then “Add to Home Screen”. Open School OS from your home screen to get alerts.',
  'install.dismiss': 'Dismiss',

  skipToContent: 'Skip to content',

  'role.parent': 'Parent',
  'role.teacher': 'Teacher',
  'role.principal': 'Principal',
  'role.staff': 'Non-teaching staff',
  'role.admin': 'Admin',
  'role.accountant': 'Accountant',
  'role.front_office': 'Front office',
  'role.counsellor': 'Counsellor',
  switchToRole: 'Switch to {role}',
  roleSwitched: 'Now working as: {role}',

  'suspended.title': 'This school is read-only',
  'suspended.body': "The school's School OS account is suspended. You can view everything, but changes can't be saved until it is resumed.",

  'testMode.title.uat': 'Test mode: this school is in UAT',
  'testMode.title.handover': 'Test mode: this school is being handed over',
  'testMode.title.training': 'Test mode: this is a training sandbox',
  'testMode.body': 'Messages go only to the test list, and payments are test payments. Nothing here reaches parents or moves real money.',
  'testMode.openHandover': 'Open the handover',
  // Prompt 33: incident and maintenance banners (the notice's title and its updates are data, shown as written).
  'banner.maintenance.scheduled': 'Planned maintenance: {title}. {day}, {start} to {end}. School OS may be unavailable for a short time.',
  'banner.maintenance.inProgress': 'Maintenance in progress: {title}. Some things may be slow or unavailable until about {end}.',
  'banner.incident': 'We’re looking into a problem: {title}.',
  'banner.statusPage': 'Status page',
  'banner.dismiss': 'Hide this notice',
  'banner.more': '+{count} more',
  'banner.allTitle': 'Notices from School OS',
} satisfies Dict
