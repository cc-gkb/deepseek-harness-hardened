#!/usr/bin/env node
// Build-time patch for dshmarket@1.66.9 (MIT, dsh-market/dsh-market).
//
//  1. lib/regions.js and lib/region-probe.js are replaced (after checking the
//     upstream file hashes) by single-route versions: official npm registry
//     and direct GitHub only. The alternative region, its mirror and GitHub
//     prefix-proxy routes, the region probe, DSHM_NPM_MIRROR, DSHM_GITHUB_PROXY
//     and the saved custom GitHub prefix are gone.
//  2. lib/routes.js: every /dsh-market/* route is registered through a
//     wrapper that requires DSH's own session authentication
//     (connection.requestRejection, the check DSH applies to its Web API) and
//     fails closed with 503 when that check is unavailable. State-changing
//     requests also need an Origin header that matches Host. The build-env,
//     restore, restore-snapshot, webdav, gist, github-proxy and region routes
//     are removed and answer 410 (after authentication). A build environment
//     saved by an earlier version is ignored.
//  3. lib/http.js: sameOrigin() refuses a request without an Origin header.
//  4. lib/net.js: marketFetch() learns file: URLs, so DSHM_REGISTRY_URL and
//     DSHM_UPDATES_ORIGIN can point at the catalog baked into the image.
//  5. lib/changelog.js: with a file: update-notes origin, skip the npm
//     package lookup that would otherwise run first.
//  6. client/client.js: the client knows only the global region, and the
//     controls that call removed routes are not rendered: the region,
//     GitHub-proxy and build-environment settings, the backup import and
//     "start restore" buttons, the WebDAV and Gist cards and the snapshot
//     "restore" button. (Backup download, snapshot create/delete stay.)
// The TypeScript sources under src/ are not used at runtime and are removed
// by the Dockerfile after this patch, together with a scan that fails the
// build if any mirror or proxy host remains in the installed package.
//
// Every edit must match exactly the expected number of times, and replaced
// files must have the expected upstream hash, or the build fails.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DISABLED_ROUTES = [
  '/dsh-market/build-env',
  '/dsh-market/restore',
  '/dsh-market/restore-snapshot',
  '/dsh-market/webdav',
  '/dsh-market/gist',
  '/dsh-market/github-proxy',
  '/dsh-market/region',
]
export const ROUTE_COUNT = 46

const here = dirname(fileURLToPath(import.meta.url))
const die = message => { console.error(`dshmarket patch: ${message}`); process.exit(1) }
const sha256 = data => createHash('sha256').update(data).digest('hex')

const replacements = {
  'lib/regions.js': '66bc3ff31bb29094547b9082fc98b7bf8b9ce88555269a73ab70f7d1e2c29e12',
  'lib/region-probe.js': '8517df03c5c38c49ebe8bd6e8aebef2148a8b4fe81c0c26bb0a4e18e5ade3ba9',
}

// Index just past the balanced call whose "(" is the first one at or after
// `start`. Skips strings, template literals (with nested expressions),
// comments and regular-expression literals.
function endOfCall(source, start) {
  let i = source.indexOf('(', start)
  let previous = ''
  const regexAllowed = () => previous === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(previous)
  const skipString = (j, quote) => {
    for (j++; source[j] !== quote; j++) {
      if (source[j] === '\\') j++
      if (j >= source.length) die('unterminated string')
    }
    return j
  }
  const skipTemplate = j => {
    for (j++; j < source.length; j++) {
      if (source[j] === '\\') { j++; continue }
      if (source[j] === '`') return j
      if (source[j] === '$' && source[j + 1] === '{') j = scan(j + 1, true)
    }
    die('unterminated template literal')
  }
  // Scan from an opening bracket at j to its match; returns its index.
  function scan(j, _inTemplate) {
    let depth = 0
    for (; j < source.length; j++) {
      const c = source[j]
      const n = source[j + 1]
      if (c === '/' && n === '/') { j = source.indexOf('\n', j); if (j === -1) die('unterminated comment'); continue }
      if (c === '/' && n === '*') { j = source.indexOf('*/', j + 2) + 1; if (j === 0) die('unterminated comment'); continue }
      if (c === "'" || c === '"') { j = skipString(j, c); previous = 'a'; continue }
      if (c === '`') { j = skipTemplate(j); previous = 'a'; continue }
      if (c === '/' && regexAllowed()) {
        let inClass = false
        for (j++; j < source.length; j++) {
          if (source[j] === '\\') { j++; continue }
          if (source[j] === '[') inClass = true
          else if (source[j] === ']') inClass = false
          else if (source[j] === '/' && !inClass) break
        }
        previous = 'a'; continue
      }
      if (c === '(' || c === '{' || c === '[') depth++
      else if (c === ')' || c === '}' || c === ']') {
        depth--
        if (depth === 0) return j
      }
      if (!/\s/.test(c)) previous = /[A-Za-z0-9_$)\]}]/.test(c) ? 'a' : c
    }
    die('unbalanced brackets')
  }
  return scan(i, false) + 1
}

const AUTH_HELPERS = `
// cc-gkb hardened: every /dsh-market/* route requires DSH's own session
// authentication and fails closed when that check is unavailable.
const CCGKB_DISABLED_ROUTES = ${JSON.stringify(DISABLED_ROUTES)};
function ccgkbRejection(host, request) {
    let connection;
    try {
        connection = typeof host.get === 'function' ? host.get('connection') : host.connection;
    }
    catch {
        connection = undefined;
    }
    if (!connection || typeof connection.requestRejection !== 'function')
        return 503;
    let rejection;
    try {
        rejection = connection.requestRejection(request);
    }
    catch {
        return 503;
    }
    if (rejection === undefined)
        return undefined;
    return rejection === 403 ? 403 : 401;
}
function ccgkbOriginRejected(request) {
    const method = (request.method ?? 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD')
        return false;
    const origin = request.headers.origin;
    if (typeof origin !== 'string' || origin === '')
        return true;
    try {
        return new URL(origin).host !== request.headers.host;
    }
    catch {
        return true;
    }
}
function ccgkbRefuse(response, status, error) {
    response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    response.end(JSON.stringify({ error }));
}
function ccgkbRegister(host, route) {
    const handler = route.handler;
    return host.webServer.register({
        ...route,
        handler: async (request, response) => {
            const status = ccgkbRejection(host, request);
            if (status !== undefined) {
                ccgkbRefuse(response, status, status === 503 ? 'DSH authentication unavailable' : 'DSH authentication required');
                return;
            }
            if (ccgkbOriginRejected(request)) {
                ccgkbRefuse(response, 403, 'same-origin request with an Origin header required');
                return;
            }
            return handler(request, response);
        },
    });
}
function ccgkbDisabledRoutes(host) {
    return CCGKB_DISABLED_ROUTES.map(path => ccgkbRegister(host, {
        kind: 'exact',
        path,
        handler: async (_request, response) => {
            ccgkbRefuse(response, 410, 'this route is disabled in the hardened image');
        },
    }));
}
`

function count(source, find) {
  const flags = find.flags.includes('g') ? find.flags : find.flags + 'g'
  return (source.match(new RegExp(find.source, flags)) || []).length
}
function exactlyOnce(source, find, replace, what, file) {
  const n = count(source, find)
  if (n !== 1) die(`anchor for "${what}" matched ${n} times (expected 1) in ${file}`)
  return source.replace(find, replace)
}

export function patchRoutes(source, file = 'lib/routes.js') {
  // Count before the helpers (which contain one registration) are inserted.
  const registrations = count(source, /host\.webServer\.register\(/)
  if (registrations !== ROUTE_COUNT) die(`expected ${ROUTE_COUNT} route registrations in ${file}, found ${registrations}`)
  source = source.replace(/host\.webServer\.register\(/g, 'ccgkbRegister(host, ')
  source = exactlyOnce(source, /^import \{ resolveRegion \} from '\.\/region-probe\.js';\n/m,
    match => match + AUTH_HELPERS, 'route authentication helpers', file)
  for (const path of DISABLED_ROUTES) {
    const marker = `path: '${path}',`
    const at = source.indexOf(marker)
    if (at === -1 || source.indexOf(marker, at + 1) !== -1) die(`route ${path} must be registered exactly once in ${file}`)
    const start = source.lastIndexOf('ccgkbRegister(host, ', at)
    const end = endOfCall(source, start)
    const block = source.slice(start, end)
    if (count(block, /path: '/) !== 1 || !block.includes(marker)) die(`could not isolate the ${path} route in ${file}`)
    if (source[end] !== ',') die(`unexpected text after the ${path} route in ${file}`)
    source = source.slice(0, start) + `/* cc-gkb hardened: ${path} removed */` + source.slice(end + 1)
  }
  source = exactlyOnce(source, /\n {4}\];\n {4}return \(\) => \{\n {8}disposed = true;\n {8}setBuildEnvSource\(previousBuildEnvSource\);/,
    match => '\n        ...ccgkbDisabledRoutes(host),' + match, 'disabled-route stubs', file)
  source = exactlyOnce(source, /\n {4}if \(marketState\.buildEnv !== undefined\)\n {8}config\.buildEnv = marketState\.buildEnv;/,
    '\n    // cc-gkb hardened: a build environment saved by the market UI is ignored.', 'saved build environment', file)
  // 39 wrapped upstream routes, one call in ccgkbDisabledRoutes, one definition.
  const wrapped = count(source, /ccgkbRegister\(host, /)
  if (wrapped !== ROUTE_COUNT - DISABLED_ROUTES.length + 2) die(`unexpected number of route registrations after the patch: ${wrapped}`)
  if (count(source, /webServer\.register\(/) !== 1) die('an unwrapped route registration remains')
  return source
}

const edits = {
  'lib/routes.js': patchRoutes,
  'lib/http.js': (source, file) => exactlyOnce(source,
    /\n {4}if \(origin === undefined\)\n {8}return true;\n/,
    "\n    // cc-gkb hardened: a request without an Origin header is refused.\n    if (origin === undefined || origin === '')\n        return false;\n",
    'sameOrigin without Origin', file),
  'lib/net.js': (source, file) => exactlyOnce(source,
    /^export async function marketFetch\(url, init\) \{\n/m,
    "import { readFileSync as ccgkbReadFileSync } from 'node:fs';\n" +
    'export async function marketFetch(url, init) {\n' +
    '    // cc-gkb hardened: catalog and update notes baked into the image.\n' +
    "    if (typeof url === 'string' && url.startsWith('file:')) {\n" +
    "        return new Response(ccgkbReadFileSync(new URL(url)), { status: 200, headers: { 'content-type': 'application/json' } });\n" +
    '    }\n',
    'file: URL support in marketFetch', file),
  'lib/changelog.js': (source, file) => exactlyOnce(source,
    /for \(const attemptFn of \[attempt, attemptOrigin\]\)/,
    "for (const attemptFn of (ORIGIN_UPDATES.startsWith('file:') ? [attemptOrigin] : [attempt, attemptOrigin]))",
    'skip npm lookup for a local update-notes origin', file),
  'client/client.js': (source, file) => {
    source = exactlyOnce(source, /const REGIONS = \["global", "china"\];/,
      'const REGIONS = ["global"]; const ccgkbHiddenRow = () => null; // cc-gkb hardened', 'client region list', file)
    source = exactlyOnce(source, /row\(t\("setRegion"\),/, 'ccgkbHiddenRow(t("setRegion"),', 'region settings row', file)
    source = exactlyOnce(source, /row\(t\("setGithubProxy"\),/, 'ccgkbHiddenRow(t("setGithubProxy"),', 'GitHub proxy settings row', file)
    // Elements whose controls call a removed route: replace the element
    // factory with ccgkbHiddenRow (returns null), keeping the arguments.
    const hide = [
      ['build-environment editor (/dsh-market/build-env)',
        /\(0, react\.createElement\)(\("div", \{ className: (Market_module_css_default)\.setConfirm \}, \(0, react\.createElement\)\("div", \{ className: \2\.setLabel \}, t\("setBuildEnv"\)\))/],
      ['backup import button (/dsh-market/restore)',
        /\(0, react_jsx_runtime\.jsx\)(\(_deepseek_ai_dsh_client_ui_primitives\.Button, \{\s*variant: "outline",\s*size: "sm",\s*icon: \/\* @__PURE__ \*\/ \(0, react_jsx_runtime\.jsx\)\(IconFolderOpen16, \{ size: 14 \}\),\s*disabled: backupBusy,\s*onClick: \(\) => fileInputRef\.current\?\.click\(\),)/],
      ['backup import file input (/dsh-market/restore)',
        /\(0, react_jsx_runtime\.jsx\)(\("input", \{\s*ref: fileInputRef,)/],
      ['start restore button (/dsh-market/restore)',
        /\(0, react_jsx_runtime\.jsx\)(\(_deepseek_ai_dsh_client_ui_primitives\.Button, \{\s*variant: "primary",\s*size: "sm",\s*disabled: backupBusy,\s*onClick: \(\) => setRestoreConfirmOpen\(true\),)/],
      ['WebDAV card (/dsh-market/webdav)',
        /\(0, react_jsx_runtime\.jsxs\)(\("section", \{\s*className: Market_module_css_default\.backupCard,\s*children: \[\s*\/\* @__PURE__ \*\/ \(0, react_jsx_runtime\.jsx\)\("h3", \{ children: t\("webdav"\) \}\),)/],
      ['Gist card (/dsh-market/gist)',
        /\(0, react_jsx_runtime\.jsxs\)(\("section", \{\s*className: Market_module_css_default\.backupCard,\s*children: \[\s*\/\* @__PURE__ \*\/ \(0, react_jsx_runtime\.jsx\)\("h3", \{ children: t\("gist"\) \}\),)/],
      ['snapshot restore button (/dsh-market/restore-snapshot)',
        /\(0, react_jsx_runtime\.jsx\)(\(_deepseek_ai_dsh_client_ui_primitives\.Button, \{\s*variant: "outline",\s*size: "sm",\s*disabled: busy !== null,\s*onClick: \(\) => setConfirmId\(snap\.id\),)/],
    ]
    for (const [what, find] of hide) source = exactlyOnce(source, find, 'ccgkbHiddenRow$1', what, file)
    return source
  },
}

export function hardenDshmarket(root) {
  for (const [relative, expected] of Object.entries(replacements)) {
    const file = join(root, relative)
    const actual = sha256(readFileSync(file))
    if (actual !== expected) die(`${relative} has sha256 ${actual}, expected the reviewed upstream ${expected}`)
    writeFileSync(file, readFileSync(join(here, 'dshmarket', relative.slice('lib/'.length))))
    console.log(`replaced ${relative}`)
  }
  for (const [relative, edit] of Object.entries(edits)) {
    const file = join(root, relative)
    writeFileSync(file, edit(readFileSync(file, 'utf8'), file))
    console.log(`patched ${relative}`)
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const root = process.argv[2]
  if (!root) {
    console.error('usage: dshmarket-hardening.mjs <path/to/dshmarket>')
    process.exit(2)
  }
  hardenDshmarket(root)
}
