#!/usr/bin/env node
// Static workflow policy check (offline). Workflows and composite actions are
// parsed with the vendored YAML parser, so flow-style mappings and lists
// (`- { uses: ... }`, `on: [push, ...]`) are seen exactly as GitHub sees them.
//
//   - every .github/workflows/*.yml|*.yaml file and every local action
//     (.github/actions/**/action.yml|yaml and any `uses: ./path`) is checked;
//   - forbidden triggers: pull_request_target, workflow_run;
//   - every remote `uses:` is owner/repo[/path]@<40-hex SHA>, the owner is in
//     .github/action-pins.json `owners`, and the SHA and the `# tag` comment
//     match the pin recorded there (CI re-checks each pin against the GitHub
//     API, read-only); docker:// actions are refused;
//   - permissions: top-level `{}`, every job declares its own; write scopes
//     only in release.yml publish;
//   - no secret except GITHUB_TOKEN, `docker login` only to ghcr.io, no
//     Docker Hub reference, IMAGE_REPOSITORY on ghcr.io;
//   - release.yml: manual runs only on refs/heads/main (job `if:` and a first
//     step guard), tag overwrite check fails closed, cosign --recursive,
//     SBOM/provenance checks, a read-only verify job;
//   - ci.yml: runs on pull_request and branch push, and contains the build,
//     smoke, reproducibility, egress, scan, tamper, attestation and lint steps;
//   - every downloaded tool is checksum-verified; apt packages are pinned.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs'
import { join, dirname, relative, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseYaml } from './lib/yaml.mjs'

const repo = join(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const passes = []
const check = (ok, message) => (ok ? passes : failures).push(message)
const rel = path => relative(repo, path)

const pinsFile = join(repo, '.github', 'action-pins.json')
const pinsDoc = existsSync(pinsFile) ? JSON.parse(readFileSync(pinsFile, 'utf8')) : { owners: [], pins: {} }
check(existsSync(pinsFile), '.github/action-pins.json exists')
const OWNERS = new Set(pinsDoc.owners)
const PINS = pinsDoc.pins
check(JSON.stringify([...OWNERS].sort()) === JSON.stringify(['actions', 'docker', 'sigstore']), `action owners allowlist is actions, docker, sigstore (${[...OWNERS].join(', ')})`)
for (const [action, pin] of Object.entries(PINS)) {
  check(OWNERS.has(action.split('/')[0]) && /^[0-9a-f]{40}$/.test(pin.sha) && /^v\d+\.\d+\.\d+$/.test(pin.tag), `action-pins.json: ${action} has an allowed owner, a 40-hex SHA and a release tag`)
}

const IMAGE_REPOSITORY = 'ghcr.io/cc-gkb/deepseek-harness-hardened'
const RELEASE_IF = "(github.event_name == 'push' && github.ref_type == 'tag') || (github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main')"
const NODE_BASE = 'docker.io/library/node:24-trixie@sha256:6e5d4c38403930b420404f190be8563396dca2bd156a6cb4722707b0efcf6fc1'
const DOCKER_HUB = /(?:^|[^\w.-])(?:(?:index|registry-1)\.)?docker\.io\b|hub\.docker\.com/i
const WRITE_ALLOWED = { 'release.yml:publish': ['attestations', 'id-token', 'packages'] }

const workflowsDir = join(repo, '.github', 'workflows')
const workflowFiles = existsSync(workflowsDir)
  ? readdirSync(workflowsDir).filter(name => /\.ya?ml$/.test(name)).sort().map(name => join(workflowsDir, name))
  : []
check(JSON.stringify(workflowFiles.map(rel)) === JSON.stringify(['.github/workflows/ci.yml', '.github/workflows/release.yml']),
  `workflows are exactly ci.yml and release.yml (found ${workflowFiles.map(rel).join(', ')})`)

function walk(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path) : [path]
  })
}
const actionFiles = new Set(walk(join(repo, '.github')).filter(path => /(^|\/)action\.ya?ml$/.test(path)))

function load(path) {
  const text = readFileSync(path, 'utf8')
  try {
    return { text, doc: parseYaml(text) ?? {} }
  } catch (error) {
    check(false, `${rel(path)}: YAML does not parse (${error.message.split('\n')[0]})`)
    return { text, doc: {} }
  }
}

// Every value the raw text writes after `uses:` (block or flow style), so a
// reference the parser did not reach as a step is still checked.
const rawUses = text => [...text.matchAll(/(?:^|[\s{,-])uses:\s*['"]?([^\s'",}#]+)/gm)].map(match => match[1])

function checkUses(file, text, reference, checkedLocal) {
  const where = `${rel(file)}: uses: ${reference}`
  if (reference.startsWith('docker://')) return check(false, `${where} (docker:// actions are not allowed; images run unpinned)`)
  if (reference.startsWith('./')) {
    const base = join(repo, normalize(reference))
    const target = ['action.yml', 'action.yaml'].map(name => join(base, name)).find(existsSync) ?? (existsSync(base) && /\.ya?ml$/.test(base) ? base : null)
    check(Boolean(target), `${where}: local action or workflow exists`)
    if (target && !checkedLocal.has(target)) {
      checkedLocal.add(target)
      checkFile(target, checkedLocal)
    }
    return
  }
  const match = /^([\w.-]+)\/([\w.-]+)((?:\/[\w./-]+)?)@(.+)$/.exec(reference)
  if (!match) return check(false, `${where} is not owner/repo@sha`)
  const [, owner, name, , ref] = match
  const action = `${owner}/${name}`
  check(OWNERS.has(owner), `${where}: owner ${owner} is in the allowlist`)
  check(/^[0-9a-f]{40}$/.test(ref), `${where}: pinned to a full 40-hex commit SHA`)
  const pin = PINS[action]
  check(Boolean(pin) && pin.sha === ref, `${where}: SHA matches action-pins.json (${pin ? `${pin.tag} ${pin.sha}` : 'no pin recorded'})`)
  if (pin) {
    const line = text.split('\n').find(candidate => candidate.includes(reference))
    const comment = /#\s*(v[\w.-]+)\s*$/.exec(line ?? '')?.[1]
    check(comment === pin.tag, `${where}: trailing "# ${pin.tag}" comment matches the pinned tag (found ${comment ?? 'none'})`)
  }
}

function triggerNames(on) {
  if (typeof on === 'string') return [on]
  if (Array.isArray(on)) return on.map(String)
  if (on && typeof on === 'object') return Object.keys(on)
  return []
}

function checkFile(file, checkedLocal) {
  const { text, doc } = load(file)
  const name = rel(file)
  const isAction = actionFiles.has(file) || /(^|\/)action\.ya?ml$/.test(file)
  if (!isAction) {
    const triggers = triggerNames(doc.on ?? doc.true)
    for (const forbidden of ['pull_request_target', 'workflow_run']) {
      check(!triggers.includes(forbidden), `${name}: no ${forbidden} trigger`)
    }
    check(!/\bpull_request_target\b|\bworkflow_run\b/.test(text.replace(/^\s*#.*$/gm, '')), `${name}: pull_request_target / workflow_run not mentioned outside comments`)
  }
  const steps = []
  if (isAction) {
    steps.push(...(doc.runs?.steps ?? []))
    check(['composite', 'node24', 'node20', undefined].includes(doc.runs?.using), `${name}: action type ${doc.runs?.using}`)
  }
  for (const [jobName, job] of Object.entries(doc.jobs ?? {})) {
    if (job?.uses) checkUses(file, text, job.uses, checkedLocal)
    for (const step of job?.steps ?? []) steps.push(step)
    if (!isAction) {
      const permissions = job?.permissions
      check(permissions !== undefined && typeof permissions === 'object', `${name}: job ${jobName} declares its own permissions`)
      const allowed = WRITE_ALLOWED[`${file.split('/').pop()}:${jobName}`] ?? []
      for (const [scope, level] of Object.entries(permissions ?? {})) {
        check(level === 'read' || level === 'none' || (level === 'write' && allowed.includes(scope)), `${name}: job ${jobName} permission ${scope}: ${level} is allowed`)
      }
    }
  }
  const parsedUses = steps.map(step => step?.uses).filter(Boolean)
  for (const reference of parsedUses) checkUses(file, text, reference, checkedLocal)
  for (const reference of rawUses(text)) {
    if (!parsedUses.includes(reference) && !Object.values(doc.jobs ?? {}).some(job => job?.uses === reference)) {
      check(false, `${name}: uses: ${reference} appears outside a step the parser recognised`)
      checkUses(file, text, reference, checkedLocal)
    }
  }
  for (const step of steps) {
    if (String(step?.uses ?? '').startsWith('actions/checkout@')) {
      check(step.with?.['persist-credentials'] === false, `${name}: checkout sets persist-credentials: false`)
    }
  }

  const code = text.replace(/^\s*#.*$/gm, '')
  const secrets = [...code.matchAll(/secrets\.([\w-]+)/g)].map(match => match[1]).filter(secret => secret !== 'GITHUB_TOKEN')
  check(secrets.length === 0, `${name}: no secret other than GITHUB_TOKEN (${secrets.join(', ') || 'none'})`)
  const logins = [...code.matchAll(/docker\s+login\b([^\n]*)/g)].map(match => match[1])
  check(logins.every(args => /\bghcr\.io\b/.test(args) && /GITHUB_TOKEN|github\.token/.test(code)), `${name}: docker login only to ghcr.io with GITHUB_TOKEN (${logins.map(args => `docker login${args}`).join('; ') || 'none'})`)
  check(!/login-action|setup-qemu/.test(code), `${name}: no registry login action or QEMU`)
  // The one allowlisted Docker Hub image (official node base, digest-pinned;
  // see SECURITY.md) may be named; nothing else on docker.io.
  const hub = code.split('\n').filter(line => DOCKER_HUB.test(line.split(NODE_BASE).join('')))
  check(hub.length === 0, `${name}: no Docker Hub (docker.io) reference${hub.length ? `: ${hub.map(line => line.trim()).join(' | ')}` : ''}`)
  for (const step of steps) {
    const run = String(step?.run ?? '')
    if (/curl[^\n]*(?:releases\/download|\.tar\.gz|\.tgz|\.txz)|releases\/download/.test(run)) {
      check(/sha256sum --check|sha256sum -c/.test(run), `${name}: step "${step.name ?? run.split('\n')[0]}" verifies the checksum of what it downloads`)
    }
    for (const install of run.matchAll(/apt-get install([^\n]*)/g)) {
      const packages = install[1].replace(/["']/g, '').trim().split(/[ \t]+/).filter(word => word && !word.startsWith('-'))
      check(packages.every(pkg => pkg.includes('=')), `${name}: apt-get install pins every package version (${packages.join(' ')})`)
    }
  }
  return { text, doc }
}

const checkedLocal = new Set()
const parsed = {}
for (const file of workflowFiles) parsed[file.split('/').pop()] = checkFile(file, checkedLocal)
for (const file of actionFiles) {
  if (!checkedLocal.has(file)) {
    checkedLocal.add(file)
    checkFile(file, checkedLocal)
  }
}

for (const [file, { doc }] of Object.entries(parsed)) {
  check(doc.permissions !== undefined && Object.keys(doc.permissions ?? {}).length === 0, `${file}: top-level permissions: {}`)
}

// ci.yml
{
  const { text = '', doc = {} } = parsed['ci.yml'] ?? {}
  const on = doc.on ?? {}
  check(on && typeof on === 'object' && !Array.isArray(on) && 'pull_request' in on && 'push' in on, 'ci.yml: runs on pull_request and on push')
  check(JSON.stringify(on?.push?.branches) === JSON.stringify(['**']) && on?.push?.tags === undefined, "ci.yml: push runs on every branch ('**'), not on tags")
  check(!/--push|push:\s*true|docker push|imagetools create --tag ghcr/.test(text), 'ci.yml: never pushes an image to a remote registry')
  const allSteps = Object.values(doc.jobs ?? {}).flatMap(job => job?.steps ?? [])
  const stepNames = [...allSteps.map(step => String(step?.name ?? '')), ...Object.values(doc.jobs ?? {}).map(job => String(job?.name ?? ''))]
  const runText = allSteps.map(step => String(step?.run ?? '')).join('\n')
  const required = [
    [/^Offline checks$|make check/, 'offline test suite'],
    [/Repository files are mode 100644/, 'file mode and binary check'],
    [/Placeholder base image fails the build/, 'placeholder digest fail-closed build'],
    [/allowlist against registry\.npmjs\.org/, 'online allowlist check'],
    [/Market route authentication/, 'market route authentication test'],
    [/Compose files publish only 127\.0\.0\.1:3080/, 'compose port check'],
    [/^actionlint/, 'actionlint'],
    [/^zizmor/, 'zizmor'],
    [/^shellcheck/, 'shellcheck'],
    [/Action pins resolve/, 'action pin verification'],
    [/^Build default$/, 'default image build'],
    [/Smoke default/, 'default smoke test'],
    [/Smoke market/, 'market smoke test'],
    [/Smoke superagent/, 'superagent smoke test'],
    [/Reproducible node_modules/, 'reproducibility rebuild'],
    [/Build logs name no mirror/, 'build log mirror scan'],
    [/Labels and size/, 'labels and size'],
    [/Egress capture/, 'egress capture'],
    [/trivy/i, 'trivy scan'],
    [/Tampered/, 'integrity tamper tests'],
    [/SBOM and provenance/, 'SBOM/provenance after imagetools create'],
  ]
  for (const [pattern, label] of required) {
    check(stepNames.some(stepName => pattern.test(stepName)) || (label === 'offline test suite' && /make check/.test(runText)), `ci.yml: has the ${label} step`)
  }
  for (const variant of ['Dockerfile.market', 'Dockerfile.superagent']) check(text.includes(`--file ${variant}`), `ci.yml: builds ${variant}`)
}

// release.yml
{
  const { text = '', doc = {} } = parsed['release.yml'] ?? {}
  const on = doc.on ?? {}
  check(on && typeof on === 'object' && !Array.isArray(on) && JSON.stringify(Object.keys(on).sort()) === JSON.stringify(['push', 'workflow_dispatch']), 'release.yml: triggers are push and workflow_dispatch only')
  check(JSON.stringify(on?.push?.tags) === JSON.stringify(['v*']) && on?.push?.branches === undefined, "release.yml: push runs on 'v*' tags only")
  check(doc.env?.IMAGE_REPOSITORY === IMAGE_REPOSITORY, `release.yml: IMAGE_REPOSITORY is ${IMAGE_REPOSITORY} on ghcr.io (found ${doc.env?.IMAGE_REPOSITORY})`)
  const jobs = doc.jobs ?? {}
  check(JSON.stringify(Object.keys(jobs)) === JSON.stringify(['build', 'publish', 'verify']), `release.yml: jobs are build, publish and verify (${Object.keys(jobs).join(', ')})`)
  for (const job of ['build', 'publish']) {
    check(String(jobs[job]?.if ?? '').trim() === RELEASE_IF, `release.yml: ${job} runs only for tag pushes or a manual run on refs/heads/main`)
  }
  const firstStep = String(jobs.build?.steps?.[0]?.run ?? '')
  check(/GITHUB_EVENT_NAME[^\n]*workflow_dispatch[^\n]*GITHUB_REF[^\n]*refs\/heads\/main/.test(firstStep) && /exit 1/.test(firstStep), 'release.yml: first build step refuses a manual run outside refs/heads/main')
  check(JSON.stringify(jobs.build?.permissions) === JSON.stringify({ contents: 'read' }), 'release.yml: build job has contents: read only')
  const granted = Object.entries(jobs.publish?.permissions ?? {}).map(([scope, level]) => `${scope}: ${level}`).sort()
  check(JSON.stringify(granted) === JSON.stringify(['attestations: write', 'contents: read', 'id-token: write', 'packages: write']), `release.yml: publish permissions are exactly contents read, packages/id-token/attestations write (${granted.join(', ')})`)
  const verifyWrites = Object.values(jobs.verify?.permissions ?? { x: 'write' }).filter(level => level !== 'read')
  check(verifyWrites.length === 0 && [].concat(jobs.verify?.needs).includes('publish'), 'release.yml: verify job runs after publish with read-only permissions')
  const publishRun = (jobs.publish?.steps ?? []).map(step => String(step?.run ?? '')).join('\n')
  const overwrite = (jobs.publish?.steps ?? []).map(step => String(step?.run ?? '')).find(run => /refusing to overwrite existing image tag/.test(run)) ?? ''
  check(Boolean(overwrite), 'release.yml: refuses to overwrite an existing tag')
  check(/MANIFEST_UNKNOWN/.test(overwrite) && /not found/.test(overwrite) && /cannot tell whether/.test(overwrite) && !/imagetools inspect[^\n]*>\s*\/dev\/null 2>&1;\s*then/.test(overwrite),
    'release.yml: tag overwrite check treats only a registry "not found" as absent and fails closed on any other error')
  check(/cosign sign --yes --recursive "\$\{IMAGE_REPOSITORY\}@\$\{digest\}"/.test(publishRun) && !/cosign sign (?![^\n]*--recursive)/.test(publishRun), 'release.yml: cosign signs the index recursively, by digest')
  check(/actions\/attest-build-provenance@/.test(text) && /push-to-registry: true/.test(text), 'release.yml: GitHub build-provenance attestation pushed to the registry')
  const buildText = JSON.stringify(jobs.build ?? {})
  check(/provenance: mode=max/.test(text) && /sbom: true/.test(text) && /attestation manifest/.test(buildText), 'release.yml: SBOM and provenance built and checked in each OCI layout')
  check(/linux\/amd64 linux\/arm64/.test(publishRun) && /\.SBOM|SBOM Provenance/.test(publishRun), 'release.yml: SBOM and provenance checked for both platforms after imagetools create')
  const verifyRun = (jobs.verify?.steps ?? []).map(step => String(step?.run ?? '')).join('\n')
  check(/digests\.json/.test(verifyRun) && /gh attestation verify/.test(verifyRun) && /cosign verify/.test(verifyRun) && /resolves to/.test(verifyRun), 'release.yml: verify job checks platforms, tested digests, tag resolution, attestation and signature')
  check(/trivy/.test(buildText) && /--exit-code 1/.test(buildText), 'release.yml: trivy blocks publishing on a fixable CRITICAL finding')
  check(/PUBLISH_MARKET/.test(publishRun) && /PUBLISH_SUPERAGENT/.test(publishRun), 'release.yml: market and superagent publishing is gated')
  check(!/build-push-action/.test(JSON.stringify(jobs.publish ?? {})), 'release.yml: publish job pushes only the tested OCI layouts')
}

for (const message of passes) console.log(`ok   ${message}`)
for (const message of failures) console.error(`FAIL ${message}`)
console.log(`workflow check: ${passes.length} passed, ${failures.length} failed`)
process.exit(failures.length === 0 ? 0 : 1)
