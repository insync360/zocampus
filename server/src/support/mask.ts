// The last thing between a route and a support view (Prompt 33, BILL-5): every JSON answer a support view receives
// passes through here, whatever route produced it. It is a net under the allowlist, the field rules and the hidden
// tables, not a replacement for them:
//   - a value under a key that names a secret (password, secret, token, hash, TOTP, a sealed or raw key) is removed;
//   - an identity or bank number (Aadhaar, APAAR, PAN, passport, an account number, IFSC) becomes "[hidden]";
//   - a phone number keeps its last four digits ("••••2187") and an email its first letter and domain
//     ("r•••@school.in"), so a support person can still tell which contact a record means without holding it.
//   - free text people wrote and payment details (a reason, a note, a remark, a comment, a payment reference, a
//     bank or cheque detail) become "[hidden]": a leave reason may be about someone's health, and a cheque number is
//     nobody's business but the school's.
// Names, classes, amounts, dates and statuses pass untouched: they are what a support view is for.
// By the key's words (camelCase or snake_case), so "accountantId" is not an account and "tokensUsed" is still a token.

const HIDDEN = '[hidden]'

/** A key's words: "emergencyTel" → ["emergency", "tel"], "pan_number" → ["pan", "number"]. */
function words(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

const SECRET_WORD = /^(passwords?|secrets?|tokens?|hash(es)?|totp|otp|sealed|credentials?|signature)$/
const NUMBER_WORD = /^(aadhaar|apaar|pan|passport|ifsc|iban)$/
const PHONE_WORD = /^(phones?|mobiles?|whatsapp|tel|telephone)$/
const EMAIL_WORD = /^(e?mails?)$/

/** Free text and payment details: hidden when the value is text, left alone when it is a count, a flag or a record. */
const TEXT_WORD = /^(reasons?|notes?|remarks?|comments?|references?|bank|cheque|utr|narration)$/

type Kind = 'secret' | 'number' | 'phone' | 'email' | 'text' | null

function kindOf(key: string): Kind {
  const w = words(key)
  if (w.some((x) => SECRET_WORD.test(x))) return 'secret'
  // "accountNumber", "account_no", "bankAccount": a bank account's number, not a fee account's id or a count.
  const account = w.includes('account') && (w.includes('number') || w.includes('no') || w.includes('bank'))
  if (account || w.some((x) => NUMBER_WORD.test(x))) return 'number'
  if (w.some((x) => PHONE_WORD.test(x))) return 'phone'
  if (w.some((x) => EMAIL_WORD.test(x))) return 'email'
  if (w.some((x) => TEXT_WORD.test(x))) return 'text'
  return null
}

/** A phone number as written: digits with the usual punctuation, eight or more. Not a count ("phones: 3"). */
const PHONE_VALUE = /^\+?[\d\s()-]{8,}$/

/** The value as a support view receives it; a value that isn't what its key suggests (a count, a flag) is kept. */
function maskScalar(kind: Exclude<Kind, null | 'secret'>, value: string | number): string | number {
  const text = String(value)
  if (kind === 'text') return typeof value === 'string' ? HIDDEN : value
  if (kind === 'phone') return PHONE_VALUE.test(text) ? `••••${text.replace(/\D/g, '').slice(-4)}` : value
  if (kind === 'email') {
    const at = text.lastIndexOf('@')
    return at > 0 && at < text.length - 1 ? `${text[0]}•••@${text.slice(at + 1)}` : value
  }
  return HIDDEN
}

/** A copy of a JSON value as a support view may receive it. `under` carries the kind of an enclosing key down. */
export function maskForSupport(value: unknown, under: Kind = null): unknown {
  if (value === null || value === undefined) return value
  if (Array.isArray(value)) return value.map((v) => maskForSupport(v, under))
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      // Free text is hidden where it is the value itself (or a list of them): a record under such a key ("reference":
      // { receiptNo, amount }) is read by its own keys.
      const inherited = under === 'text' ? null : under
      const kind = kindOf(key) ?? inherited
      // A secret is not sent at all, whatever shape it has.
      if (kind === 'secret') continue
      out[key] = maskForSupport(v, kind)
    }
    return out
  }
  if (under && under !== 'secret' && (typeof value === 'string' || typeof value === 'number')) {
    return value === '' ? value : maskScalar(under, value)
  }
  return value
}
