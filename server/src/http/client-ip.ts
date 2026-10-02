// The client's IP address, for rate limiting and idempotency scopes.
//
// Behind CloudFront and the load balancer, the socket address is the load balancer's. Each proxy appends the address
// it received the request from to X-Forwarded-For, so with N trusted proxies the client is the Nth entry from the
// right; anything further left was supplied by the client and can be forged. With 0 trusted proxies (local dev,
// tests) the header is ignored.
import { isIP } from 'node:net'
import type { Context } from 'hono'
import type { AppEnv } from './types'

export function clientIp(c: Context<AppEnv>, trustedProxyHops: number): string {
  const socketIp = c.env?.incoming?.socket?.remoteAddress
  if (trustedProxyHops > 0) {
    const forwarded = (c.req.header('x-forwarded-for') ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
    const index = forwarded.length - trustedProxyHops
    // Anything that isn't an IP address (a forged or mangled header) is ignored.
    if (index >= 0 && isIP(forwarded[index]!)) return forwarded[index]!
  }
  return socketIp ?? 'unknown'
}
