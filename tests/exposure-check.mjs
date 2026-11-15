#!/usr/bin/env node
// Exposure and supply-source check (offline). Run from anywhere; reads the
// repository this file belongs to.
//
// 1. Ports: the default Dockerfile EXPOSEs exactly 3080; the variant
//    Dockerfiles EXPOSE nothing; every Compose file publishes at most
//    127.0.0.1:${DSH_PORT:-3080}:3080 (no other mapping, no range, no
//    `expose:`, no host networking).
// 2. Images: every FROM resolves to an earlier build stage, the allowlisted
//    digest-pinned Node.js base, or this project's own GHCR repository by
//    digest. No other Docker Hub reference (docker.io, index.docker.io,
//    registry-1.docker.io, or a bare name such as node:20) is allowed in a
//    Dockerfile, Compose file, workflow, script, Makefile or .env.example.
// 3. Hosts: every URL in the build, runtime and CI files names a host on
//    the allowlist below; npm/pnpm registry settings name the official
//    registry; lockfiles resolve only from registry.npmjs.org.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseYaml } from './lib/yaml.mjs'
import { instructions, stages } from './lib/dockerfile.mjs'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = file => readFileSync(join(repo, file), 'utf8')
const failures = []
const passes = []
const check = (ok, message) => (ok ? passes : failures).push(message)
const fail = message => failures.push(message)

export const NODE_BASE = 'docker.io/library/node:24-trixie@sha256:6e5d4c38403930b420404f190be8563396dca2bd156a6cb4722707b0efcf6fc1'
const OWN_REPOSITORY = 'ghcr.io/cc-gkb/deepseek-harness-hardened'
const DIGEST = /@sha256:[0-9a-f]{64}$/
const PUBLISHED_PORT = '127.0.0.1:${DSH_PORT:-3080}:3080'

// Hosts the build, runtime and CI may name, each with the reason it is needed.
export const HOST_ALLOWLIST = new Map([
  ['registry.npmjs.org', 'official npm registry: lockfile tarballs, pnpm plugin installs, allowlist verification'],
  ['github.com', 'source repositories, release downloads of pinned tools (gh, CI linters and scanners)'],
  ['codeload.github.com', 'Super Agent source tarball at a pinned commit (sha256-checked)'],
  ['objects.githubusercontent.com', 'GitHub release download redirect target'],
  ['release-assets.githubusercontent.com', 'GitHub release download redirect target (current host for release assets)'],
  ['snapshot.debian.org', 'Debian packages from a fixed snapshot timestamp (apt pin)'],
  ['token.actions.githubusercontent.com', 'GitHub Actions OIDC issuer named in cosign verification (identity string, not a download)'],
  ['awesome-dsh-plugin.com', 'dshmarket online catalog; contacted only when the operator sets DSH_MARKET_ONLINE_CATALOG=1'],
])
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '0.0.0.0'])
// RFC 2606 / RFC 6761 names used only as test values.
const RESERVED = /(^|\.)(example|test|invalid|localhost)$|^example\.(com|net|org)$/

// ---------------------------------------------------------------- ports
function exposedPorts(file) {
  const ports = []
  for (const instruction of instructions(read(file))) {
    if (instruction.keyword !== 'EXPOSE') continue
    for (const token of instruction.args.split(/\s+/).filter(Boolean)) ports.push({ token, line: instruction.line })
  }
  return ports
}
function portRangeIncludes(spec, port) {
  const match = /^(\d+)(?:-(\d+))?$/.exec(spec)
  if (!match) return false
  const low = Number(match[1])
  const high = match[2] === undefined ? low : Number(match[2])
  return port >= low && port <= high
}
{
  const exposed = exposedPorts('Dockerfile')
  check(exposed.length === 1 && /^3080(\/tcp)?$/.test(exposed[0].token),
    `Dockerfile: EXPOSE must be exactly 3080 (found: ${exposed.map(p => p.token).join(' ') || 'none'})`)
  for (const port of exposed) {
    const number = port.token.split('/')[0]
    if (portRangeIncludes(number, 6080)) fail(`Dockerfile:${port.line}: EXPOSE ${port.token} covers port 6080`)
  }
  for (const file of dockerfiles().filter(file => file !== 'Dockerfile')) {
    const ports = exposedPorts(file)
    check(ports.length === 0, `${file}: no EXPOSE (inherits 3080 from the default image)${ports.length ? ` - found EXPOSE ${ports.map(p => p.token).join(' ')}` : ''}`)
    for (const port of ports) if (portRangeIncludes(port.token.split('/')[0], 6080)) fail(`${file}:${port.line}: EXPOSE ${port.token} covers port 6080`)
  }
}

function composeFiles() {
  return readdirSync(repo).filter(name => /^(docker-)?compose(\.[A-Za-z0-9_-]+)?\.ya?ml$/.test(name)).sort()
}
function describePort(entry) {
  return typeof entry === 'string' || typeof entry === 'number' ? String(entry) : JSON.stringify(entry)
}
function portCovers6080(entry) {
  const text = describePort(entry)
  for (const piece of text.match(/\d+(?:-\d+)?/g) ?? []) if (portRangeIncludes(piece, 6080)) return true
  return false
}
for (const file of composeFiles()) {
  let doc
  try {
    doc = parseYaml(read(file), file)
  } catch (error) {
    fail(`${file}: not valid YAML: ${error.message}`)
    continue
  }
  for (const [name, service] of Object.entries(doc?.services ?? {})) {
    for (const entry of service?.ports ?? []) {
      if (portCovers6080(entry)) fail(`${file}: service ${name} publishes port 6080 (${describePort(entry)})`)
      check(entry === PUBLISHED_PORT, `${file}: service ${name} port ${describePort(entry)} must be "${PUBLISHED_PORT}" (127.0.0.1:3080 only)`)
    }
    if (service?.expose !== undefined) fail(`${file}: service ${name} uses expose: ${JSON.stringify(service.expose)} (ports are published only by compose.yaml on 127.0.0.1:3080)`)
    if (service?.network_mode !== undefined && /host/.test(String(service.network_mode))) fail(`${file}: service ${name} uses network_mode ${service.network_mode}`)
    if (file === 'compose.yaml' && name === 'deepseek-harness') {
      check(Array.isArray(service.ports) && service.ports.length === 1 && service.ports[0] === PUBLISHED_PORT,
        `${file}: deepseek-harness publishes exactly ${PUBLISHED_PORT}`)
    }
  }
}

// ---------------------------------------------------------------- images
function dockerfiles() {
  return readdirSync(repo).filter(name => /^Dockerfile(\.[A-Za-z0-9_-]+)?$/.test(name)).sort()
}
const HUB_HOSTS = /(^|[^A-Za-z0-9.-])(docker\.io|index\.docker\.io|registry-1\.docker\.io|hub\.docker\.com)(?![A-Za-z0-9-])/i

// An image reference must be on an explicit registry host, pinned by digest,
// and either the allowlisted Node.js base or this project's own repository.
function imageProblem(image) {
  if (image === undefined || image === '') return 'is empty'
  if (image === NODE_BASE) return null
  const firstPart = image.split('/')[0]
  const hasRegistry = image.includes('/') && (firstPart.includes('.') || firstPart.includes(':') || firstPart === 'localhost')
  if (!hasRegistry) return `is a bare Docker Hub name (${image})`
  if (/^(docker\.io|index\.docker\.io|registry-1\.docker\.io)$/i.test(firstPart)) return `is on Docker Hub (${image}); only the allowlisted ${NODE_BASE} is permitted`
  if (!DIGEST.test(image)) return `is not pinned by digest (${image})`
  if (!image.startsWith(`${OWN_REPOSITORY}@sha256:`)) return `is not an allowlisted image (${image})`
  return null
}

for (const file of dockerfiles()) {
  const { globalArgs, stages: list } = stages(read(file))
  const names = new Set()
  for (const stage of list) {
    if (names.has(stage.raw)) { names.add(stage.name); continue }
    const variable = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(stage.raw)
    if (variable) {
      const [, name] = variable
      if (name !== 'NODE_IMAGE' && name !== 'BASE_IMAGE') fail(`${file}:${stage.line}: FROM \${${name}} - only NODE_IMAGE and BASE_IMAGE may select a base image`)
      if (!(name in globalArgs)) fail(`${file}:${stage.line}: FROM \${${name}} has no default before the first FROM`)
      const problem = imageProblem(globalArgs[name])
      if (problem) fail(`${file}:${stage.line}: FROM \${${name}}: default ${name} ${problem}`)
      if (name === 'NODE_IMAGE' && globalArgs[name] !== NODE_BASE) fail(`${file}: NODE_IMAGE default must be the allowlisted digest-pinned base ${NODE_BASE}`)
      if (name === 'BASE_IMAGE' && !(globalArgs[name] ?? '').startsWith(`${OWN_REPOSITORY}@sha256:`)) fail(`${file}: BASE_IMAGE default must be ${OWN_REPOSITORY}@sha256:<digest>`)
    } else {
      const problem = imageProblem(stage.raw)
      fail(`${file}:${stage.line}: FROM ${stage.raw} ${problem ?? 'must use NODE_IMAGE, BASE_IMAGE or an earlier stage'}`)
    }
    if (stage.name) names.add(stage.name)
  }
  check(true, `${file}: ${list.length} FROM line(s) checked`)
}

for (const file of composeFiles()) {
  let doc
  try { doc = parseYaml(read(file), file) } catch { continue }
  for (const [name, service] of Object.entries(doc?.services ?? {})) {
    const image = service?.image
    if (image !== undefined) {
      const fallback = /^\$\{[A-Za-z_][A-Za-z0-9_]*:-(.*)\}$/.exec(image)
      const value = fallback ? fallback[1] : image
      const problem = imageProblem(value)
      check(problem === null, `${file}: service ${name} image ${problem ? problem : 'default is digest-pinned on GHCR'}`)
    }
    for (const [arg, value] of Object.entries(service?.build?.args ?? {})) {
      if (!/IMAGE$/.test(arg)) continue
      const fallback = /^\$\{[A-Za-z_][A-Za-z0-9_]*:-(.*)\}$/.exec(String(value))
      const problem = imageProblem(fallback ? fallback[1] : String(value))
      if (problem) fail(`${file}: service ${name} build arg ${arg} ${problem}`)
    }
  }
}

// Docker Hub hosts anywhere in build, runtime or CI files, except the exact
// allowlisted base reference.
// The check scripts name the hosts they reject.
const HUB_SCAN_EXCLUDED = new Set(['tests/exposure-check.mjs', 'tests/workflow-check.mjs'])
for (const file of scanFiles().filter(file => !HUB_SCAN_EXCLUDED.has(file))) {
  const text = read(file).split(NODE_BASE).join('')
  text.split('\n').forEach((line, index) => {
    if (HUB_HOSTS.test(line)) fail(`${file}:${index + 1}: Docker Hub reference (docker.io) outside the allowlisted base: ${line.trim()}`)
  })
}
check(/^NODE_IMAGE=(.*)$/m.exec(read('.env.example'))?.[1] === NODE_BASE, '.env.example: NODE_IMAGE is the allowlisted digest-pinned base')

// ---------------------------------------------------------------- hosts
function walk(dir, out = []) {
  for (const name of readdirSync(join(repo, dir))) {
    const path = dir === '.' ? name : `${dir}/${name}`
    if (name === '.git' || name === 'node_modules') continue
    const stat = statSync(join(repo, path))
    if (stat.isDirectory()) walk(path, out)
    else out.push(path)
  }
  return out
}
// Build, runtime and CI inputs. Documentation, the upstream changelog, the
// vendored YAML library and the plugin example are not scanned.
function scanFiles() {
  return walk('.').filter(file =>
    /^Dockerfile(\.|$)/.test(file) ||
    /^(docker-)?compose(\.[A-Za-z0-9_-]+)?\.ya?ml$/.test(file) ||
    file === '.env.example' || file === 'Makefile' ||
    /^web(\.[a-z]+)?\.cordis\.patch\.yml$/.test(file) ||
    /(^|\/)\.npmrc$/.test(file) ||
    file.startsWith('scripts/') || file.startsWith('image/') || file.startsWith('market/') ||
    file.startsWith('superagent/') || file.startsWith('.github/') ||
    (file.startsWith('tests/') && !file.startsWith('tests/lib/vendor/')) ||
    (file.startsWith('plugins/') && !file.includes('/examples/')))
}
function hostAllowed(host) {
  const bare = host.toLowerCase().replace(/:\d+$/, '')
  return HOST_ALLOWLIST.has(bare) || LOCAL_HOSTS.has(bare) || RESERVED.test(bare)
}
const URL_PATTERN = /\b(?:https?|wss?|git\+https|ssh|git):\/\/(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(:\d+)?/g
for (const file of scanFiles()) {
  const isLock = /(^|\/)(package-lock\.json|pnpm-lock\.yaml)$/.test(file)
  if (isLock) continue
  const lines = read(file).split('\n')
  lines.forEach((line, index) => {
    for (const match of line.matchAll(URL_PATTERN)) {
      const host = match[1]
      // A regular expression (http://127\.0\.0\.1) rather than a URL.
      if (line[match.index + match[0].length] === '\\') continue
      if (!/[A-Za-z]/.test(host.replace(/^\[.*\]$/, '')) && LOCAL_HOSTS.has(host)) continue
      if (/^\d+\.\d+\.\d+\.\d+$/.test(host) && host !== '127.0.0.1' && host !== '0.0.0.0') { fail(`${file}:${index + 1}: URL to a literal IP address ${host}`); continue }
      if (!hostAllowed(host)) fail(`${file}:${index + 1}: host ${host} is not on the host allowlist: ${line.trim().slice(0, 160)}`)
    }
  })
}

// Registry settings name the official registry only.
const REGISTRY_KEY = /(^|[\s"'{,;])((?:NPM_CONFIG_|npm_config_|DSHM_)?(?:[A-Za-z_]*_)?(?:registry|REGISTRY|mirror|MIRROR|proxy|PROXY)(?:_URL)?|@[a-z0-9-]+:registry|fallbackRegistries|registry)\s*[:=]\s*(?:\[\s*)?['"]?([^\s'"\],}]*)/
function registryValueAllowed(value) {
  return value === '' || /^https:\/\/registry\.npmjs\.org\/?$/.test(value) || /^file:\/\/\/opt\/deepseek-harness\//.test(value) ||
    /^\$\{?[A-Za-z_]/.test(value) || /^(true|false|null|\]|\[\]|ghcr\.io\/)/.test(value)
}
for (const file of scanFiles()) {
  if (/(^|\/)(package-lock\.json)$/.test(file) || file.endsWith('.test.cjs') || file.endsWith('.test.mjs') || file.endsWith('.test.js')) continue
  if (!/(^|\/)(\.npmrc|Dockerfile[^/]*|compose[^/]*\.ya?ml|\.env\.example|web[^/]*\.cordis\.patch\.yml|deepseek-harness-[a-z-]*entrypoint)$/.test(file)) continue
  read(file).split('\n').forEach((line, index) => {
    if (/^\s*#/.test(line)) return
    const match = REGISTRY_KEY.exec(line)
    if (!match) return
    const [, , key, value] = match
    if (/^(IMAGE_REPOSITORY|BUILDX|registry-1)/.test(key)) return
    if (!registryValueAllowed(value)) fail(`${file}:${index + 1}: ${key} must name https://registry.npmjs.org/ (found ${value})`)
  })
}

// Lockfiles resolve only from the official registry.
for (const file of walk('.').filter(file => /(^|\/)package-lock\.json$/.test(file))) {
  const lock = JSON.parse(read(file))
  let count = 0
  for (const [path, entry] of Object.entries(lock.packages ?? {})) {
    if (entry.resolved === undefined || entry.link) continue
    count++
    let host = ''
    try { host = new URL(entry.resolved).host } catch { /* reported below */ }
    if (host !== 'registry.npmjs.org') fail(`${file}: ${path} resolved from ${entry.resolved} (only registry.npmjs.org is allowed)`)
  }
  check(true, `${file}: ${count} resolved URLs checked`)
}

for (const message of passes) console.log(`ok   ${message}`)
for (const message of failures) console.error(`FAIL ${message}`)
console.log(`exposure check: ${passes.length} passed, ${failures.length} failed`)
process.exit(failures.length === 0 ? 0 : 1)
