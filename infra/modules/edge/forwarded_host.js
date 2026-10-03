// CloudFront Function (cloudfront-js-2.0), viewer request, /api/* behaviour.
// The origin request policy forwards every viewer header except Host, so the API can't see which address (which
// school's subdomain) the browser asked for. Pass it on as X-Forwarded-Host, always overwriting whatever the client
// sent, so the API (TRUST_FORWARDED_HOST=true) can trust it. Nothing else changes.
function handler(event) {
  var request = event.request
  var host = request.headers.host ? request.headers.host.value : ''
  request.headers['x-forwarded-host'] = { value: host }
  return request
}
