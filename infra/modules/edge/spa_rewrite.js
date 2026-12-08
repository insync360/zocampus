// CloudFront Function (cloudfront-js-2.0), viewer request, default behaviour.
// Client-side routes (/parent/fees, /admin/students/123) have no file
// extension in their last segment: serve the SPA shell for them. Real files
// (/assets/index-abc.js, /logo.svg, /manifest.webmanifest) pass through, and
// so does everything under /.well-known/: /.well-known/apple-app-site-association
// has no extension, and iOS must get the file itself, never the SPA shell.
function handler(event) {
  var request = event.request
  var uri = request.uri
  if (uri.indexOf('/.well-known/') === 0) {
    return request
  }
  var last = uri.substring(uri.lastIndexOf('/') + 1)
  if (last.indexOf('.') === -1) {
    request.uri = '/index.html'
  }
  return request
}
