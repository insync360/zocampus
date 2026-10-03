# shellcheck shell=bash
# Shared AWS CLI helpers for the deploy and ops scripts (sourced, never run): release.sh, publish-app.sh,
# invalidate-app.sh and lib/tunnel.sh (migrate-remote.sh, scripts/ops/seed-remote.sh).

# The Windows AWS CLI (aws.exe under Git Bash) ends every line of text output with CRLF, and $(...) keeps the
# carriage returns inside multi-line output: a host name, a token, a password or an S3 key would carry one. Every
# captured value, and every listing that feeds a comparison or a delete, goes through aws_out, which drops them and
# keeps the CLI's exit status.
aws_out() {
  local out
  out="$(
    set -o pipefail
    aws "$@" | tr -d '\015'
  )" || return $?
  printf '%s' "$out"
}

# True when the argument holds a control character (C0 or DEL). A key like that never comes from our builds: it means
# the listing was mangled (a carriage return that slipped through) or the bucket holds something we did not put there,
# so the prune loops refuse to delete it.
# An explicit byte range under the C locale: [[:cntrl:]] depends on the locale and, under LC_ALL=C in Git Bash, also
# matched the bytes of UTF-8 characters such as "…", which would refuse a legitimate non-ASCII file name.
has_control_char() {
  local LC_ALL=C
  [[ "$1" == *[$'\001'-$'\037'$'\177']* ]]
}
