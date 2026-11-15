#!/usr/bin/env node
// Every /dsh-market/* route of the patched dshmarket must refuse a request
// that DSH's session check rejects (401/403), must fail closed (503) when the
// check is unavailable, must refuse a state-changing request without a
// matching Origin (403), and the disabled routes must answer 410.
//
// Usage: node tests/market-routes-auth.test.mjs <patched dshmarket dir>
// (DSHMARKET_DIR is used when no argument is given). Handlers of live routes
// are never reached: every request below is refused by the wrapper first.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'

const dir = process.argv[2] ?? process.env.DSHMARKET_DIR
if (!dir) {
  console.log('# skip market route auth test: no patched dshmarket directory given')
  process.exit(0)
}
const disabled = [
  '/dsh-market/build-env', '/dsh-market/restore', '/dsh-market/restore-snapshot',
  '/dsh-market/webdav', '/dsh-market/gist', '/dsh-market/github-proxy', '/dsh-market/region',
]

// Outside the image the DSH host packages that dshmarket expects as peers are
// absent; the settings schema library is replaced by an inert stub so the
// route module can load. Inside the image the real package is used.
const schemaStub = 'const any = new Proxy(function () {}, { get: (_t, key) => key === Symbol.toPrimitive ? () => \'\' : any, apply: () => any, construct: () => any }); export default any;'
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (specifier === '@deepseek-ai/schemastery' && error?.code === 'ERR_MODULE_NOT_FOUND') {
        return { url: 'data:text/javascript,' + encodeURIComponent(schemaStub), shortCircuit: true }
      }
      throw error
    }
  },
})

const home = mkdtempSync(join(tmpdir(), 'dsh-market-auth-'))
process.env.DSH_HOME = home
process.env.HOME = home
const { mountMarketRoutes } = await import(pathToFileURL(join(resolve(dir), 'lib', 'routes.js')).href)

function mount(connection) {
  const routes = []
  const host = {
    get: name => (name === 'connection' ? connection : undefined),
    webServer: { host: '127.0.0.1', port: 3080, register: route => { routes.push(route); return () => {} } },
    loader: { entries: () => [] },
    logger: { warn() {}, info() {}, debug() {} },
    effect() {},
  }
  const commands = {
    runPlugin: async () => { throw new Error('not reached') },
    probePnpm: async () => ({ ok: false }),
    provisionPnpm: async () => { throw new Error('not reached') },
    cancelActive: () => false,
  }
  const dispose = mountMarketRoutes(host, { profile: 'web', allowRestart: false, region: 'global' }, commands)
  return { routes, dispose }
}

async function call(route, method, headers) {
  const request = { method, url: route.path, headers: { host: '127.0.0.1:3080', ...headers } }
  request[Symbol.asyncIterator] = async function* () {}
  const response = {
    statusCode: 200, body: '',
    writeHead(status) { this.statusCode = status; return this },
    setHeader() {}, end(chunk) { this.body += chunk ?? '' },
  }
  await route.handler(request, response)
  return response.statusCode
}

let checks = 0
const ok = message => { checks++; console.log(`ok ${checks} - ${message}`) }
const origin = { origin: 'http://127.0.0.1:3080' }
try {
  for (const [label, connection, expected] of [
    ['no session', { requestRejection: () => 401 }, 401],
    ['wrong authority', { requestRejection: () => 403 }, 403],
    ['connection service missing', undefined, 503],
    ['session check without requestRejection', {}, 503],
    ['session check throws', { requestRejection: () => { throw new Error('boom') } }, 503],
  ]) {
    const { routes, dispose } = mount(connection)
    const paths = routes.map(route => route.path)
    assert.equal(routes.length, 46, `expected 46 registered routes, got ${routes.length}`)
    assert.equal(new Set(paths).size, paths.length, 'duplicate route path')
    for (const path of disabled) assert.ok(paths.includes(path), `disabled route ${path} must still answer`)
    assert.ok(paths.every(path => path.startsWith('/dsh-market')), 'route outside /dsh-market')
    for (const route of routes) {
      for (const method of ['GET', 'POST', 'DELETE']) {
        const status = await call(route, method, origin)
        assert.equal(status, expected, `${label}: ${method} ${route.path} answered ${status}`)
      }
    }
    dispose?.()
    ok(`${label}: all ${routes.length} routes answer ${expected}`)
  }

  const { routes, dispose } = mount({ requestRejection: () => undefined })
  for (const route of routes) {
    for (const headers of [{}, { origin: '' }, { origin: 'http://evil.example' }, { origin: 'null' }]) {
      const status = await call(route, 'POST', headers)
      assert.equal(status, 403, `authenticated POST ${route.path} with ${JSON.stringify(headers)} answered ${status}`)
    }
  }
  ok('authenticated state-changing requests without a matching Origin answer 403')
  for (const route of routes.filter(route => disabled.includes(route.path))) {
    assert.equal(await call(route, 'POST', origin), 410, `${route.path} must answer 410`)
    assert.equal(await call(route, 'GET', {}), 410, `${route.path} must answer 410`)
  }
  ok('disabled routes answer 410 when authenticated')
  dispose?.()

  const { sameOrigin } = await import(pathToFileURL(join(resolve(dir), 'lib', 'http.js')).href)
  assert.equal(sameOrigin({ headers: { host: '127.0.0.1:3080' } }), false, 'sameOrigin must refuse a missing Origin')
  assert.equal(sameOrigin({ headers: { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' } }), true)
  ok('sameOrigin refuses a request without Origin')

  const regions = await import(pathToFileURL(join(resolve(dir), 'lib', 'regions.js')).href)
  const env = { DSHM_NPM_MIRROR: 'https://mirror.invalid/npm', DSHM_GITHUB_PROXY: 'https://proxy.invalid' }
  assert.deepEqual(regions.REGIONS, ['global'])
  assert.equal(regions.asRegion('china'), null)
  for (const region of ['global', 'china']) {
    const routes = regions.routesFor(region, env)
    assert.equal(routes.npmRegistry, 'https://registry.npmjs.org')
    assert.equal(routes.githubProxy, null)
    assert.deepEqual(routes.githubRoutes, { git: [null], raw: [null], avatar: [null] })
  }
  regions.setCustomGithubProxy('https://proxy.invalid')
  assert.deepEqual(regions.githubRoutesFor('raw', 'china', env), [null])
  assert.equal(regions.throughProxy('https://proxy.invalid', 'https://github.com/x'), 'https://github.com/x')
  ok('mirror and GitHub proxy settings and variables have no effect')
} finally {
  rmSync(home, { recursive: true, force: true })
}

// The market UI renders no control that calls a removed route.
{
  const client = readFileSync(join(resolve(dir), 'client', 'client.js'), 'utf8')
  const hidden = {
    'region setting': /ccgkbHiddenRow\(t\("setRegion"\),/,
    'GitHub proxy setting': /ccgkbHiddenRow\(t\("setGithubProxy"\),/,
    'build-environment editor': /ccgkbHiddenRow\("div", \{ className: \w+\.setConfirm \}, \(0, react\.createElement\)\("div", \{ className: \w+\.setLabel \}, t\("setBuildEnv"\)\)/,
    'backup import button': /ccgkbHiddenRow\(_deepseek_ai_dsh_client_ui_primitives\.Button, \{[^}]*\}\),\s*disabled: backupBusy,\s*onClick: \(\) => fileInputRef\.current\?\.click\(\),/,
    'backup import file input': /ccgkbHiddenRow\("input", \{\s*ref: fileInputRef,/,
    'start restore button': /ccgkbHiddenRow\(_deepseek_ai_dsh_client_ui_primitives\.Button, \{[^}]*onClick: \(\) => setRestoreConfirmOpen\(true\),/,
    'WebDAV card': /ccgkbHiddenRow\("section", \{\s*className: \w+\.backupCard,\s*children: \[\s*\/\* @__PURE__ \*\/ \(0, react_jsx_runtime\.jsx\)\("h3", \{ children: t\("webdav"\) \}\)/,
    'Gist card': /ccgkbHiddenRow\("section", \{\s*className: \w+\.backupCard,\s*children: \[\s*\/\* @__PURE__ \*\/ \(0, react_jsx_runtime\.jsx\)\("h3", \{ children: t\("gist"\) \}\)/,
    'snapshot restore button': /ccgkbHiddenRow\(_deepseek_ai_dsh_client_ui_primitives\.Button, \{[^}]*onClick: \(\) => setConfirmId\(snap\.id\),/,
  }
  const missing = Object.entries(hidden).filter(([, pattern]) => !pattern.test(client)).map(([name]) => name)
  assert.deepEqual(missing, [], `market UI still renders: ${missing.join(', ')}`)
  assert.match(client, /const ccgkbHiddenRow = \(\) => null;/)
  ok('the market UI hides every control that calls a removed route')
}
console.log(`# market route auth: ${checks} checks passed`)
