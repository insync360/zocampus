// The app's Content Security Policy and security headers (Prompt 36), written once:
//
//   - every production build carries the policy as a <meta http-equiv> in index.html (cspPlugin, below), so it holds
//     from the next deploy without an infrastructure change;
//   - the CloudFront response headers policy for the app (infra/modules/edge, needs the owner's OK to apply) sends the
//     same policy as a header, plus frame-ancestors and the headers a meta tag can't carry;
//   - `vite preview` sends the headers too, so a local scan (OWASP ZAP) sees what production will.
//
// Browsers enforce every policy they are given, so the meta tag and the header together allow only what both allow.
// The API sends its own, stricter policy (default-src 'none'; server/src/http/middleware.ts).
//
// Third parties, and why: Google Fonts (the CSS from fonts.googleapis.com, the files from fonts.gstatic.com) and
// Razorpay Checkout (its script from checkout.razorpay.com, its frame from api.razorpay.com; src/components/parent/
// razorpayCheckout.ts). Razorpay's exact hosts can only be confirmed against a live account: check the console for
// violations on staging before turning a real gateway on (docs/security/asvs-l2.md).
//
// Scripts: no 'unsafe-inline' and no 'unsafe-eval' (the build has no inline script and nothing that evals).
// Styles keep 'unsafe-inline': sonner and Radix's scroll lock inject <style> elements at runtime (no nonce is possible
// on a static site), and the print pages render <style>. Inline styles can't run script; the risk is CSS-based data
// exfiltration after an injection, which no HTML sink in the app allows.

/**
 * Uploads go straight to S3 (a presigned PUT from the app's data layer): any bucket in the region in the build, since
 * one build is promoted from staging to production; the CloudFront header names the environment's own bucket.
 */
export const S3_REGION_ORIGIN = 'https://*.s3.ap-south-1.amazonaws.com'

const RAZORPAY = {
  script: ['https://checkout.razorpay.com'],
  frame: ['https://api.razorpay.com', 'https://checkout.razorpay.com'],
  connect: ['https://api.razorpay.com', 'https://lumberjack.razorpay.com'],
  img: ['https://cdn.razorpay.com'],
}

export interface CspOptions {
  /** Where the browser uploads files (the environment's files bucket, or S3_REGION_ORIGIN). */
  filesOrigin: string
  /** The header form adds frame-ancestors, which a meta tag ignores (and browsers warn about). */
  form: 'header' | 'meta'
}

export function appCsp({ filesOrigin, form }: CspOptions): string {
  const directives: [string, string[]][] = [
    ['default-src', ["'self'"]],
    ['script-src', ["'self'", ...RAZORPAY.script]],
    ['style-src', ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com']],
    ['font-src', ["'self'", 'https://fonts.gstatic.com']],
    ['img-src', ["'self'", 'data:', 'blob:', ...RAZORPAY.img]],
    ['connect-src', ["'self'", filesOrigin, ...RAZORPAY.connect]],
    ['frame-src', RAZORPAY.frame],
    ['worker-src', ["'self'"]],
    ['manifest-src', ["'self'"]],
    ['media-src', ["'self'"]],
    ['object-src', ["'none'"]],
    ['base-uri', ["'none'"]],
    ['form-action', ["'self'"]],
  ]
  if (form === 'header') directives.push(['frame-ancestors', ["'none'"]])
  return directives.map(([name, values]) => `${name} ${values.join(' ')}`).join('; ')
}

/**
 * The browser features the app may use. Camera for a document photo through the file picker needs nothing here (a
 * file input is not getUserMedia); payment for Razorpay's frame (Payment Request inside its checkout).
 */
export const PERMISSIONS_POLICY =
  'camera=(), microphone=(), geolocation=(), usb=(), serial=(), bluetooth=(), hid=(), midi=(), magnetometer=(), ' +
  'gyroscope=(), accelerometer=(), display-capture=(), interest-cohort=(), payment=(self "https://api.razorpay.com")'

/** Every header the app's pages get (CloudFront in production, `vite preview` locally). */
export function appSecurityHeaders(filesOrigin: string): Record<string, string> {
  return {
    'Content-Security-Policy': appCsp({ filesOrigin, form: 'header' }),
    'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': PERMISSIONS_POLICY,
    // allow-popups: Razorpay's checkout may open a bank's page in a popup, which must keep its opener.
    'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
  }
}

/** The <meta> tag for index.html: first in <head>, before anything it governs (the Google Fonts link). */
export function cspMetaTag(): string {
  return `<meta http-equiv="Content-Security-Policy" content="${appCsp({ filesOrigin: S3_REGION_ORIGIN, form: 'meta' })}" />`
}
