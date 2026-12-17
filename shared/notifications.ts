// Notifications and web push (Prompt 15; PRD COM-2, ATT-8). Pure rules and contracts shared by the API and the app.
//
// A notification is one row per person (server table `notifications`): the bell lists them, and the same item goes out
// as a web push to each of the person's signed-in devices, through the message gateway (channel "push"), in the
// person's language. The bell translates the title on the client (shell locale, `titleKey` + `titleVars`), the push is
// rendered on the server from PUSH_TEXT below; a test keeps the two texts identical.
//
// Push payloads carry only what the person sees in the app for that item: the title, one sentence, and an app path to
// open. Never a phone number, an address or anything about another family.
import { formatDayMonth, parseISODate, type FormatLang } from './format'
import type { ModuleKey } from './modules'

// ── Contract ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The notification kinds the server writes, as their shell locale key (src/locales/<lang>/shell.ts). notice.messagingCap
 * (Prompt 21, COM-4): the school's admins, once a month, when SMS and WhatsApp reach 80% of the monthly cap (in-app
 * only, never pushed). notice.circular (Prompt 22, COM-1): a circular for the person (its title is data, shown as
 * written), in the bell and pushed to their devices. notice.message (Prompt 23, COM-6): a new message in a parent ↔
 * teacher thread, for the other side, in the bell and pushed. It names who wrote, never what they wrote.
 * notice.homework (Prompt 24, COM-8): new homework for the person's child's class (its title and subject are data).
 * notice.syllabusNudge (Prompt 24): the principal or the office asks a teacher to update a class-subject's syllabus
 * progress. notice.results (Prompt 26, ACA-5): an exam's results are out (or a report card was reissued) for the
 * person's child. It names the child and the exam, never a mark. notice.feeReminder (Prompt 20, FEE-9): fees are
 * overdue for the person's child: the child's first name and the amount overdue when it was sent, in the bell and
 * pushed. Only ever written for the child's own guardians. notice.feePaid, notice.feePaymentFailed and
 * notice.feePaymentHeld (Prompt 19, FEE-8): an online fee payment was received (with its receipt number), failed at
 * the gateway, or is being checked by the school office; for the student's family, in the bell and pushed. They carry
 * the child's first name and the amount, nothing else.
 * notice.leave, notice.leaveApproved, notice.leaveRejected and notice.leaveCancelled (Prompt 28, HR-1): a staff member
 * asked for leave (for the people who decide it), and what became of it (for the person who asked). They carry the
 * leave type and its first day, never the reason (which may be about someone's health). notice.claim,
 * notice.claimApproved, notice.claimRejected and notice.claimPaid (HR-2): the same for a reimbursement claim, with its
 * number and amount.
 * notice.payslip (Prompt 29, HR-6): a month's payslip is ready, for the person it is for. It carries the month, never
 * an amount.
 * notice.supportRequest and notice.supportBreakGlass (Prompt 33, BILL-5): a platform team member asks to view the
 * school (for its admins), or the platform owner opened access without consent (for its admins and principal).
 * notice.ticketReply and notice.ticketResolved (BILL-6): the platform team answered or resolved a ticket, for the
 * person who raised it. They carry the ticket's number, never its text.
 * notice.admissionsAssigned (Phase 4, admissions field visits): the office assigned leads to a field person; one item
 * per person per assign call, with how many. Never a family's name, phone or place.
 * notice.studentLeaveApproved and notice.studentLeaveDeclined (launch fix, ATT-5): the class teacher decided a leave
 * request for the person's child; for the child's guardians (every parent account behind them, as homework and the
 * absent alert reach), in the bell and pushed. They carry the child's first name and the leave's first day, never the
 * reason or the family's note (often about health).
 * notice.hostelAbsent (Hostel, Dec 2026): a boarder was marked absent at the night roll call; for the child's guardians
 * (every parent account behind them), in the bell and pushed. It carries the child's first name and the night's date,
 * nothing else (never the building, the room or the warden's note).
 */
export const NOTIFICATION_KEYS = [
  'notice.absent',
  'notice.messagingCap',
  'notice.circular',
  'notice.message',
  'notice.homework',
  'notice.syllabusNudge',
  'notice.results',
  'notice.feeReminder',
  'notice.feePaid',
  'notice.feePaymentFailed',
  'notice.feePaymentHeld',
  'notice.leave',
  'notice.leaveApproved',
  'notice.leaveRejected',
  'notice.leaveCancelled',
  'notice.claim',
  'notice.claimApproved',
  'notice.claimRejected',
  'notice.claimPaid',
  'notice.payslip',
  'notice.supportRequest',
  'notice.supportBreakGlass',
  'notice.ticketReply',
  'notice.ticketResolved',
  'notice.admissionsAssigned',
  'notice.studentLeaveApproved',
  'notice.studentLeaveDeclined',
  'notice.hostelAbsent',
] as const
export type NotificationKey = (typeof NOTIFICATION_KEYS)[number]

export function isNotificationKey(value: string): value is NotificationKey {
  return (NOTIFICATION_KEYS as readonly string[]).includes(value)
}

/** One item in the bell (GET /api/v1/notifications). */
export interface NotificationEntry {
  id: string
  titleKey: NotificationKey
  /** Values for the title. A `date` is an ISO date (YYYY-MM-DD), formatted by the reader in their language. */
  titleVars: Record<string, string>
  /** Ids the item is about (e.g. { studentId, registerId }), for screens that want more than the link. */
  params: Record<string, string>
  /** Where a click goes: an app path (isAppPath). */
  link: string
  module: ModuleKey
  /** ISO date-time. */
  createdAt: string
  readAt: string | null
}

export interface NotificationPage {
  entries: NotificationEntry[]
  /** The person's unread count (all pages). */
  unread: number
  nextCursor: string | null
}

/** Page size of GET /api/v1/notifications (default and maximum). */
export const NOTIFICATION_PAGE_DEFAULT = 20
export const NOTIFICATION_PAGE_MAX = 50

/** GET /api/v1/push/config: the VAPID public key to subscribe with, or null when this server sends no push. */
export interface PushConfig {
  publicKey: string | null
}

/** POST /api/v1/push/subscriptions: PushSubscription.toJSON() from the browser. */
export interface PushSubscriptionInput {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

// ── Links ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * An app path: one leading slash, then no second slash or backslash (which a browser reads as another host), no
 * scheme, no control characters, and short. Notifications only ever link inside the app; the service worker checks
 * the click URL again (same origin) before opening it.
 */
export function isAppPath(path: string): boolean {
  return (
    typeof path === 'string' &&
    path.length <= 512 &&
    /^\/(?![/\\])/.test(path) &&
    ![...path].some((ch) => ch === '\\' || ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f) &&
    !/^\/[a-z][a-z0-9+.-]*:/i.test(path)
  )
}

/** Where the messaging cap warning opens: the console's settings, where the cap and the month's spend are shown. */
export const MESSAGING_CAP_LINK = '/admin/settings?section=integrations'

/** Where a circular's bell item opens: the parent's inbox on it, or a staff member's own notices. */
export function circularLink(circularId: string, forParent: boolean): string {
  return forParent
    ? `/parent/inbox?tab=circulars&id=${encodeURIComponent(circularId)}`
    : `/staff?circular=${encodeURIComponent(circularId)}`
}

/** Where a fee reminder opens: the parent's fees, on that child. */
export function feeReminderLink(studentId: string): string {
  return `/parent/fees?child=${encodeURIComponent(studentId)}`
}

/** Where a fee payment's bell item opens: the parent's fees, on that child. */
export function feePaymentLink(studentId: string): string {
  return `/parent/fees?child=${encodeURIComponent(studentId)}`
}

/** Where an absent alert opens: the parent's attendance, on that child. */
export function absentAlertLink(studentId: string): string {
  return `/parent/attendance?child=${encodeURIComponent(studentId)}`
}

/** Where a student leave decision opens: the parent's attendance (its leave requests), on that child. */
export function studentLeaveLink(studentId: string): string {
  return `/parent/attendance?child=${encodeURIComponent(studentId)}`
}

/** Where a hostel roll-call absence opens: the parent's home, on that child. */
export function hostelAbsentLink(studentId: string): string {
  return `/parent?child=${encodeURIComponent(studentId)}`
}

// ── Push endpoints ──────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The browsers' push services. The server POSTs to a subscription's endpoint, so an endpoint anywhere else (an
 * internal address, the instance metadata service) is refused when it is saved: no request can be steered with it.
 * Exact hosts only, plus Windows' numbered WNS hosts (wns2-<region>.notify.windows.com), so nobody can aim the server's
 * requests at an arbitrary subdomain of a push provider. Migration 0014's CHECK on push_subscriptions.endpoint mirrors
 * this.
 */
export const PUSH_SERVICE_HOSTS: readonly (string | RegExp)[] = [
  'fcm.googleapis.com', // Chrome, Edge on Android, Samsung Internet, Opera
  'updates.push.services.mozilla.com', // Firefox
  'web.push.apple.com', // Safari, iOS 16.4+ home-screen apps
  // Edge on Windows: WNS endpoints are issued on wns2-<region> hosts today; older forms (db5p.notify..., bn3p...)
  // are refused, and would need adding here and in migration 0014's CHECK if Edge ever issues them again.
  /^wns2-[a-z0-9-]+\.notify\.windows\.com$/,
]

export function isPushEndpoint(endpoint: string): boolean {
  if (typeof endpoint !== 'string' || endpoint.length > 1024) return false
  // https, a plain host name (no user info, no port, no IP literal brackets, no backslash), then a path. Written as a
  // pattern rather than with URL: shared/ has no DOM or Node types, and a pattern can't be talked out of its host.
  const match = /^https:\/\/([A-Za-z0-9.-]+)(\/[!-~]*)$/.exec(endpoint)
  if (!match) return false
  const host = match[1]!.toLowerCase()
  return PUSH_SERVICE_HOSTS.some((h) => (typeof h === 'string' ? host === h : h.test(host)))
}

/** base64url, unpadded: the P-256 public key (65 bytes → 87 characters) and the auth secret (16 bytes → 22). */
export const P256DH_PATTERN = /^[A-Za-z0-9_-]{86,88}$/
export const PUSH_AUTH_PATTERN = /^[A-Za-z0-9_-]{22,24}$/

// ── Languages and text ──────────────────────────────────────────────────────────────────────────────────────────────

export const PUSH_LANGUAGES = ['en', 'hi', 'kn', 'te'] as const satisfies readonly FormatLang[]
export type PushLanguage = (typeof PUSH_LANGUAGES)[number]

/** A guardian's language as stored (any two letters) → one the app has; anything else gets English. */
export function pushLanguageOf(language: string | null | undefined): PushLanguage {
  return (PUSH_LANGUAGES as readonly string[]).includes(language ?? '') ? (language as PushLanguage) : 'en'
}

/**
 * The push text per kind and language. `body` is the bell's title for the same item (the shell locale's
 * `notice.absent`, a test checks they match). Hindi, Kannada and Telugu are machine-written and need a native speaker's
 * review. Kannada and Telugu: no case ending straight after a word placeholder (CLAUDE.md), so the name comes after a
 * colon.
 */
export const PUSH_TEXT: Record<NotificationKey, Record<PushLanguage, { title: string; body: string }>> = {
  'notice.absent': {
    en: { title: 'Attendance alert', body: '{name} was marked absent on {date}' },
    hi: { title: 'उपस्थिति सूचना', body: '{name} को {date} को अनुपस्थित दर्ज किया गया' },
    kn: { title: 'ಹಾಜರಾತಿ ಸೂಚನೆ', body: '{date} ರಂದು ಗೈರುಹಾಜರು ಎಂದು ಗುರುತಿಸಲಾಗಿದೆ: {name}' },
    te: { title: 'హాజరు హెచ్చరిక', body: '{date} న గైర్హాజరుగా నమోదు చేయబడింది: {name}' },
  },
  'notice.messagingCap': {
    en: { title: 'Messaging cap', body: 'SMS and WhatsApp have used {percent}% of this month’s cap ({cap})' },
    hi: { title: 'संदेश सीमा', body: 'SMS और WhatsApp ने इस महीने की सीमा ({cap}) का {percent}% उपयोग कर लिया है' },
    kn: { title: 'ಸಂದೇಶ ಮಿತಿ', body: 'SMS ಮತ್ತು WhatsApp ಈ ತಿಂಗಳ ಮಿತಿಯ ಶೇ. {percent} ಬಳಸಿವೆ (ಮಿತಿ: {cap})' },
    te: { title: 'సందేశ పరిమితి', body: 'SMS, WhatsApp ఈ నెల పరిమితిలో {percent}% వాడేశాయి (పరిమితి: {cap})' },
  },
  // The circular's title is data: it stays as the school wrote it, in every language.
  'notice.circular': {
    en: { title: 'New circular', body: '{title}' },
    hi: { title: 'नया परिपत्र', body: '{title}' },
    kn: { title: 'ಹೊಸ ಸುತ್ತೋಲೆ', body: '{title}' },
    te: { title: 'కొత్త సర్క్యులర్', body: '{title}' },
  },
  // Prompt 24. The homework's title and subject are data, as the teacher wrote them.
  'notice.homework': {
    en: { title: 'New homework', body: '{subject}: {title}' },
    hi: { title: 'नया गृहकार्य', body: '{subject}: {title}' },
    kn: { title: 'ಹೊಸ ಮನೆಗೆಲಸ', body: '{subject}: {title}' },
    te: { title: 'కొత్త హోంవర్క్', body: '{subject}: {title}' },
  },
  'notice.syllabusNudge': {
    en: { title: 'Syllabus update', body: 'Please update syllabus progress for {class}' },
    hi: { title: 'पाठ्यक्रम अपडेट', body: 'कृपया {class} की पाठ्यक्रम प्रगति अपडेट करें' },
    kn: { title: 'ಪಠ್ಯಕ್ರಮ ನವೀಕರಣ', body: 'ದಯವಿಟ್ಟು ಪಠ್ಯಕ್ರಮದ ಪ್ರಗತಿಯನ್ನು ನವೀಕರಿಸಿ: {class}' },
    te: { title: 'సిలబస్ అప్‌డేట్', body: 'దయచేసి సిలబస్ పురోగతిని అప్‌డేట్ చేయండి: {class}' },
  },
  // Prompt 26. The child's first name and the exam's name; the marks stay in the app.
  'notice.results': {
    en: { title: 'Results published', body: '{exam} results are out for {name}' },
    hi: { title: 'परिणाम प्रकाशित', body: '{name} के {exam} के परिणाम आ गए हैं' },
    kn: { title: 'ಫಲಿತಾಂಶ ಪ್ರಕಟವಾಗಿದೆ', body: '{exam} ಫಲಿತಾಂಶ ಪ್ರಕಟವಾಗಿದೆ: {name}' },
    te: { title: 'ఫలితాలు ప్రకటించబడ్డాయి', body: '{exam} ఫలితాలు వచ్చాయి: {name}' },
  },
  // Prompt 20. The amount is written as the app writes money (₹18,400), the same in every language.
  'notice.feeReminder': {
    en: { title: 'Fee reminder', body: '{amount} of school fees is overdue for {name}' },
    hi: { title: 'फ़ीस अनुस्मारक', body: '{name} की {amount} की स्कूल फ़ीस बकाया है' },
    kn: { title: 'ಶುಲ್ಕ ಜ್ಞಾಪನೆ', body: 'ಶಾಲಾ ಶುಲ್ಕ {amount} ಬಾಕಿ ಇದೆ: {name}' },
    te: { title: 'ఫీజు గుర్తుచేయడం', body: 'స్కూల్ ఫీజు {amount} గడువు దాటింది: {name}' },
  },
  // Prompt 19: an online fee payment. The amount is written as the app writes money (₹20,000) in every language.
  'notice.feePaid': {
    en: { title: 'Fee payment received', body: '{amount} received for {name}. Receipt {receipt}' },
    hi: { title: 'शुल्क भुगतान प्राप्त', body: '{name} के लिए {amount} प्राप्त हुए। रसीद {receipt}' },
    kn: { title: 'ಶುಲ್ಕ ಪಾವತಿ ಸ್ವೀಕೃತ', body: '{amount} ಸ್ವೀಕರಿಸಲಾಗಿದೆ. ವಿದ್ಯಾರ್ಥಿ: {name}. ರಸೀದಿ {receipt}' },
    te: { title: 'ఫీజు చెల్లింపు అందింది', body: '{amount} అందింది. విద్యార్థి: {name}. రసీదు {receipt}' },
  },
  'notice.feePaymentFailed': {
    en: {
      title: 'Fee payment failed',
      body: 'The payment of {amount} for {name} did not go through. Nothing was charged to the fees',
    },
    hi: {
      title: 'शुल्क भुगतान विफल',
      body: '{name} के लिए {amount} का भुगतान नहीं हो सका। शुल्क में कुछ नहीं जोड़ा गया',
    },
    kn: { title: 'ಶುಲ್ಕ ಪಾವತಿ ವಿಫಲ', body: '{amount} ಪಾವತಿ ಆಗಲಿಲ್ಲ. ವಿದ್ಯಾರ್ಥಿ: {name}. ಶುಲ್ಕದಲ್ಲಿ ಏನೂ ಬದಲಾಗಿಲ್ಲ' },
    te: {
      title: 'ఫీజు చెల్లింపు విఫలమైంది',
      body: '{amount} చెల్లింపు జరగలేదు. విద్యార్థి: {name}. ఫీజులో ఏమీ మారలేదు',
    },
  },
  'notice.feePaymentHeld': {
    en: { title: 'Fee payment being checked', body: 'The school office is checking a payment of {amount} for {name}' },
    hi: { title: 'शुल्क भुगतान की जाँच', body: 'विद्यालय कार्यालय {name} के लिए {amount} के भुगतान की जाँच कर रहा है' },
    kn: { title: 'ಶುಲ್ಕ ಪಾವತಿ ಪರಿಶೀಲನೆ', body: 'ಶಾಲಾ ಕಚೇರಿ {amount} ಪಾವತಿಯನ್ನು ಪರಿಶೀಲಿಸುತ್ತಿದೆ. ವಿದ್ಯಾರ್ಥಿ: {name}' },
    te: {
      title: 'ఫీజు చెల్లింపు పరిశీలనలో ఉంది',
      body: 'స్కూల్ ఆఫీసు {amount} చెల్లింపును పరిశీలిస్తోంది. విద్యార్థి: {name}',
    },
  },
  // Prompt 28: staff leave. {type} is the leave type's name for a request (the bell translates the code it also
  // carries) and its code (CL) for a decision; codes stay as they are in every language. Never the reason.
  'notice.leave': {
    en: { title: 'Leave request', body: '{name} requested {type}' },
    hi: { title: 'छुट्टी का अनुरोध', body: '{name} ने {type} का अनुरोध किया' },
    kn: { title: 'ರಜೆ ವಿನಂತಿ', body: '{name} ಅವರು {type} ಕೋರಿದ್ದಾರೆ' },
    te: { title: 'సెలవు అభ్యర్థన', body: '{name} {type} కోరారు' },
  },
  'notice.leaveApproved': {
    en: { title: 'Leave approved', body: 'Your {type} leave from {date} was approved' },
    hi: { title: 'छुट्टी स्वीकृत', body: '{date} से आपकी {type} छुट्टी स्वीकृत हो गई' },
    kn: { title: 'ರಜೆ ಅನುಮೋದಿಸಲಾಗಿದೆ', body: '{date} ರಿಂದ ನಿಮ್ಮ {type} ರಜೆ ಅನುಮೋದಿಸಲಾಗಿದೆ' },
    te: { title: 'సెలవు ఆమోదించబడింది', body: '{date} నుండి మీ {type} సెలవు ఆమోదించబడింది' },
  },
  'notice.leaveRejected': {
    en: { title: 'Leave not approved', body: 'Your {type} leave from {date} was not approved' },
    hi: { title: 'छुट्टी अस्वीकृत', body: '{date} से आपकी {type} छुट्टी स्वीकृत नहीं हुई' },
    kn: { title: 'ರಜೆ ಅನುಮೋದನೆಯಾಗಿಲ್ಲ', body: '{date} ರಿಂದ ನಿಮ್ಮ {type} ರಜೆ ಅನುಮೋದನೆಯಾಗಿಲ್ಲ' },
    te: { title: 'సెలవు ఆమోదించబడలేదు', body: '{date} నుండి మీ {type} సెలవు ఆమోదించబడలేదు' },
  },
  'notice.leaveCancelled': {
    en: { title: 'Leave cancelled', body: 'Your {type} leave from {date} was cancelled by the school office' },
    hi: { title: 'छुट्टी रद्द', body: '{date} से आपकी {type} छुट्टी विद्यालय कार्यालय ने रद्द कर दी' },
    kn: { title: 'ರಜೆ ರದ್ದಾಗಿದೆ', body: '{date} ರಿಂದ ನಿಮ್ಮ {type} ರಜೆಯನ್ನು ಶಾಲಾ ಕಚೇರಿ ರದ್ದುಪಡಿಸಿದೆ' },
    te: { title: 'సెలవు రద్దయింది', body: '{date} నుండి మీ {type} సెలవును స్కూల్ ఆఫీసు రద్దు చేసింది' },
  },
  // Prompt 28: reimbursement claims. The amount is written as the app writes money (₹1,250) in every language.
  'notice.claim': {
    en: { title: 'Reimbursement claim', body: '{name} submitted a claim of {amount}' },
    hi: { title: 'प्रतिपूर्ति दावा', body: '{name} ने {amount} का दावा जमा किया' },
    kn: { title: 'ಮರುಪಾವತಿ ಕ್ಲೇಮ್', body: '{amount} ಕ್ಲೇಮ್ ಸಲ್ಲಿಸಲಾಗಿದೆ: {name}' },
    te: { title: 'రీయింబర్స్‌మెంట్ క్లెయిమ్', body: '{amount} క్లెయిమ్ సమర్పించారు: {name}' },
  },
  'notice.claimApproved': {
    en: { title: 'Claim approved', body: 'Your claim {number} of {amount} was approved' },
    hi: { title: 'दावा स्वीकृत', body: '{amount} का आपका दावा {number} स्वीकृत हो गया' },
    kn: { title: 'ಕ್ಲೇಮ್ ಅನುಮೋದಿಸಲಾಗಿದೆ', body: '{amount} ಮೊತ್ತದ ನಿಮ್ಮ ಕ್ಲೇಮ್ {number} ಅನುಮೋದಿಸಲಾಗಿದೆ' },
    te: { title: 'క్లెయిమ్ ఆమోదించబడింది', body: '{amount} విలువైన మీ క్లెయిమ్ {number} ఆమోదించబడింది' },
  },
  'notice.claimRejected': {
    en: { title: 'Claim not approved', body: 'Your claim {number} of {amount} was not approved' },
    hi: { title: 'दावा अस्वीकृत', body: '{amount} का आपका दावा {number} स्वीकृत नहीं हुआ' },
    kn: { title: 'ಕ್ಲೇಮ್ ಅನುಮೋದನೆಯಾಗಿಲ್ಲ', body: '{amount} ಮೊತ್ತದ ನಿಮ್ಮ ಕ್ಲೇಮ್ {number} ಅನುಮೋದನೆಯಾಗಿಲ್ಲ' },
    te: { title: 'క్లెయిమ్ ఆమోదించబడలేదు', body: '{amount} విలువైన మీ క్లెయిమ్ {number} ఆమోదించబడలేదు' },
  },
  'notice.claimPaid': {
    en: { title: 'Claim paid', body: 'Your claim {number} of {amount} was paid' },
    hi: { title: 'दावे का भुगतान', body: '{amount} के आपके दावे {number} का भुगतान हो गया' },
    kn: { title: 'ಕ್ಲೇಮ್ ಪಾವತಿಸಲಾಗಿದೆ', body: '{amount} ಮೊತ್ತದ ನಿಮ್ಮ ಕ್ಲೇಮ್ {number} ಪಾವತಿಸಲಾಗಿದೆ' },
    te: { title: 'క్లెయిమ్ చెల్లించబడింది', body: '{amount} విలువైన మీ క్లెయిమ్ {number} చెల్లించబడింది' },
  },
  // Prompt 29: a payslip is ready. {monthName} is the month in English ("September 2026"); the bell writes {month}
  // ("2026-09") in the reader's language. Never an amount: a push can be read on a locked screen.
  'notice.payslip': {
    en: { title: 'Payslip ready', body: 'Your payslip for {monthName} is ready' },
    hi: { title: 'वेतन पर्ची तैयार', body: '{monthName} की आपकी वेतन पर्ची तैयार है' },
    kn: { title: 'ವೇತನ ಚೀಟಿ ಸಿದ್ಧವಾಗಿದೆ', body: '{monthName} ತಿಂಗಳ ನಿಮ್ಮ ವೇತನ ಚೀಟಿ ಸಿದ್ಧವಾಗಿದೆ' },
    te: { title: 'పే స్లిప్ సిద్ధంగా ఉంది', body: '{monthName} నెల మీ పేస్లిప్ సిద్ధంగా ఉంది' },
  },
  // Prompt 33: support access (for the school's admins: who asks, never why) and tickets (for whoever raised it).
  'notice.supportRequest': {
    en: { title: 'Support access request', body: '{name} from ZoCampus support asks to view your school' },
    hi: {
      title: 'सहायता पहुँच का अनुरोध',
      body: 'ZoCampus सहायता टीम के {name} आपके विद्यालय का डेटा देखने की अनुमति चाहते हैं',
    },
    kn: { title: 'ಬೆಂಬಲ ಪ್ರವೇಶ ವಿನಂತಿ', body: 'ZoCampus ಬೆಂಬಲ ತಂಡವು ನಿಮ್ಮ ಶಾಲೆಯ ಮಾಹಿತಿ ನೋಡಲು ಅನುಮತಿ ಕೇಳಿದೆ: {name}' },
    te: {
      title: 'సపోర్ట్ యాక్సెస్ అభ్యర్థన',
      body: 'ZoCampus సపోర్ట్ బృందం మీ స్కూల్ వివరాలు చూడటానికి అనుమతి కోరుతోంది: {name}',
    },
  },
  'notice.supportBreakGlass': {
    en: {
      title: 'Support access started',
      body: '{name} from ZoCampus support opened read-only access to your school without waiting for approval',
    },
    hi: {
      title: 'सहायता पहुँच शुरू',
      body: 'ZoCampus सहायता टीम के {name} ने स्वीकृति की प्रतीक्षा किए बिना आपके विद्यालय का डेटा केवल देखने के लिए खोला है',
    },
    kn: {
      title: 'ಬೆಂಬಲ ಪ್ರವೇಶ ಆರಂಭವಾಗಿದೆ',
      body: 'ZoCampus ಬೆಂಬಲ ತಂಡವು ಅನುಮೋದನೆಗೆ ಕಾಯದೆ ನಿಮ್ಮ ಶಾಲೆಯ ಮಾಹಿತಿಯನ್ನು ಓದಲು ಮಾತ್ರ ತೆರೆದಿದೆ: {name}',
    },
    te: {
      title: 'సపోర్ట్ యాక్సెస్ ప్రారంభమైంది',
      body: 'ZoCampus సపోర్ట్ బృందం ఆమోదం కోసం ఆగకుండా మీ స్కూల్‌కు చూడటానికి-మాత్రమే యాక్సెస్ తెరిచింది: {name}',
    },
  },
  'notice.ticketReply': {
    en: { title: 'Support replied', body: 'ZoCampus support replied to ticket {number}' },
    hi: { title: 'सहायता टीम का उत्तर', body: 'ZoCampus सहायता टीम ने टिकट {number} का उत्तर दिया' },
    kn: { title: 'ಬೆಂಬಲ ತಂಡದ ಉತ್ತರ', body: 'ZoCampus ಬೆಂಬಲ ತಂಡವು ಟಿಕೆಟ್ {number} ಗೆ ಉತ್ತರಿಸಿದೆ' },
    te: { title: 'సపోర్ట్ బృందం సమాధానం', body: 'ZoCampus సపోర్ట్ టికెట్ {number} కి సమాధానం ఇచ్చింది' },
  },
  'notice.ticketResolved': {
    en: { title: 'Ticket resolved', body: 'Ticket {number} was marked resolved' },
    hi: { title: 'टिकट हल हुआ', body: 'टिकट {number} हल के रूप में चिह्नित किया गया' },
    kn: { title: 'ಟಿಕೆಟ್ ಪರಿಹಾರವಾಗಿದೆ', body: 'ಟಿಕೆಟ್ {number} ಪರಿಹರಿಸಲಾಗಿದೆ ಎಂದು ಗುರುತಿಸಲಾಗಿದೆ' },
    te: { title: 'టికెట్ పరిష్కరించబడింది', body: 'టికెట్ {number} పరిష్కరించబడినట్లు గుర్తించబడింది' },
  },
  // A new message: who wrote (a teacher's or a parent's name), never the message (personal data stays in the app).
  // Phase 4: leads assigned to a field person, batched per assign call. Only how many: never a family's name or phone.
  'notice.admissionsAssigned': {
    en: { title: 'Admissions', body: 'New families to visit: {count}' },
    hi: { title: 'प्रवेश', body: 'मिलने के लिए नए परिवार: {count}' },
    kn: { title: 'ಪ್ರವೇಶ', body: 'ಭೇಟಿ ಮಾಡಬೇಕಾದ ಹೊಸ ಕುಟುಂಬಗಳು: {count}' },
    te: { title: 'ప్రవేశాలు', body: 'కలవాల్సిన కొత్త కుటుంబాలు: {count}' },
  },
  // Launch fix: a child's leave request decided by the class teacher. The child's first name and the first day only.
  'notice.studentLeaveApproved': {
    en: { title: 'Leave approved', body: 'Leave for {name} from {date} was approved' },
    hi: { title: 'छुट्टी स्वीकृत', body: '{name} की {date} से छुट्टी स्वीकृत हो गई' },
    kn: { title: 'ರಜೆ ಅನುಮೋದಿಸಲಾಗಿದೆ', body: '{date} ರಿಂದ ರಜೆ ಅನುಮೋದಿಸಲಾಗಿದೆ: {name}' },
    te: { title: 'సెలవు ఆమోదించబడింది', body: '{date} నుండి సెలవు ఆమోదించబడింది: {name}' },
  },
  'notice.studentLeaveDeclined': {
    en: { title: 'Leave not approved', body: 'Leave for {name} from {date} was not approved' },
    hi: { title: 'छुट्टी अस्वीकृत', body: '{name} की {date} से छुट्टी स्वीकृत नहीं हुई' },
    kn: { title: 'ರಜೆ ಅನುಮೋದನೆಯಾಗಿಲ್ಲ', body: '{date} ರಿಂದ ರಜೆ ಅನುಮೋದನೆಯಾಗಿಲ್ಲ: {name}' },
    te: { title: 'సెలవు ఆమోదించబడలేదు', body: '{date} నుండి సెలవు ఆమోదించబడలేదు: {name}' },
  },
  // Hostel: a boarder marked absent at the night roll call. The child's first name and the night's date only.
  'notice.hostelAbsent': {
    en: { title: 'Hostel roll call', body: '{firstName} was marked absent at the hostel roll call on {date}' },
    hi: { title: 'हॉस्टल हाज़िरी', body: '{firstName} को {date} की हॉस्टल हाज़िरी में अनुपस्थित दर्ज किया गया' },
    kn: {
      title: 'ಹಾಸ್ಟೆಲ್ ಹಾಜರಾತಿ',
      body: '{date} ರಂದು ಹಾಸ್ಟೆಲ್ ಹಾಜರಾತಿಯಲ್ಲಿ ಗೈರುಹಾಜರು ಎಂದು ಗುರುತಿಸಲಾಗಿದೆ: {firstName}',
    },
    te: { title: 'హాస్టల్ హాజరు', body: '{date} న హాస్టల్ హాజరులో గైర్హాజరుగా నమోదు చేయబడింది: {firstName}' },
  },
  'notice.message': {
    en: { title: 'New message', body: 'New message from {name}' },
    hi: { title: 'नया संदेश', body: '{name} का नया संदेश' },
    kn: { title: 'ಹೊಸ ಸಂದೇಶ', body: 'ಹೊಸ ಸಂದೇಶ: {name}' },
    te: { title: 'కొత్త సందేశం', body: 'కొత్త సందేశం: {name}' },
  },
}

/** Fills {placeholders}; a `date` value (YYYY-MM-DD) is written as "10 Sep" in the language. */
export function fillNotificationText(template: string, vars: Record<string, string>, lang: PushLanguage): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = vars[name]
    if (value === undefined) return whole
    if (name === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDayMonth(parseISODate(value), lang)
    return value
  })
}

/** The push notification for one item, in one language. */
export function renderPush(
  key: NotificationKey,
  vars: Record<string, string>,
  lang: PushLanguage,
): { title: string; body: string } {
  const text = PUSH_TEXT[key][lang]
  return { title: text.title, body: fillNotificationText(text.body, vars, lang) }
}

/** What the service worker receives (public/sw.js): shown as is, and `url` opened on a click (same origin only). */
export interface PushPayload {
  title: string
  body: string
  /** An app path (isAppPath). */
  url: string
  /** The notification id: a repeat of the same item replaces the one on screen instead of adding a second. */
  tag: string
}
