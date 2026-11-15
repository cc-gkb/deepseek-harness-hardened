#!/usr/bin/env node
// Build-time patch for @deepseek-ai/dsh-plugin-manager@0.2.2-rc.3 (MIT).
//
// No remote plugin-detail reads, no fallback mirror:
//  1. An official bundle that is offered but not installed has its detail page
//     (README, images) read from public npm file CDNs. Return "no document"
//     instead, so opening such a page makes no remote request.
//  2. The default npm fallback registry list names a third-party mirror.
//     Default it to an empty list; web.cordis.patch.yml also sets it to [].
//  3. Point the now-unused mirror constant at the official registry so the
//     mirror host no longer appears in the shipped file.
//
// Every replacement must match exactly once or the build fails, so a DSH
// upgrade that moves this code cannot silently drop the patch.
import { readFileSync, writeFileSync } from 'node:fs'

const file = process.argv[2]
if (!file) {
  console.error('usage: dsh-plugin-manager-no-remote-detail.mjs <path/to/dsh-plugin-manager/lib/index.js>')
  process.exit(2)
}

let source = readFileSync(file, 'utf8')

const edits = [
  {
    what: 'remote detail read for uninstalled bundles',
    find: /(\tconst sources = npmFileSourceOrder\(options\.npmFileSources, preferred\);\n\treturn npmFiles\()/g,
    replace: '\treturn void 0; // cc-gkb hardened: no remote detail reads\n$1',
  },
  {
    what: 'fallback registry default',
    find: /fallbackRegistries: z\.array\(z\.string\(\)\.pattern\(REGISTRY_URL\)\)\.default\(\[NPMMIRROR_REGISTRY\]\)/g,
    replace: 'fallbackRegistries: z.array(z.string().pattern(REGISTRY_URL)).default([])',
  },
  {
    what: 'mirror registry constant',
    find: /const NPMMIRROR_REGISTRY = "https:\/\/[^"]+";/g,
    replace: 'const NPMMIRROR_REGISTRY = "https://registry.npmjs.org/";',
  },
]

for (const edit of edits) {
  const matches = source.match(edit.find)
  if (!matches || matches.length !== 1) {
    console.error(`patch anchor for "${edit.what}" matched ${matches ? matches.length : 0} times (expected 1) in ${file}`)
    process.exit(1)
  }
  source = source.replace(edit.find, edit.replace)
}

writeFileSync(file, source)
console.log(`patched ${file}: ${edits.map(e => e.what).join('; ')}`)
