import { createHmac, hkdfSync } from 'node:crypto'

// How a recipient appears in logs and in message_log: the last 4 digits of a phone (••••2187, like the audit log), the
// first letter and the domain of an email (s•••@gmail.com). Never the address itself.
export function maskAddress(to: string): string {
  if (to.includes('@')) {
    const at = to.lastIndexOf('@')
    return `${to.slice(0, 1)}•••@${to.slice(at + 1)}`.slice(0, 80)
  }
  const digits = to.replace(/\D/g, '')
  return digits.length >= 4 ? `••••${digits.slice(-4)}` : '••••'
}

/** How a recipient appears in the server log (as sign-in has always logged it): +91******2187, s***@gmail.com. */
export function maskForLog(to: string): string {
  if (to.includes('@')) {
    const at = to.lastIndexOf('@')
    return `${to.slice(0, 1)}***@${to.slice(at + 1)}`
  }
  if (to.length < 7) return '***'
  return `${to.slice(0, 3)}${'*'.repeat(Math.max(0, to.length - 7))}${to.slice(-4)}`
}

/** A push subscription in message_log: its id's last 4 characters (push ••••3f2a), never the device's endpoint. */
export function maskPushAddress(id: string): string {
  return `push ••••${id.slice(-4)}`
}

/**
 * message_log.recipient_hash (Prompt 21): HMAC-SHA256 of the address (an email in lowercase), so sends to one person
 * can be counted and matched without storing the address. The key is derived from AUTH_SECRET (messagingKeys); a
 * rotation starts new hashes, which only splits counts across the change.
 */
export function recipientHash(key: Buffer, to: string): string {
  const address = to.includes('@') ? to.trim().toLowerCase() : to.trim()
  return createHmac('sha256', key).update(address, 'utf8').digest('hex')
}

/** The messaging keys, each derived from AUTH_SECRET for one purpose (as auth/crypto.ts derives its own). */
export function messagingKeys(authSecret: string): { recipient: Buffer; logCallback: Buffer } {
  const derive = (purpose: string) =>
    Buffer.from(hkdfSync('sha256', Buffer.from(authSecret, 'utf8'), Buffer.alloc(0), `school-os:${purpose}`, 32))
  return { recipient: derive('message-recipient'), logCallback: derive('message-callback-log') }
}
