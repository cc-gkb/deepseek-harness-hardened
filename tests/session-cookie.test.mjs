#!/usr/bin/env node
// The DSH browser session cookie must be HttpOnly and SameSite=Strict (Lax
// would also be accepted). The market's GET routes accept an authenticated
// session without an Origin header; that is only safe when the browser never
// attaches the cookie to a cross-site request and page scripts cannot read it.
//
// Usage: node tests/session-cookie.test.mjs <DSH node_modules root>
//   e.g. /usr/local/lib/node_modules/@deepseek-ai/dsh (in the image build)
// or DSH_DIR=<dir>. Without either the test is skipped (exit 0).
//
// Checks, on the installed @deepseek-ai/dsh-client-connection:
//   1. sessionCookie() exists; evaluated on its own it returns a cookie with
//      HttpOnly and SameSite=Strict|Lax (not None), with and without Secure;
//   2. every set-cookie header that module writes is built by sessionCookie();
//   3. no other @deepseek-ai package writes a set-cookie header of its own
//      (the web server only copies headers through).
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = process.argv[2] || process.env.DSH_DIR
if (!root) {
  console.log('# session cookie: skipped (no DSH directory given)')
  process.exit(0)
}

let failures = 0
let passes = 0
const check = (ok, message) => {
  if (ok) {
    passes += 1
    console.log(`ok ${passes + failures} - ${message}`)
  } else {
    failures += 1
    console.log(`not ok ${passes + failures} - ${message}`)
  }
}

const scopes = [join(root, 'node_modules', '@deepseek-ai'), join(root, '@deepseek-ai'), join(root, '..'), root].filter(dir => existsSync(join(dir, 'dsh-client-connection')))
check(scopes.length > 0, `found @deepseek-ai/dsh-client-connection under ${root}`)
if (scopes.length === 0) process.exit(1)
const scope = scopes[0]
const connection = join(scope, 'dsh-client-connection', 'lib', 'index.js')
const source = readFileSync(connection, 'utf8')

// 1. Evaluate sessionCookie() in isolation.
const definition = /function sessionCookie\(([^)]*)\) \{\n([\s\S]*?)\n\}/.exec(source)
check(Boolean(definition), 'sessionCookie() is defined in dsh-client-connection')
if (definition) {
  // eslint-disable-next-line no-new-func
  const sessionCookie = new Function(...definition[1].split(',').map(name => name.trim()), definition[2])
  for (const secure of [false, true]) {
    const cookie = sessionCookie('dsh_x', 'value', Date.now() + 1000, 1, secure)
    const attributes = cookie.split(';').slice(1).map(part => part.trim().toLowerCase())
    const sameSite = attributes.find(part => part.startsWith('samesite='))
    check(attributes.includes('httponly'), `cookie (secure=${secure}) is HttpOnly: ${cookie}`)
    check(sameSite === 'samesite=strict' || sameSite === 'samesite=lax', `cookie (secure=${secure}) is SameSite=Strict or Lax (${sameSite})`)
    check(sameSite === 'samesite=strict', `cookie (secure=${secure}) is SameSite=Strict`)
  }
}

// 2. Every set-cookie header in that module comes from sessionCookie().
const writes = [...source.matchAll(/["']set-cookie["']\s*:\s*([^\n]*)/gi)].map(match => match[1].trim())
check(writes.length > 0 && writes.every(value => value.startsWith('sessionCookie(')), `dsh-client-connection writes set-cookie only via sessionCookie() (${writes.length} places)`)

// 3. No other @deepseek-ai package writes its own set-cookie header (their
//    own code; third-party dependencies nested below them are not scanned).
const others = []
const walk = dir => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      if (!['src', 'test', 'tests', 'node_modules'].includes(name)) walk(full)
    } else if (/\.(c|m)?js$/.test(name) && full !== connection) {
      const text = readFileSync(full, 'utf8')
      if (/["']set-cookie["']\s*:\s*(?!cookies\b)|setHeader\(\s*["']set-cookie["']|append\(\s*["']set-cookie["']/i.test(text)) others.push(full.slice(scope.length + 1))
    }
  }
}
for (const name of readdirSync(scope)) {
  if (name !== 'dsh-client-connection') walk(join(scope, name))
}
check(others.length === 0, `no other @deepseek-ai package sets a cookie (${others.join(', ') || 'none'})`)

console.log(`# session cookie: ${passes} checks passed, ${failures} failed`)
process.exit(failures === 0 ? 0 : 1)
