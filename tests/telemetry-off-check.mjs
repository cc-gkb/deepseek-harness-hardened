#!/usr/bin/env node
// Telemetry-off check.
//
//   node tests/telemetry-off-check.mjs                 # static repository check (offline)
//   dsh ... --dump-config | node tests/telemetry-off-check.mjs --dump-config -
//                                                      # composed config from a built image (CI smoke)
//
// The static check works on effective values, not on text matches:
//  - Cordis patch rows are read as YAML; for every row id the LAST row wins,
//    as it does when DSH applies the patch.
//  - The container environment is computed per variant: Dockerfile ENV/ARG
//    in build order (last assignment per stage wins, comments ignored, the
//    market and superagent images inherit the environment of the image they
//    are built FROM), then the Compose `environment` (list or map form, the
//    overlay files merged over compose.yaml), then the `export`/`unset`
//    statements the entrypoints run before DSH starts.
//  - Every variable whose name looks like a telemetry, analytics or tracking
//    switch must be one this check knows, with the expected value.
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rowsOf, lastRow as lastTextRow } from './lib/config-rows.mjs'
import { parseYaml } from './lib/yaml.mjs'
import { stageEnvironments, substitute } from './lib/dockerfile.mjs'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = relative => readFileSync(join(repo, relative), 'utf8')
const failures = []
const passes = []
const check = (ok, message) => (ok ? passes : failures).push(message)

// Rows that must be disabled. The first group exists in the official web
// composition; the second belongs to optional bundles that are not loaded by
// default and only needs to be disabled when present.
const ALWAYS = [
  'session-telemetry-otel', 'otel',
  'desktop-product-telemetry', 'product-analytics',
  'message-feedback', 'ui-message-feedback', 'command-feedback',
]
const IF_PRESENT = [
  'creation-recommendations', 'client-ui-creation-recommendations',
  'plugin-recommendations', 'client-ui-plugin-recommendations',
  'liveshare-share-host',
]
const OFFICIAL_REGISTRY = /^https:\/\/registry\.npmjs\.org\/?$/
const DISCARD = 'http://127.0.0.1:9/disabled'

// Expected effective values. `null` means the variable must be absent.
const EXPECTED_ALL = {
  DSH_TELEMETRY_DISABLED: '1',
  DSH_TELEMETRY_OTLP_URL: DISCARD,
  DSH_PRODUCT_ANALYTICS_OTLP_URL: DISCARD,
  NPM_CONFIG_REGISTRY: 'https://registry.npmjs.org/',
  npm_config_update_notifier: 'false',
}
const EXPECTED_MARKET = {
  npm_config_registry: 'https://registry.npmjs.org/',
  DSHM_REGISTRY_URL: 'file:///opt/deepseek-harness/market/catalog.json',
  DSHM_UPDATES_ORIGIN: 'file:///opt/deepseek-harness/market/updates.json',
  DSHM_NPM_MIRROR: null,
  DSHM_GITHUB_PROXY: null,
}
const EXPECTED_SUPERAGENT = {
  GH_TELEMETRY: '0',
  GH_NO_UPDATE_NOTIFIER: '1',
  GH_NO_EXTENSION_UPDATE_NOTIFIER: '1',
  GH_PROMPT_DISABLED: '1',
}
// Names that look like a telemetry, analytics or tracking switch.
const TELEMETRY_NAME = /TELEMETRY|ANALYTICS|OTLP|OTEL|METRIC|TRACKING|TRACE|SENTRY|FEEDBACK|DO_NOT_TRACK|UPDATE_NOTIFIER|CRASH|REPORTING/i

// ------------------------------------------------------------ patch rows
// Rows in application order: top-level `- id:` items and the items of
// `- insert:` lists.
function patchRows(text, label) {
  let doc
  try {
    doc = parseYaml(text, label)
  } catch (error) {
    check(false, `${label}: not valid YAML: ${error.message}`)
    return []
  }
  const rows = []
  for (const item of Array.isArray(doc) ? doc : []) {
    if (item && Array.isArray(item.insert)) rows.push(...item.insert.filter(row => row && row.id !== undefined))
    else if (item && item.id !== undefined) rows.push(item)
  }
  return rows
}
const lastRow = (rows, id) => rows.filter(row => row.id === id).at(-1)

function checkPatch(label, text, { market }) {
  const rows = patchRows(text, label)
  for (const id of [...ALWAYS, ...IF_PRESENT]) {
    const row = lastRow(rows, id)
    check(row !== undefined && row.disabled === true, `${label}: ${id} disabled: true (last row for this id)`)
  }
  const manager = lastRow(rows, 'plugin-manager')
  const config = manager?.config ?? {}
  check(manager !== undefined && Array.isArray(config.fallbackRegistries) && config.fallbackRegistries.length === 0,
    `${label}: last plugin-manager row has fallbackRegistries: [] (found ${JSON.stringify(config.fallbackRegistries)})`)
  check(typeof config.registry === 'string' && OFFICIAL_REGISTRY.test(config.registry),
    `${label}: last plugin-manager row registry is https://registry.npmjs.org/ (found ${JSON.stringify(config.registry)})`)
  if (market) {
    check(config.pnpmCommand === '/usr/local/bin/pnpm', `${label}: last plugin-manager row pnpmCommand is the allowlist guard /usr/local/bin/pnpm (found ${JSON.stringify(config.pnpmCommand)})`)
    check(lastRow(rows, 'dsh-market')?.config?.region === 'global', `${label}: dsh-market region is global`)
  }
  const probe = lastRow(rows, 'ui-plugin-manager')
  check(probe?.config?.registryProbeEnabled === false, `${label}: ui-plugin-manager registryProbeEnabled: false (last row; it pings a third-party mirror)`)
  for (const row of rows) {
    const text = JSON.stringify(row)
    check(!/deepseeksvc\.com/i.test(text), `${label}: row ${row.id} names no telemetry collector`)
  }
}

// ------------------------------------------------------------ environment
function dockerEnvironment(file, baseEnv) {
  const list = stageEnvironments(read(file), stage => (/^\$\{?BASE_IMAGE\}?$/.test(stage.raw) ? baseEnv : {}))
  return list.at(-1).env
}

function composeEnvironment(files) {
  const env = {}
  for (const file of files) {
    let doc
    try {
      doc = parseYaml(read(file), file)
    } catch (error) {
      check(false, `${file}: not valid YAML: ${error.message}`)
      continue
    }
    const environment = doc?.services?.['deepseek-harness']?.environment
    if (environment === undefined || environment === null) continue
    const entries = Array.isArray(environment)
      ? environment.map(item => { const text = String(item); const at = text.indexOf('='); return at === -1 ? [text, undefined] : [text.slice(0, at), text.slice(at + 1)] })
      : Object.entries(environment).map(([key, value]) => [key, value === null ? undefined : String(value)])
    for (const [key, value] of entries) {
      // Compose interpolation: the default applies when the variable is unset.
      env[key] = value === undefined ? undefined : value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*):?-([^}]*)\}/g, (_m, _name, fallback) => fallback)
      const raw = value ?? ''
      if (/[A-Za-z0-9_]/.test(key)) composeRaw.push({ file, key, raw })
    }
  }
  return env
}
const composeRaw = []

// The entrypoints' export/unset statements, in order. Statements inside
// if/case/function bodies are conditional: they are not applied, but any
// assignment of a watched variable anywhere must still have the expected
// value (checked separately).
function entrypointStatements(file) {
  const statements = []
  let depth = 0
  for (const rawLine of read(file).split('\n')) {
    const line = rawLine.replace(/(^|\s)#.*$/, '').trim()
    if (line === '') continue
    if (/^(if|case|while|for|until)\b/.test(line) || /\(\)\s*\{\s*$/.test(line) || /^\{\s*$/.test(line)) depth++
    const conditional = depth > 0
    if (/^(fi|esac|done|\})\b/.test(line) || /^\}$/.test(line)) depth = Math.max(0, depth - 1)
    let match
    if ((match = /^export\s+([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line))) statements.push({ kind: 'set', name: match[1], value: unquote(match[2]), conditional, file })
    else if ((match = /^unset\s+(.+)$/.exec(line))) for (const name of match[1].split(/\s+/)) statements.push({ kind: 'unset', name, conditional, file })
    else if ((match = /^([A-Z][A-Z0-9_]*)=(\S*)$/.exec(line))) statements.push({ kind: 'set', name: match[1], value: unquote(match[2]), conditional, file, plain: true })
  }
  return statements
}
function unquote(value) {
  const trimmed = value.trim()
  if (/^".*"$/.test(trimmed)) return trimmed.slice(1, -1)
  if (/^'.*'$/.test(trimmed)) return trimmed.slice(1, -1)
  return trimmed
}
function runEntrypoints(files, env) {
  const result = { ...env }
  for (const file of files) {
    for (const statement of entrypointStatements(file)) {
      if (statement.kind === 'unset' && !statement.conditional) delete result[statement.name]
      if (statement.kind === 'set') {
        const value = substitute(statement.value, result)
        if (!statement.conditional && (!statement.plain || statement.name in result)) result[statement.name] = value
        // A conditional or plain assignment of a watched variable must not
        // change it to anything but its expected value.
        watchedAssignments.push({ ...statement, value })
      }
    }
  }
  return result
}
const watchedAssignments = []

function checkEnvironment(label, env, expected) {
  for (const [name, value] of Object.entries(expected)) {
    if (value === null) check(!(name in env) || env[name] === '', `${label}: ${name} is not set (found ${JSON.stringify(env[name])})`)
    else check(env[name] === value, `${label}: effective ${name}=${value} (found ${JSON.stringify(env[name])})`)
  }
  for (const [name, value] of Object.entries(env)) {
    if (TELEMETRY_NAME.test(name) && !(name in expected)) check(false, `${label}: unexpected telemetry/analytics variable ${name}=${JSON.stringify(value)}`)
    if (/deepseeksvc\.com/i.test(String(value))) check(false, `${label}: ${name} points at a telemetry collector (deepseeksvc): ${value}`)
  }
}

const args = process.argv.slice(2)
if (args[0] === '--dump-config') {
  const text = readFileSync(args[1] === '-' || args[1] === undefined ? 0 : args[1], 'utf8')
  const rows = rowsOf(text)
  for (const id of [...ALWAYS, ...IF_PRESENT]) {
    const row = lastTextRow(rows, id)
    if (row === undefined && IF_PRESENT.includes(id)) { check(true, `dump-config: ${id} not loaded`); continue }
    check(row !== undefined && row.disabled === 'true', `dump-config: ${id} disabled: true`)
  }
  const manager = lastTextRow(rows, 'plugin-manager')
  check(manager !== undefined && /fallbackRegistries: \[\]/.test(manager.body), 'dump-config: last plugin-manager row has fallbackRegistries: []')
  check(manager !== undefined && /registry: '?https:\/\/registry\.npmjs\.org\/'?/.test(manager.body), 'dump-config: last plugin-manager row registry is registry.npmjs.org')
} else {
  checkPatch('web.cordis.patch.yml', read('web.cordis.patch.yml'), { market: false })
  checkPatch('web.market.cordis.patch.yml', read('web.market.cordis.patch.yml'), { market: true })

  const dockerfile = read('Dockerfile')
  check(/dsh-plugin-manager-no-remote-detail\.mjs\s*\\\n\s*\/opt\/dsh-install\/node_modules\/@deepseek-ai\/dsh\/node_modules\/@deepseek-ai\/dsh-plugin-manager\/lib\/index\.js/.test(dockerfile), 'Dockerfile: plugin-detail patch is applied to the installed plugin manager')
  check(/COPY --chmod=0644 web\.cordis\.patch\.yml \/opt\/deepseek-harness\/web\.cordis\.patch\.yml/.test(dockerfile) && !/--chown=node[^\n]*web\.cordis\.patch\.yml/.test(dockerfile), 'Dockerfile: privacy patch is root-owned and read-only (COPY --chmod=0644, no --chown)')
  check(/COPY --chmod=0644 web\.market\.cordis\.patch\.yml /.test(read('Dockerfile.market')) && !/--chown=node[^\n]*cordis\.patch\.yml/.test(read('Dockerfile.market')), 'Dockerfile.market: privacy patch is root-owned and read-only')

  const defaultImage = dockerEnvironment('Dockerfile', {})
  const marketImage = dockerEnvironment('Dockerfile.market', defaultImage)
  const superagentImage = dockerEnvironment('Dockerfile.superagent', marketImage)
  // Stages that run npm/pnpm at build time use the official registry.
  for (const file of ['Dockerfile', 'Dockerfile.market', 'Dockerfile.superagent']) {
    for (const stage of stageEnvironments(read(file))) {
      for (const [name, value] of Object.entries(stage.env)) {
        if (/^(NPM_CONFIG_|npm_config_)registry$/.test(name)) check(OFFICIAL_REGISTRY.test(value), `${file}: stage ${stage.name ?? '(final)'} effective ${name} is the official registry (found ${value})`)
        if (TELEMETRY_NAME.test(name) && !(name in { ...EXPECTED_ALL, ...EXPECTED_SUPERAGENT })) check(false, `${file}: stage ${stage.name ?? '(final)'} sets unexpected telemetry/analytics variable ${name}=${value}`)
      }
    }
  }
  checkEnvironment('Dockerfile (image ENV)', defaultImage, EXPECTED_ALL)
  checkEnvironment('Dockerfile.superagent (image ENV)', superagentImage, { ...EXPECTED_ALL, ...EXPECTED_SUPERAGENT, DSHM_REGISTRY_URL: EXPECTED_MARKET.DSHM_REGISTRY_URL, DSHM_UPDATES_ORIGIN: EXPECTED_MARKET.DSHM_UPDATES_ORIGIN, DSHM_NPM_MIRROR: null, DSHM_GITHUB_PROXY: null })

  const defaultEntry = ['scripts/deepseek-harness-entrypoint']
  const marketEntry = ['scripts/deepseek-harness-market-entrypoint', ...defaultEntry]
  const variants = [
    ['default container', defaultImage, ['compose.yaml'], defaultEntry, EXPECTED_ALL],
    ['market container', marketImage, ['compose.yaml', 'compose.market.yaml'], marketEntry, { ...EXPECTED_ALL, ...EXPECTED_MARKET }],
    ['superagent container', superagentImage, ['compose.yaml', 'compose.superagent.yaml'], marketEntry, { ...EXPECTED_ALL, ...EXPECTED_MARKET, ...EXPECTED_SUPERAGENT }],
  ]
  for (const [label, imageEnv, composeFiles, entrypoints, expected] of variants) {
    const compose = composeEnvironment(composeFiles)
    const container = { ...imageEnv }
    for (const [key, value] of Object.entries(compose)) if (value !== undefined) container[key] = value
    const effective = runEntrypoints(entrypoints, container)
    checkEnvironment(label, effective, expected)
  }
  // Compose may only set a watched variable to its expected value.
  const allExpected = { ...EXPECTED_ALL, ...EXPECTED_MARKET, ...EXPECTED_SUPERAGENT }
  for (const { file, key, raw } of composeRaw) {
    const value = raw.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*):?-([^}]*)\}/g, (_m, _n, fallback) => fallback)
    if (key in allExpected && allExpected[key] !== null) check(value === allExpected[key], `${file}: ${key} must be ${allExpected[key]} (found ${raw})`)
    else if (key in allExpected) check(false, `${file}: ${key} must not be set`)
    else if (TELEMETRY_NAME.test(key)) check(false, `${file}: unexpected telemetry/analytics variable ${key}: ${raw}`)
  }
  check(composeRaw.some(({ file, key, raw }) => file === 'compose.yaml' && key === 'DSH_TELEMETRY_DISABLED' && raw === '1'), 'compose.yaml: DSH_TELEMETRY_DISABLED "1"')
  for (const statement of watchedAssignments) {
    const expected = allExpected[statement.name]
    if (expected === undefined) {
      if (TELEMETRY_NAME.test(statement.name)) check(false, `${statement.file}: unexpected telemetry/analytics variable ${statement.name}=${statement.value}`)
      continue
    }
    check(expected !== null && (statement.value === expected), `${statement.file}: ${statement.name} is only ever set to ${expected} (found ${statement.name}=${statement.value})`)
  }

  const superagent = read('Dockerfile.superagent')
  check(!/GH_TOKEN=/.test(superagent), 'Dockerfile.superagent: no GH_TOKEN baked in')

  const entrypoint = read('scripts/deepseek-harness-entrypoint')
  check(/rm -f -- "\$\{DSH_HOME\}\/\.anonymous-user-id"/.test(entrypoint), 'entrypoint: resets the anonymous id on every start')
  check(/DSH_PROFILE=desktop is not supported/.test(entrypoint), 'entrypoint: refuses the desktop profile')
  const chromium = read('scripts/chromium-docker')
  for (const flag of ['--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-domain-reliability', '--no-pings', '--disable-breakpad', '--metrics-recording-only']) {
    check(chromium.includes(flag), `chromium-docker: ${flag}`)
  }
  check(/--headless=new/.test(entrypoint) && /--remote-debugging-address=127\.0\.0\.1/.test(entrypoint), 'entrypoint: Chromium is headless with CDP on loopback')
}

for (const message of passes) console.log(`ok   ${message}`)
for (const message of failures) console.error(`FAIL ${message}`)
console.log(`telemetry-off check: ${passes.length} passed, ${failures.length} failed`)
process.exit(failures.length === 0 ? 0 : 1)
