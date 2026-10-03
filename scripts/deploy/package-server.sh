#!/usr/bin/env bash
# Packages the API server into server-<sha>.tgz (the server artifact contract in docs/backend/deploy.md).
#
# Usage (from the repo root, after `npm run server:build`):
#   bash scripts/deploy/package-server.sh <40-char git sha> <output dir>
#
# The archive is flat: package.json (the server's), dist/ (the esbuild bundle and its source map), certs/ (the RDS CA
# bundle the server verifies the database's TLS certificate against: DB_SSL_CA), node_modules/ (production
# dependencies of the server workspace only) and REVISION (the sha). Instances extract it and run
# `node --enable-source-maps dist/index.js` from the extracted directory.
#
# Run it on the same CPU architecture as the servers (arm64, t4g): npm picks platform-specific optional
# dependencies for the machine it runs on.
set -euo pipefail

sha="${1:-}"
out_dir="${2:-}"
if [[ ! "$sha" =~ ^[0-9a-f]{40}$ ]] || [[ -z "$out_dir" ]]; then
  echo "usage: package-server.sh <40-char git sha> <output dir>" >&2
  exit 2
fi
if [[ ! -f server/dist/index.js ]]; then
  echo "server/dist/index.js is missing: run npm run server:build first" >&2
  exit 1
fi
# Without the CA bundle the server can't verify the database (DB_SSL_CA) and refuses to start on AWS.
if ! grep -q -- '-----BEGIN CERTIFICATE-----' server/certs/rds-global-bundle.pem 2>/dev/null; then
  echo "server/certs/rds-global-bundle.pem is missing or not a PEM bundle (see server/certs/README.md)" >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/install/server" "$work/pkg" "$out_dir"

# A production install of the server workspace alone, from the repo's lockfile. The root package.json is needed
# for the lockfile to match, but --include-workspace-root=false keeps the React app's dependencies out.
cp package.json package-lock.json "$work/install/"
cp server/package.json "$work/install/server/"
(
  cd "$work/install"
  npm ci --omit=dev --workspace=@school-os/server --include-workspace-root=false --no-audit --no-fund
)

cp -R server/dist "$work/pkg/dist"
cp server/package.json "$work/pkg/package.json"
mkdir -p "$work/pkg/certs"
cp server/certs/rds-global-bundle.pem "$work/pkg/certs/rds-global-bundle.pem"
mkdir -p "$work/pkg/node_modules"
if [[ -d "$work/install/node_modules" ]]; then
  cp -R "$work/install/node_modules/." "$work/pkg/node_modules/"
fi
# Versions npm could not hoist live under the workspace; they take precedence for the server.
if [[ -d "$work/install/server/node_modules" ]]; then
  cp -R "$work/install/server/node_modules/." "$work/pkg/node_modules/"
fi
# Drop the workspace's link to itself and npm's install bookkeeping.
rm -rf "$work/pkg/node_modules/@school-os/server" "$work/pkg/node_modules/.package-lock.json"
find "$work/pkg/node_modules" -mindepth 1 -type d -empty -delete
# The archive is built on arm64 but the deploy job runs dist/migrate.js from it on an x64 runner, and the servers
# have no compiler: production dependencies must be pure JavaScript. Fail on any native addon.
native="$(find "$work/pkg/node_modules" \( -name '*.node' -o -name 'binding.gyp' \) -print | sed -n '1,5p')"
if [[ -n "$native" ]]; then
  echo "native modules in the production dependencies (the archive must be pure JavaScript):" >&2
  echo "$native" >&2
  exit 1
fi
echo "$sha" >"$work/pkg/REVISION"

tar -czf "$out_dir/server-$sha.tgz" -C "$work/pkg" .
echo "Packaged $out_dir/server-$sha.tgz"
# The first entries, for the log. sed reads the whole listing (head would stop early, and tar would then die of
# SIGPIPE, exit 141, failing the script under pipefail).
tar -tzf "$out_dir/server-$sha.tgz" | sed -n '1,20p'
