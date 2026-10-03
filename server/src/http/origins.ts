// APP_ORIGINS: the origins the app is served from, for the CORS allow-list and the CSRF Origin check
// (auth/middleware.ts). Two kinds of entry:
//
//   https://staging.zocampus.in      an exact origin (scheme, host, optional port), compared as a whole string;
//   https://*.staging.zocampus.in    the school subdomains: https, exactly ONE DNS label in place of the *, then the
//                                    domain, and nothing else (no port, no path).
//
// The wildcard is matched by an exact suffix on the parsed host, never as a regular expression or a "contains", so
// look-alikes fail: evil-staging.zocampus.in (no dot before the domain), aarambh.staging.zocampus.in.attacker.com (not
// a suffix), a.b.staging.zocampus.in (two labels: the certificate's *.<domain> covers one), http:// (not https), and
// https://aarambh.staging.zocampus.in:8443 (a port). It matches the school subdomains the CloudFront distribution
// serves (infra/modules/edge: <domain> and *.<domain>), all of which serve our own app.

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/
// At least two labels after the *: a wildcard over a whole top-level domain (https://*.in) is never meant.
const DOMAIN = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/
const WILDCARD_PREFIX = 'https://*.'
// Domains where other people own the subdomains: a wildcard over one would trust strangers' sites.
const SHARED_SUFFIXES = [
  'cloudfront.net',
  'amazonaws.com',
  'amazonses.com',
  'co.in',
  'org.in',
  'net.in',
  'gov.in',
  'ac.in',
  'edu.in',
  'co.uk',
  'github.io',
  'vercel.app',
  'netlify.app',
  'pages.dev',
  'herokuapp.com',
  'azurewebsites.net',
  'appspot.com',
]

/** An exact origin as the browser sends it: http(s), host and optional port, nothing else. */
export function isExactOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === value && !value.includes('*')
  } catch {
    return false
  }
}

/** https://*.<domain>: one subdomain label of <domain>, https only. */
export function isWildcardOrigin(value: string): boolean {
  if (!value.startsWith(WILDCARD_PREFIX)) return false
  const domain = value.slice(WILDCARD_PREFIX.length)
  return DOMAIN.test(domain) && !SHARED_SUFFIXES.some((shared) => domain === shared || domain.endsWith(`.${shared}`))
}

/** Whether an Origin header is one of the APP_ORIGINS entries `allowed` (exact entries are looked up in a set). */
export function originMatcher(allowed: readonly string[]): (origin: string) => boolean {
  const exact = new Set(allowed.filter((o) => !isWildcardOrigin(o)))
  const domains = allowed.filter(isWildcardOrigin).map((o) => o.slice(WILDCARD_PREFIX.length))
  return (origin) => exact.has(origin) || domains.some((domain) => matchesWildcard(domain, origin))
}

/** The first exact entry (a usable link origin), skipping wildcards. */
export function firstExactOrigin(allowed: readonly string[]): string | undefined {
  return allowed.find((o) => !isWildcardOrigin(o))
}

function matchesWildcard(domain: string, origin: string): boolean {
  if (!origin.startsWith('https://')) return false
  const host = origin.slice('https://'.length)
  // An Origin header is scheme://host[:port] and nothing else; browsers send the host in lowercase. The label may only
  // hold [a-z0-9-], so a port, a path, userinfo, a second label, upper case or anything else fails it.
  if (!host.endsWith(`.${domain}`)) return false
  return LABEL.test(host.slice(0, -(domain.length + 1)))
}
