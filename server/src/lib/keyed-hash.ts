// HMAC-SHA256 under IP_HASH_SECRET, for the keys that would otherwise hold a client IP or user id (rate-limit
// counters, idempotency scopes). A plain hash of an IPv4 address can be reversed by trying all 2^32 of them; a keyed
// one can't without the secret.
import { createHmac } from 'node:crypto'

export function keyedHash(secret: string, value: string): string {
  return createHmac('sha256', secret).update(value).digest('hex')
}
