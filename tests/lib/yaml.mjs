// YAML loading for the repository checks.
//
// js-yaml 4.1.0 (MIT, https://github.com/nodeca/js-yaml) is vendored as its
// published ES module build (dist/js-yaml.mjs from the registry tarball with
// integrity sha512-wpxZs9NoxZaJESJGIZTyDEaYpl0FKSA+FB9aJiyemKhMwkxQg63h4T1KJgUGHpTqPDNRcmmYLugrRjJlBtWvRA==)
// so the offline checks need no npm install. The file hash is verified
// before use.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const VENDORED = new URL('./vendor/js-yaml-4.1.0.mjs', import.meta.url)
const VENDORED_SHA256 = '16f210b939b359b6ec8dde581eb62c157185711dc7b719b33779c43db5c31a91'
const actual = createHash('sha256').update(readFileSync(VENDORED)).digest('hex')
if (actual !== VENDORED_SHA256) throw new Error(`tests/lib/vendor/js-yaml-4.1.0.mjs has sha256 ${actual}, expected ${VENDORED_SHA256}`)
const yaml = await import(VENDORED.href)

// Cordis patches use `!!js <expression>`; keep the expression text.
const jsType = new yaml.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: value => ({ js: value }) })
const schema = yaml.DEFAULT_SCHEMA.extend([jsType])

export function parseYaml(text, filename = 'input') {
  return yaml.load(text, { schema, filename })
}
