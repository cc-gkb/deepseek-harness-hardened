#!/bin/sh
# Removal check for the remote desktop and the removed variants.
# Fails if any removed component is still referenced in the tree, in file
# contents or in file names, matching case-insensitively.
#
# Explicit exclusions (each one has to name what was removed):
#   NOTICE, UPSTREAM.md     attribution and the list of upstream changes
#   CHANGELOG.md            upstream release history, kept verbatim below the
#                           hardened entry
#   tests/removal-check.sh  this script (the term list)
#   tests/desktop-artifacts.txt
#                           the list of desktop binaries/paths/routes/ports the
#                           build and smoke test assert are absent
#   scripts/check-no-mirror-hosts
#                           the mirror host names it rejects
#   image/patches/dsh-plugin-manager-no-remote-detail.mjs
#                           matches the upstream NPMMIRROR_REGISTRY constant
#                           in order to replace its value
#   tests/lib/vendor/       the vendored YAML library (third-party text)
#   tests/exposure-check.mjs
#                           names the port it rejects
# One line-level exception: a SECURITY.md network-table row that contains
# "an optional bundle, not loaded by default" may name the host that bundle
# contacts (it documents upstream behaviour the user can enable).
# Lockfiles (**/package-lock.json) are checked separately with their
# "integrity" lines ignored: base64 sha512 values can contain a term by
# chance (e.g. "6080") without referring to anything.
set -eu
repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "${repo}"

terms='novnc|websockify|6080|bwrap|ungoogled|podman|helm|npmmirror|hf-mirror|tencent|gh-proxy|ghfast|jsdelivr|taobao|huaweicloud|x11vnc|browser-desktop'

set -- \
  --glob '!.git/' --glob '!**/node_modules/**' \
  --glob '!NOTICE' --glob '!UPSTREAM.md' --glob '!CHANGELOG.md' \
  --glob '!tests/removal-check.sh' --glob '!tests/desktop-artifacts.txt' \
  --glob '!scripts/check-no-mirror-hosts' \
  --glob '!image/patches/dsh-plugin-manager-no-remote-detail.mjs' \
  --glob '!tests/lib/vendor/**' --glob '!tests/exposure-check.mjs'

status=0
hits="$(rg --hidden --no-ignore --ignore-case --line-number "$@" --glob '!**/package-lock.json' -e "${terms}" . \
  | rg --invert-match '^\./SECURITY\.md:[0-9]+:\| .*an optional bundle, not loaded by default' || true)"
if [ -n "${hits}" ]; then
  printf '%s\n' "${hits}"
  echo "FAIL removed components are still referenced (matches above)" >&2
  status=1
fi
if rg --hidden --no-ignore --ignore-case --line-number "$@" --glob '**/package-lock.json' -e "${terms}" . \
    | rg --invert-match '^[^:]+:[0-9]+:\s*"integrity": "sha512-[A-Za-z0-9+/]+=*",?$'; then
  echo "FAIL a lockfile refers to a removed component (matches above)" >&2
  status=1
fi
if rg --hidden --no-ignore --files "$@" . | rg --ignore-case -e "${terms}"; then
  echo "FAIL file names still refer to removed components (above)" >&2
  status=1
fi
# Ports, base images and the host allowlist (tests/exposure-check.mjs).
if ! node "${repo}/tests/exposure-check.mjs"; then
  status=1
fi
if [ "${status}" -eq 0 ]; then
  echo "removal check passed: no match for /${terms}/i outside the listed exclusions"
fi
exit "${status}"
