// Phone numbers and sign-in names. The database stores phones in E.164 (+919845022187); people type them every
// which way. An Indian mobile (10 digits starting 6-9) is assumed when there is no country code.

const E164 = /^\+[1-9]\d{7,14}$/

export function normalizePhone(input: string): string | null {
  const compact = input.replace(/[\s().-]/g, '')
  if (!compact) return null
  let candidate: string
  if (/^[6-9]\d{9}$/.test(compact)) candidate = `+91${compact}`
  else if (/^0[6-9]\d{9}$/.test(compact)) candidate = `+91${compact.slice(1)}`
  else if (/^91[6-9]\d{9}$/.test(compact)) candidate = `+${compact}`
  else if (/^00[1-9]/.test(compact)) candidate = `+${compact.slice(2)}`
  else candidate = compact
  if (!E164.test(candidate)) return null
  // An Indian number must be a mobile.
  if (candidate.startsWith('+91') && !/^\+91[6-9]\d{9}$/.test(candidate)) return null
  return candidate
}

/** +919845022187 → +91******2187, for logs and the dev outbox listing. */
export function maskPhone(phone: string): string {
  if (phone.length < 7) return '***'
  return `${phone.slice(0, 3)}${'*'.repeat(Math.max(0, phone.length - 7))}${phone.slice(-4)}`
}

/** a***@school.in: enough to tell addresses apart in a log, not to read one. */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@')
  return `${local.slice(0, 1)}***@${domain}`
}

export function normalizeEmail(input: string): string | null {
  const email = input.trim().toLowerCase()
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) && email.length <= 254 ? email : null
}

export type Identifier = { kind: 'email'; value: string } | { kind: 'phone'; value: string }

/** What staff type in the sign-in box: an email address or a phone number. */
export function normalizeIdentifier(input: string): Identifier | null {
  if (input.includes('@')) {
    const email = normalizeEmail(input)
    return email ? { kind: 'email', value: email } : null
  }
  const phone = normalizePhone(input)
  return phone ? { kind: 'phone', value: phone } : null
}
