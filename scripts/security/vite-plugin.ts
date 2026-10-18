// The app's CSP in every production build, and its security headers on `vite preview` (Prompt 36; scripts/security/
// csp.ts). `npm run dev` gets neither: Vite's dev server injects inline scripts (the React refresh preamble) that a
// strict policy would block.
import type { Plugin } from 'vite'
import { appSecurityHeaders, cspMetaTag, S3_REGION_ORIGIN } from './csp.ts'

/**
 * Puts the CSP meta tag at the top of <head>, right after the charset (which must stay in the first 1024 bytes), before
 * anything it governs. Throws on a page without a <head>, rather than shipping it unprotected.
 */
export function withCspMeta(html: string): string {
  const head = /<head[^>]*>/i.exec(html)
  if (!head) throw new Error('index.html has no <head>: nowhere to put the Content Security Policy')
  const charset = /<meta charset[^>]*>/i.exec(html.slice(head.index))
  const after = charset ? head.index + charset.index + charset[0].length : head.index + head[0].length
  const at = after
  return `${html.slice(0, at)}\n    ${cspMetaTag()}${html.slice(at)}`
}

export function securityHeaders(): Plugin {
  return {
    name: 'school-os:security-headers',
    transformIndexHtml: {
      order: 'post',
      handler: (html, ctx) => (ctx.server ? html : withCspMeta(html)),
    },
    configurePreviewServer(server) {
      const headers = appSecurityHeaders(S3_REGION_ORIGIN)
      server.middlewares.use((_req, res, next) => {
        for (const [name, value] of Object.entries(headers)) res.setHeader(name, value)
        next()
      })
    },
  }
}
