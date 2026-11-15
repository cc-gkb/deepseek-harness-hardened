#!/bin/sh
# Allowlist check, offline.
#   1. the committed allowlist passes the offline schema/lock/catalog checks;
#   2. the registry comparison passes against the reviewed registry responses
#      committed in tests/fixtures/registry/ (recorded from
#      registry.npmjs.org; what --online fetches at image build time). They
#      are not derived from the allowlist, so an allowlist and lockfile that
#      were changed together still fail here;
#   3. the comparison fails against a fixture with a tampered sha512;
#   4. the schema check fails for an unpinned version, a non-sha512 hash and
#      an entry nothing needs (the allowlist is an exact set);
#   5. the pnpm guard unit tests pass.
set -eu
repo="$(cd "$(dirname "$0")/.." && pwd)"
checker="${repo}/scripts/check-plugin-allowlist.mjs"
scratch="$(mktemp -d)"
trap 'rm -rf "${scratch}"' EXIT INT TERM

node "${checker}"

mkdir -p "${scratch}/tampered"
node - "${repo}/market/plugin-allowlist.lock.json" "${scratch}" <<'NODE'
const { readFileSync, writeFileSync } = require('node:fs')
const [allowlistPath, scratch] = process.argv.slice(2)
for (const entry of JSON.parse(readFileSync(allowlistPath, 'utf8'))) {
  if (entry.source !== 'registry.npmjs.org') continue
  const file = `${encodeURIComponent(entry.name)}@${entry.version}.json`
  const tampered = 'sha512-' + Buffer.alloc(64, 7).toString('base64')
  writeFileSync(`${scratch}/tampered/${file}`, JSON.stringify({ name: entry.name, version: entry.version, dist: { integrity: tampered } }))
}
const entries = JSON.parse(readFileSync(allowlistPath, 'utf8'))
writeFileSync(`${scratch}/unpinned.json`, JSON.stringify(entries.map(entry => ({ ...entry, version: '^' + entry.version }))))
writeFileSync(`${scratch}/sha1.json`, JSON.stringify(entries.map(entry => ({ ...entry, integrity: 'sha1-AAAAAAAAAAAAAAAAAAAAAAAAAAA=' }))))
writeFileSync(`${scratch}/extra.json`, JSON.stringify([...entries, { name: 'left-pad', version: '1.3.0', integrity: 'sha512-' + 'A'.repeat(86) + '==', source: 'registry.npmjs.org' }]))
NODE

node "${checker}" --registry-fixture "${repo}/tests/fixtures/registry"

expect_failure() {
  label="$1"; shift
  if node "${checker}" "$@" >"${scratch}/out" 2>&1; then
    echo "FAIL allowlist check accepted ${label}" >&2
    cat "${scratch}/out" >&2
    exit 1
  fi
  echo "ok   allowlist check rejected ${label}: $(head -n 1 "${scratch}/out")"
}
expect_failure "a tampered registry sha512" --registry-fixture "${scratch}/tampered"
expect_failure "an unpinned version" --allowlist "${scratch}/unpinned.json"
expect_failure "a non-sha512 integrity" --allowlist "${scratch}/sha1.json"
expect_failure "an entry nothing needs" --allowlist "${scratch}/extra.json"

node --test "${repo}/tests/pnpm-guard.test.cjs"
echo "allowlist check passed"
