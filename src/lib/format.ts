// Indian formatting helpers. Every screen formats numbers, money, dates and percentages through these.

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const MONTHS_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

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

/** 0.4 → "₹0.40"; 1234.5 → "₹1,234.50" (paise, e.g. per-message costs, which formatINR rounds away) */
export function formatINRPaise(n: number): string {
  return `${n < 0 ? '-' : ''}₹${Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/** "2026-09-15" → local Date (avoids the UTC shift of new Date('2026-09-15')). */
export function parseISODate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d)
}

/** → "Thu, 10 Sep" (or "Thu, 10 Sep 2026" with year). Built by hand because en-IN/en-GB Intl output "Sept". */
export function formatDate(d: Date, opts?: { year?: boolean }): string {
  return `${WEEKDAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]}${opts?.year ? ` ${d.getFullYear()}` : ''}`
}

/** "2026-09" → "September 2026" */
export function formatMonthYear(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return `${MONTHS_LONG[m - 1]} ${y}`
}

/** → "15 Sep" */
export function formatDayMonth(d: Date): string {
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`
}

/** "2026-09-11" relative to todayISO → "today" | "tomorrow" | "yesterday" | "Tue, 15 Sep" */
export function formatRelativeDay(iso: string, todayISO: string): string {
  const diff = Math.round((parseISODate(iso).getTime() - parseISODate(todayISO).getTime()) / 86_400_000)
  if (diff === 0) return 'today'
  if (diff === 1) return 'tomorrow'
  if (diff === -1) return 'yesterday'
  return formatDate(parseISODate(iso))
}

/** "2026-09-09T17:30" → "Wed, 9 Sep, 5:30 PM"; with todayISO, same day → "Today, 5:30 PM" and the day before → "Yesterday, …". */
export function formatDateTime(isoDateTime: string, todayISO?: string): string {
  const [date, time = '00:00'] = isoDateTime.split('T')
  const t = formatTime(time)
  if (todayISO) {
    if (date === todayISO) return `Today, ${t}`
    const y = parseISODate(todayISO)
    y.setDate(y.getDate() - 1)
    const yISO = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`
    if (date === yISO) return `Yesterday, ${t}`
  }
  return `${formatDate(parseISODate(date))}, ${t}`
}

/** → "Thursday, 10 September 2026" (or "Thursday, 10 September" with { year: false }) */
export function formatDateLong(d: Date, opts?: { year?: boolean }): string {
  return `${WEEKDAYS_LONG[d.getDay()]}, ${d.getDate()} ${MONTHS_LONG[d.getMonth()]}${opts?.year === false ? '' : ` ${d.getFullYear()}`}`
}

/** Date or "HH:mm" (24h) → "8:55 AM" */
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
  '', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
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

/** 20000 → "Rupees twenty thousand only"; 245050.5 → "Rupees two lakh forty-five thousand fifty and fifty paise only" */
export function amountInWords(amount: number): string {
  const abs = Math.abs(amount)
  const rupees = Math.floor(abs)
  const paise = Math.round((abs - rupees) * 100)
  const paiseText = paise ? ` and ${twoDigits(paise)} paise` : ''
  return `Rupees ${integerWords(rupees)}${paiseText} only`
}
