// Indian formatting helpers. Every screen formats numbers, money, dates and percentages through these.
// Month and day names follow the active language (src/i18n sets it). Numbers stay Indian in every language:
// the ₹ symbol, lakh and crore grouping, and Latin digits.
//
// Server code: the active language below is module-level, so on a server it is shared by every request.
// Always pass `lang` explicitly to the date helpers, and never call setFormatLanguage outside the browser.

export type FormatLang = 'en' | 'hi' | 'kn' | 'te'

interface Names {
  weekdays: string[]
  weekdaysLong: string[]
  months: string[]
  monthsLong: string[]
  /** Capitalised, for "Today, 5:30 PM". */
  today: string
  yesterday: string
  /** Lower case in English, for use inside a sentence ("due today"). */
  relative: { today: string; tomorrow: string; yesterday: string }
}

const NAMES: Record<FormatLang, Names> = {
  en: {
    weekdays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    weekdaysLong: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
    // Built by hand because en-IN/en-GB Intl output "Sept".
    months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    monthsLong: [
      'January',
      'February',
      'March',
      'April',
      'May',
      'June',
      'July',
      'August',
      'September',
      'October',
      'November',
      'December',
    ],
    today: 'Today',
    yesterday: 'Yesterday',
    relative: { today: 'today', tomorrow: 'tomorrow', yesterday: 'yesterday' },
  },
  hi: {
    weekdays: ['रवि', 'सोम', 'मंगल', 'बुध', 'गुरु', 'शुक्र', 'शनि'],
    weekdaysLong: ['रविवार', 'सोमवार', 'मंगलवार', 'बुधवार', 'गुरुवार', 'शुक्रवार', 'शनिवार'],
    months: ['जन॰', 'फ़र॰', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुल॰', 'अग॰', 'सित॰', 'अक्तू॰', 'नव॰', 'दिस॰'],
    monthsLong: [
      'जनवरी',
      'फ़रवरी',
      'मार्च',
      'अप्रैल',
      'मई',
      'जून',
      'जुलाई',
      'अगस्त',
      'सितंबर',
      'अक्तूबर',
      'नवंबर',
      'दिसंबर',
    ],
    today: 'आज',
    yesterday: 'बीता कल',
    relative: { today: 'आज', tomorrow: 'कल', yesterday: 'बीता कल' },
  },
  kn: {
    weekdays: ['ಭಾನು', 'ಸೋಮ', 'ಮಂಗಳ', 'ಬುಧ', 'ಗುರು', 'ಶುಕ್ರ', 'ಶನಿ'],
    weekdaysLong: ['ಭಾನುವಾರ', 'ಸೋಮವಾರ', 'ಮಂಗಳವಾರ', 'ಬುಧವಾರ', 'ಗುರುವಾರ', 'ಶುಕ್ರವಾರ', 'ಶನಿವಾರ'],
    months: ['ಜನ', 'ಫೆಬ್ರ', 'ಮಾರ್ಚ್', 'ಏಪ್ರಿ', 'ಮೇ', 'ಜೂನ್', 'ಜುಲೈ', 'ಆಗ', 'ಸೆಪ್ಟೆಂ', 'ಅಕ್ಟೋ', 'ನವೆಂ', 'ಡಿಸೆಂ'],
    monthsLong: [
      'ಜನವರಿ',
      'ಫೆಬ್ರವರಿ',
      'ಮಾರ್ಚ್',
      'ಏಪ್ರಿಲ್',
      'ಮೇ',
      'ಜೂನ್',
      'ಜುಲೈ',
      'ಆಗಸ್ಟ್',
      'ಸೆಪ್ಟೆಂಬರ್',
      'ಅಕ್ಟೋಬರ್',
      'ನವೆಂಬರ್',
      'ಡಿಸೆಂಬರ್',
    ],
    today: 'ಇಂದು',
    yesterday: 'ನಿನ್ನೆ',
    relative: { today: 'ಇಂದು', tomorrow: 'ನಾಳೆ', yesterday: 'ನಿನ್ನೆ' },
  },
  // Telugu: machine-written (as te-IN Intl output), needs a native speaker's review.
  te: {
    weekdays: ['ఆది', 'సోమ', 'మంగళ', 'బుధ', 'గురు', 'శుక్ర', 'శని'],
    weekdaysLong: ['ఆదివారం', 'సోమవారం', 'మంగళవారం', 'బుధవారం', 'గురువారం', 'శుక్రవారం', 'శనివారం'],
    months: ['జన', 'ఫిబ్ర', 'మార్చి', 'ఏప్రి', 'మే', 'జూన్', 'జులై', 'ఆగ', 'సెప్టెం', 'అక్టో', 'నవం', 'డిసెం'],
    monthsLong: [
      'జనవరి',
      'ఫిబ్రవరి',
      'మార్చి',
      'ఏప్రిల్',
      'మే',
      'జూన్',
      'జులై',
      'ఆగస్టు',
      'సెప్టెంబర్',
      'అక్టోబర్',
      'నవంబర్',
      'డిసెంబర్',
    ],
    today: 'ఈరోజు',
    yesterday: 'నిన్న',
    relative: { today: 'ఈరోజు', tomorrow: 'రేపు', yesterday: 'నిన్న' },
  },
}

let current: FormatLang = 'en'

/** Called by src/i18n when the active language changes. */
export function setFormatLanguage(lang: FormatLang) {
  current = lang
}

export function getFormatLanguage(): FormatLang {
  return current
}

const names = (lang?: FormatLang) => NAMES[lang ?? current]

/** Day of the week (0 = Sunday) in the active language: "Thu" / "Thursday". For calendar headers. */
export function weekdayName(day: number, style: 'short' | 'long' = 'short', lang?: FormatLang): string {
  const n = names(lang)
  return (style === 'long' ? n.weekdaysLong : n.weekdays)[day]
}

/** Month (0 = January) in the active language: "Sep" / "September". */
export function monthName(month: number, style: 'short' | 'long' = 'short', lang?: FormatLang): string {
  const n = names(lang)
  return (style === 'long' ? n.monthsLong : n.months)[month]
}

const enIN = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 })

/** 1250 → "1,250"; 620000 → "6,20,000" */
export function formatNumber(n: number): string {
  return enIN.format(n)
}

/** 620000 → "₹6,20,000"; 2450000 → "₹24,50,000" */
export function formatINR(n: number): string {
  return `${n < 0 ? '-' : ''}₹${enIN.format(Math.abs(n))}`
}

/** 620000 → "₹6.2L"; 24500000 → "₹2.45Cr"; below one lakh → "₹45,000" */
export function formatINRShort(n: number): string {
  const abs = Math.abs(n)
  const sign = n < 0 ? '-' : ''
  const trim = (x: number) => Number(x.toFixed(2)).toString()
  if (abs >= 1_00_00_000) return `${sign}₹${trim(abs / 1_00_00_000)}Cr`
  if (abs >= 1_00_000) return `${sign}₹${trim(abs / 1_00_000)}L`
  return formatINR(n)
}

/**
 * Money stored as integer paise (the API and the database), shown in whole rupees like formatINR:
 * 1000000 → "₹10,000". Use this for any *Paise field; formatINR and formatINRPaise take rupees.
 */
export function formatRupeesFromPaise(paise: number): string {
  return formatINR(Math.round(paise / 100))
}

/** 0.4 → "₹0.40"; 1234.5 → "₹1,234.50" (rupees with paise shown, e.g. per-message costs, which formatINR rounds away) */
export function formatINRPaise(n: number): string {
  return `${n < 0 ? '-' : ''}₹${Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/** Pay in rupees as a payslip writes it: ₹75,600, or ₹76,240.50 when there are paise (never rounded away). */
export function formatPay(rupees: number): string {
  return Number.isInteger(rupees) ? formatINR(rupees) : formatINRPaise(rupees)
}

/** "2026-09-15" → local Date (avoids the UTC shift of new Date('2026-09-15')). */
export function parseISODate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d)
}

/** → "Thu, 10 Sep" (or "Thu, 10 Sep 2026" with year); "गुरु, 10 सित॰" in Hindi. */
export function formatDate(d: Date, opts?: { year?: boolean; lang?: FormatLang }): string {
  const n = names(opts?.lang)
  return `${n.weekdays[d.getDay()]}, ${d.getDate()} ${n.months[d.getMonth()]}${opts?.year ? ` ${d.getFullYear()}` : ''}`
}

/** "2026-09" → "September 2026" */
export function formatMonthYear(month: string, lang?: FormatLang): string {
  const [y, m] = month.split('-').map(Number)
  return `${names(lang).monthsLong[m - 1]} ${y}`
}

/** → "15 Sep" */
export function formatDayMonth(d: Date, lang?: FormatLang): string {
  return `${d.getDate()} ${names(lang).months[d.getMonth()]}`
}

/**
 * Which relative day an ISO date is, in any language: 'today' | 'tomorrow' | 'yesterday' | null.
 * Compare this, never the text of formatRelativeDay (which is translated).
 */
export function relativeDay(iso: string, todayISO: string): 'today' | 'tomorrow' | 'yesterday' | null {
  const diff = Math.round((parseISODate(iso).getTime() - parseISODate(todayISO).getTime()) / 86_400_000)
  return diff === 0 ? 'today' : diff === 1 ? 'tomorrow' : diff === -1 ? 'yesterday' : null
}

/** "2026-09-11" relative to todayISO → "today" | "tomorrow" | "yesterday" | "Tue, 15 Sep" (in the active language). */
export function formatRelativeDay(iso: string, todayISO: string, lang?: FormatLang): string {
  const diff = Math.round((parseISODate(iso).getTime() - parseISODate(todayISO).getTime()) / 86_400_000)
  const rel = names(lang).relative
  if (diff === 0) return rel.today
  if (diff === 1) return rel.tomorrow
  if (diff === -1) return rel.yesterday
  return formatDate(parseISODate(iso), { lang })
}

/** "2026-09-09T17:30" → "Wed, 9 Sep, 5:30 PM"; with todayISO, same day → "Today, 5:30 PM" and the day before → "Yesterday, …". */
export function formatDateTime(isoDateTime: string, todayISO?: string, lang?: FormatLang): string {
  const [date, time = '00:00'] = isoDateTime.split('T')
  const t = formatTime(time)
  const n = names(lang)
  if (todayISO) {
    if (date === todayISO) return `${n.today}, ${t}`
    const y = parseISODate(todayISO)
    y.setDate(y.getDate() - 1)
    const yISO = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`
    if (date === yISO) return `${n.yesterday}, ${t}`
  }
  return `${formatDate(parseISODate(date), { lang })}, ${t}`
}

/** → "Thursday, 10 September 2026" (or "Thursday, 10 September" with { year: false }) */
export function formatDateLong(d: Date, opts?: { year?: boolean; lang?: FormatLang }): string {
  const n = names(opts?.lang)
  return `${n.weekdaysLong[d.getDay()]}, ${d.getDate()} ${n.monthsLong[d.getMonth()]}${opts?.year === false ? '' : ` ${d.getFullYear()}`}`
}

/** Date or "HH:mm" (24h) → "8:55 AM" (AM/PM in every language, as Indian apps print it). */
export function formatTime(t: Date | string): string {
  let h: number
  let m: number
  if (typeof t === 'string') {
    const [hh, mm] = t.split(':')
    h = Number(hh)
    m = Number(mm ?? 0)
  } else {
    h = t.getHours()
    m = t.getMinutes()
  }
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

/** Fraction → percent: 0.945 → "94.5%", 0.96 → "96%". Mock data stores rates as fractions. */
export function pct(fraction: number, digits = 1): string {
  const f = 10 ** digits
  return `${Math.round(fraction * 100 * f) / f}%`
}

const ONES = [
  '',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
]
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety']

function twoDigits(n: number): string {
  if (n < 20) return ONES[n]
  return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : '')
}

function threeDigits(n: number): string {
  const h = Math.floor(n / 100)
  const rest = n % 100
  return [h ? `${ONES[h]} hundred` : '', rest ? twoDigits(rest) : ''].filter(Boolean).join(' ')
}

/** Indian system: crore, lakh, thousand, hundred. */
function integerWords(n: number): string {
  if (n === 0) return 'zero'
  const crore = Math.floor(n / 1_00_00_000)
  const lakh = Math.floor((n % 1_00_00_000) / 1_00_000)
  const thousand = Math.floor((n % 1_00_000) / 1_000)
  const rest = n % 1_000
  return [
    crore ? `${integerWords(crore)} crore` : '',
    lakh ? `${twoDigits(lakh)} lakh` : '',
    thousand ? `${twoDigits(thousand)} thousand` : '',
    rest ? threeDigits(rest) : '',
  ]
    .filter(Boolean)
    .join(' ')
}

/** 20000 → "Rupees twenty thousand only" (receipts print amounts in English words in every language). */
export function amountInWords(amount: number): string {
  const abs = Math.abs(amount)
  const rupees = Math.floor(abs)
  const paise = Math.round((abs - rupees) * 100)
  const paiseText = paise ? ` and ${twoDigits(paise)} paise` : ''
  return `Rupees ${integerWords(rupees)}${paiseText} only`
}

/** A filtered list's count line: "160 students" with nothing filtered out, "40 of 160 students" otherwise. */
export function resultCount(shown: number, total: number, one: string, many: string): string {
  const noun = total === 1 ? one : many
  return shown === total ? `${formatNumber(total)} ${noun}` : `${formatNumber(shown)} of ${formatNumber(total)} ${noun}`
}
