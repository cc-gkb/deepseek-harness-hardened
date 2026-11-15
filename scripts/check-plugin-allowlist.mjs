#!/usr/bin/env node
// Validate market/plugin-allowlist.lock.json.
//
//   node scripts/check-plugin-allowlist.mjs [--allowlist FILE] [--catalog FILE]
//        [--market-lock FILE] [--online | --registry-fixture DIR]
//
// Offline checks (always):
//   - the file is a JSON array of {name, version, integrity, source};
//   - registry entries: exact semver version, sha512 SRI integrity,
//     source "registry.npmjs.org"; GitHub entries: source
//     "github:owner/repo#<40-hex commit>";
//   - no duplicate names;
//   - dshmarket is present and matches market/package-lock.json exactly;
//   - every npm plugin in the baked catalog is allowlisted at the same version;
//   - the set of allowlisted names is exactly dshmarket plus the baked
//     catalog's npm plugins: an extra entry fails.
// --online: fetch https://registry.npmjs.org/<name>/<version> for every
//   registry entry and require dist.integrity to equal the allowlist value.
//   The image build runs this; any mismatch or fetch failure fails the build.
// --registry-fixture DIR: same comparison against DIR/<encoded-name>@<version>.json
//   (tests/allowlist-check.sh uses the reviewed registry responses committed
//   in tests/fixtures/registry/, recorded from registry.npmjs.org).
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(name)
  return index === -1 ? fallback : args[index + 1]
}
const allowlistPath = option('--allowlist', join(repo, 'market/plugin-allowlist.lock.json'))
const catalogPath = option('--catalog', join(repo, 'market/catalog.json'))
const marketLockPath = option('--market-lock', join(repo, 'market/package-lock.json'))
const fixtureDir = option('--registry-fixture', null)
const online = args.includes('--online')
const REGISTRY = 'https://registry.npmjs.org'

const errors = []
const fail = message => errors.push(message)

const EXACT_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/
const SHA512_SRI = /^sha512-[A-Za-z0-9+/]{86}==$/
const NPM_NAME = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const GITHUB_SOURCE = /^github:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#[0-9a-f]{40}$/

let allowlist
try {
  allowlist = JSON.parse(readFileSync(allowlistPath, 'utf8'))
} catch (error) {
  console.error(`cannot read allowlist ${allowlistPath}: ${error.message}`)
  process.exit(1)
}

if (!Array.isArray(allowlist)) fail('allowlist must be a JSON array')
const seen = new Set()
for (const [index, entry] of (Array.isArray(allowlist) ? allowlist : []).entries()) {
  const label = `entry ${index} (${entry?.name ?? '?'})`
  if (entry === null || typeof entry !== 'object') { fail(`${label}: not an object`); continue }
  const keys = Object.keys(entry).sort().join(',')
  if (keys !== 'integrity,name,source,version') fail(`${label}: keys must be exactly name, version, integrity, source (got ${keys})`)
  if (typeof entry.name !== 'string' || !NPM_NAME.test(entry.name)) fail(`${label}: invalid package name`)
  if (seen.has(entry.name)) fail(`${label}: duplicate name`)
  seen.add(entry.name)
  if (entry.source === 'registry.npmjs.org') {
    if (typeof entry.version !== 'string' || !EXACT_SEMVER.test(entry.version)) fail(`${label}: version must be an exact semver version`)
    if (typeof entry.integrity !== 'string' || !SHA512_SRI.test(entry.integrity)) fail(`${label}: integrity must be a sha512 SRI string`)
  } else if (typeof entry.source === 'string' && GITHUB_SOURCE.test(entry.source)) {
    if (typeof entry.version !== 'string' || entry.version.length === 0) fail(`${label}: version required`)
    if (typeof entry.integrity !== 'string' || !SHA512_SRI.test(entry.integrity)) fail(`${label}: integrity must be a sha512 SRI string of the packed tarball`)
  } else {
    fail(`${label}: source must be "registry.npmjs.org" or "github:owner/repo#<40-hex sha>"`)
  }
}

const byName = new Map((Array.isArray(allowlist) ? allowlist : []).map(entry => [entry?.name, entry]))

// dshmarket pin must agree with the committed market lockfile.
const market = byName.get('dshmarket')
if (!market) {
  fail('dshmarket must be pinned in the allowlist')
} else if (existsSync(marketLockPath)) {
  const lock = JSON.parse(readFileSync(marketLockPath, 'utf8'))
  const locked = lock.packages?.['node_modules/dshmarket']
  if (!locked) fail('market/package-lock.json does not lock dshmarket')
  else {
    if (locked.version !== market.version) fail(`dshmarket version ${market.version} != lockfile ${locked.version}`)
    if (locked.integrity !== market.integrity) fail('dshmarket integrity differs between allowlist and market/package-lock.json')
    if (locked.resolved !== `${REGISTRY}/dshmarket/-/dshmarket-${market.version}.tgz`) fail(`dshmarket lockfile resolved URL is not on registry.npmjs.org: ${locked.resolved}`)
  }
}

// Every npm plugin in the baked catalog must be allowlisted at that version.
if (existsSync(catalogPath)) {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'))
  for (const plugin of catalog.plugins ?? []) {
    if (plugin.npm === null || plugin.npm === undefined) {
      fail(`catalog entry ${plugin.name}: only npm-published allowlisted plugins may be baked into the catalog`)
      continue
    }
    const entry = byName.get(plugin.npm)
    if (!entry) fail(`catalog plugin ${plugin.npm} is not in the allowlist`)
    else if (entry.version !== plugin.version) fail(`catalog plugin ${plugin.npm}@${plugin.version} != allowlist ${entry.version}`)
    if (Array.isArray(plugin.screenshots) && plugin.screenshots.length > 0) fail(`catalog plugin ${plugin.npm}: remote screenshots are not allowed in the baked catalog`)
    if (plugin.icon) fail(`catalog plugin ${plugin.npm}: remote icons are not allowed in the baked catalog`)
  }
  if (catalog.count !== (catalog.plugins ?? []).length) fail('catalog count does not match its plugin list')
}

// The allowlist is exactly what the image needs: dshmarket (from the market
// lockfile) plus every npm plugin the baked catalog offers.
{
  const expected = new Set(['dshmarket'])
  if (existsSync(catalogPath)) {
    for (const plugin of JSON.parse(readFileSync(catalogPath, 'utf8')).plugins ?? []) if (typeof plugin.npm === 'string') expected.add(plugin.npm)
  }
  for (const entry of Array.isArray(allowlist) ? allowlist : []) {
    if (typeof entry?.name === 'string' && !expected.has(entry.name)) fail(`${entry.name} is in the allowlist but neither the market lockfile nor the baked catalog needs it (the allowlist must be an exact set)`)
  }
  for (const name of expected) if (!byName.has(name)) fail(`${name} is required (market lockfile or baked catalog) but missing from the allowlist`)
}

async function packument(name, version) {
  if (fixtureDir) {
    const file = join(fixtureDir, `${encodeURIComponent(name)}@${version}.json`)
    return JSON.parse(readFileSync(file, 'utf8'))
  }
  const url = `${REGISTRY}/${name.startsWith('@') ? '@' + encodeURIComponent(name.slice(1)) : encodeURIComponent(name)}/${encodeURIComponent(version)}`
  const response = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
  return await response.json()
}

if (errors.length === 0 && (online || fixtureDir)) {
  for (const entry of allowlist) {
    if (entry.source !== 'registry.npmjs.org') continue
    try {
      const meta = await packument(entry.name, entry.version)
      if (meta.version !== entry.version) fail(`${entry.name}: registry returned version ${meta.version}`)
      if (meta.dist?.integrity !== entry.integrity) fail(`${entry.name}@${entry.version}: registry integrity ${meta.dist?.integrity} != allowlist ${entry.integrity}`)
    } catch (error) {
      fail(`${entry.name}@${entry.version}: registry check failed: ${error.message}`)
    }
  }
}

if (errors.length > 0) {
  for (const message of errors) console.error(`allowlist check: ${message}`)
  process.exit(1)
}
console.log(`allowlist check passed: ${allowlist.length} entr${allowlist.length === 1 ? 'y' : 'ies'}${online ? ' (verified against registry.npmjs.org)' : fixtureDir ? ' (verified against fixture registry)' : ' (offline)'}`)
