#!/usr/bin/env bash
# Verify a build made with the PRODUCTION configuration (VITE_MINEGUARD_ENV=production).
#
# Used by the pull-request CI job ("Validate"), so a change that would break or
# mis-configure the production bundle is caught BEFORE merge rather than at deploy
# time. These checks mirror the ones .github/workflows/deploy-production.yml runs on
# the final release build; keep the two in step. This script builds nothing, deploys
# nothing and needs no secrets: it only reads the build output directory.
#
# Usage: scripts/verify-production-bundle.sh <production-build-dir> [<normal-build-dir>]
#   GITHUB_REPOSITORY  owner/repo (set automatically in GitHub Actions); decides the
#                      expected asset base path, exactly as the real build does.
#   VITE_VAPID_PUBLIC_KEY  optional; when set, it must be embedded in the bundle.
set -euo pipefail

DIR="${1:?usage: verify-production-bundle.sh <production-build-dir> [<normal-build-dir>]}"
CONTROL="${2:-}"
DEMO_MARKER="Load demo data"

fail() { echo "FAIL: $*" >&2; exit 1; }

[ -d "$DIR" ] || fail "$DIR does not exist (was the production build run?)"
[ -n "${GITHUB_REPOSITORY:-}" ] || fail "GITHUB_REPOSITORY is not set (it decides the asset base path)"

# 1. Production flags are really in effect: the demo-data seeding UI is compiled out.
if grep -rq -- "$DEMO_MARKER" "$DIR/assets/"; then
  fail "demo seed UI ('$DEMO_MARKER') is present in the production bundle"
fi
# Control: that same marker must exist in a normal build, otherwise the check above proves nothing.
if [ -n "$CONTROL" ]; then
  if ! grep -rq -- "$DEMO_MARKER" "$CONTROL/assets/"; then
    echo "::warning title=production bundle check is stale::'$DEMO_MARKER' no longer appears in a normal build, so the 'no demo UI in production' check is vacuous. Update DEMO_MARKER in scripts/verify-production-bundle.sh."
  fi
fi

# 2. The files a deployment needs are there.
for f in index.html manifest.webmanifest sw.js; do [ -f "$DIR/$f" ] || fail "$f missing from the build"; done
[ -d "$DIR/icons" ] || fail "icons/ missing from the build"

# 3. index.html is the built page for the repository's base path, not the dev entry.
REPO_BASE="/${GITHUB_REPOSITORY#*/}/"
grep -q "src=\"${REPO_BASE}assets/" "$DIR/index.html" || fail "index.html does not reference ${REPO_BASE}assets/ (wrong base path)"
if grep -q '/src/main.tsx' "$DIR/index.html"; then fail "raw dev entry (/src/main.tsx) in built index.html"; fi
grep -q "Content-Security-Policy" "$DIR/index.html" || fail "production CSP meta tag missing from index.html"

# 4. Push key: when the variable is provided to the build it must be in the bundle.
if [ -n "${VITE_VAPID_PUBLIC_KEY:-}" ]; then
  grep -rqF -- "$VITE_VAPID_PUBLIC_KEY" "$DIR/assets/" || fail "VITE_VAPID_PUBLIC_KEY not found in the built bundle"
else
  echo "::notice title=push key not checked::VITE_VAPID_PUBLIC_KEY is not available to this run (forks and runs without repository variables); the release build still requires it."
fi

echo "Production bundle checks passed for $DIR (base ${REPO_BASE})"
