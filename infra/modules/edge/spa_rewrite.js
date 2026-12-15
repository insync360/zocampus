// CloudFront Function (cloudfront-js-2.0), viewer request, default behaviour.
// Client-side routes (/parent/fees, /admin/students/123) have no file
// extension in their last segment: serve the SPA shell for them. Real files
// (/assets/index-abc.js, /logo.svg, /manifest.webmanifest) pass through, and
// so does everything under /.well-known/: /.well-known/apple-app-site-association
// has no extension, and iOS must get the file itself, never the SPA shell.
//
// ROOT_HOST / ROOT_REDIRECT: the bare domain's front page only ("https://zocampus.in/") is sent to the landing page
// (www, a separate site). Every other path on the bare domain (/platform, /sign-in, /.well-known, /api) still reaches
// the app. Terraform fills both in (modules/edge root_redirect_url); empty = off, as on staging.
var ROOT_HOST = ''
var ROOT_REDIRECT = ''

function handler(event) {
  var request = event.request
  var uri = request.uri
  if (ROOT_REDIRECT && uri === '/' && request.headers.host && request.headers.host.value === ROOT_HOST) {
    return { statusCode: 301, statusDescription: 'Moved Permanently', headers: { location: { value: ROOT_REDIRECT } } }
  }
  if (uri.indexOf('/.well-known/') === 0) {
    return request
  }
  var last = uri.substring(uri.lastIndexOf('/') + 1)
  if (last.indexOf('.') === -1) {
    request.uri = '/index.html'
  }
  return request
}
