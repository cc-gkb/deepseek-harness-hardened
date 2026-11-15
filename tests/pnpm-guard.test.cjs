'use strict';
// Unit tests for scripts/dsh-pnpm-allowlist-guard.
// Offline: registry lookups are replaced by a fixture function.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parse, splitSpec, check, allowUnpinned } = require('../scripts/dsh-pnpm-allowlist-guard');

const guardPath = path.join(__dirname, '..', 'scripts', 'dsh-pnpm-allowlist-guard');
const allowlistPath = path.join(__dirname, '..', 'market', 'plugin-allowlist.lock.json');
const allowlist = require(allowlistPath);
const pinned = allowlist.find(entry => entry.name === 'dshmarket');
const goodRegistry = async (name, version) => (name === pinned.name && version === pinned.version ? pinned.integrity : 'sha512-other');
const tamperedRegistry = async () => 'sha512-' + 'A'.repeat(86) + '==';
const offlineRegistry = async () => { throw new Error('network disabled in tests'); };
const scratch = mkdtempSync(path.join(tmpdir(), 'pnpm-guard-'));
const emptyProject = path.join(scratch, 'empty');
require('node:fs').mkdirSync(emptyProject);
const run = (args, registryIntegrity = goodRegistry, extra = {}) =>
  check({ ...parse(args), invokedAs: 'pnpm', ...extra }, { allowlistPath, registryIntegrity, cwd: extra.cwd || emptyProject });
const project = (name, manifest) => {
  const dir = path.join(scratch, name);
  require('node:fs').mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  return dir;
};
test.after(() => rmSync(scratch, { recursive: true, force: true }));

test('splitSpec handles plain, scoped and npm: specs', () => {
  assert.deepEqual(splitSpec('dshmarket@1.66.9'), { name: 'dshmarket', version: '1.66.9' });
  assert.deepEqual(splitSpec('@scope/pkg@2.0.0'), { name: '@scope/pkg', version: '2.0.0' });
  assert.deepEqual(splitSpec('npm:dshmarket@1.66.9'), { name: 'dshmarket', version: '1.66.9' });
  assert.deepEqual(splitSpec('@scope/pkg'), { name: '@scope/pkg', version: null });
});

test('parse separates options, values and positionals', () => {
  const parsed = parse(['--dir', '/x', 'add', '--registry=https://registry.npmjs.org/', 'a@1.0.0']);
  assert.equal(parsed.command, 'add');
  assert.deepEqual(parsed.positionals, ['a@1.0.0']);
  assert.deepEqual(parsed.registries, ['https://registry.npmjs.org/']);
  assert.equal(parsed.dir, '/x');
  assert.deepEqual(parse(['add', '--registry', 'https://evil.example/', 'a@1.0.0']).registries, ['https://evil.example/']);
});

test('allows the pinned allowlisted version when the registry integrity matches', async () => {
  assert.equal(await run(['add', `${pinned.name}@${pinned.version}`]), null);
  assert.equal(await run(['--dir', '/tmp/p', 'add', '--save-exact', `npm:${pinned.name}@${pinned.version}`]), null);
});

test('accepts the arguments DSH, dshmarket and the store repair tool pass', async () => {
  const spec = `${pinned.name}@${pinned.version}`;
  assert.equal(await run(['add', spec, '--save-exact', '--registry=https://registry.npmjs.org/']), null);
  assert.equal(await run(['add', '--force', '--config.minimum-release-age=0', spec]), null);
  assert.equal(await run(['add', '--config.auto-install-peers=false', '--config.fetchTimeout=600000', spec]), null);
  assert.equal(await run(['add', '--ignore-scripts', 'link:/opt/dsh-superagent']), null);
  assert.equal(await run(['--no-frozen-lockfile', '--config.minimum-release-age=0', 'install']), null);
  assert.equal(await run(['install', '--force', '--store-dir', '/home/node/.dsh/pnpm-store', '--ignore-scripts', '--no-frozen-lockfile']), null);
  assert.equal(await run(['--store-dir', '/home/node/.dsh/pnpm-store', 'store', 'path']), null);
  assert.equal(await run(['view', spec, 'name', 'version', '--json', '--config.fetch-retries=0']), null);
  assert.equal(await run(['config', 'get', 'registry']), null);
  assert.equal(await run(['remove', 'dshmarket', '--config.registry=https://registry.npmjs.org/']), null);
  assert.equal(await run(['--version']), null);
});

test('refuses packages that are not allowlisted', async () => {
  assert.match(await run(['add', 'left-pad@1.3.0']), /not in the plugin allowlist/);
});

test('refuses unpinned or different versions of an allowlisted package', async () => {
  assert.match(await run(['add', pinned.name]), /not pinned/);
  assert.match(await run(['add', `${pinned.name}@^${pinned.version}`]), /not pinned/);
  assert.match(await run(['add', `${pinned.name}@latest`]), /not pinned/);
});

test('refuses when the registry integrity differs from the allowlist (tampered)', async () => {
  assert.match(await run(['add', `${pinned.name}@${pinned.version}`], tamperedRegistry), /does not match the allowlist/);
});

test('fails closed when the registry cannot be reached', async () => {
  assert.match(await run(['add', `${pinned.name}@${pinned.version}`], offlineRegistry), /cannot verify/);
});

test('refuses non-official registries', async () => {
  const spec = `${pinned.name}@${pinned.version}`;
  assert.match(await run(['add', '--registry=https://mirror.invalid/', spec]), /non-official registry/);
  assert.match(await run(['add', '--@scope:registry=https://evil.example/', spec]), /non-official registry/);
  assert.match(await run(['add', '--config.registry=https://evil.example/', spec]), /non-official registry/);
  assert.match(await run(['--registry', 'https://evil.example/', 'install']), /non-official registry/);
});

test('refuses link:, file: and git specs other than the baked local package', async () => {
  assert.match(await run(['add', 'link:/opt/anything']), /not in the plugin allowlist/);
  assert.match(await run(['add', 'link:/opt/dsh-superagent/../evil']), /not in the plugin allowlist/);
  assert.match(await run(['add', 'file:/tmp/x.tgz']), /not in the plugin allowlist/);
  assert.match(await run(['add', 'github:someone/plugin']), /not in the plugin allowlist/);
});

test('refuses unknown options that could shift the command word', async () => {
  assert.match(await run(['--cache-dir', '/tmp/x', 'add', 'evil']), /unsupported option --cache-dir/);
  assert.match(await run(['--filter', 'x', 'add', 'evil']), /unsupported option --filter/);
  assert.match(await run(['--config', 'x', 'add', 'evil']), /unsupported option --config/);
  assert.match(await run(['add', '--global', `${pinned.name}@${pinned.version}`]), /unsupported option --global/);
  assert.match(await run(['add', '-g', `${pinned.name}@${pinned.version}`]), /unsupported option -g/);
  assert.match(await run(['add', '--config.ignore-scripts=false', `${pinned.name}@${pinned.version}`]), /unsupported option/);
  assert.match(await run(['add', '--store-dir', '/tmp/evil-store', `${pinned.name}@${pinned.version}`]), /store directory/);
  assert.match(await run(['--dir']), /needs a value/);
});

test('refuses dlx, create, exec, env, setup, self-update and pnpx', async () => {
  for (const command of ['dlx', 'create', 'exec', 'x', 'env', 'setup', 'self-update', 'install-test', 'it', 'import']) {
    assert.match(await run([command, 'cowsay']), new RegExp(`refusing "pnpm ${command}"`));
  }
  assert.match(await run(['--silent', 'dlx', 'cowsay']), /refusing "pnpm dlx"/);
  assert.match(await run(['cowsay'], goodRegistry, { invokedAs: 'pnpx' }), /refusing pnpx/);
  assert.match(await run(['--version'], goodRegistry, { invokedAs: 'pnpx' }), /refusing pnpx/);
});

test('bare install checks every dependency the project manifest names', async () => {
  assert.equal(await run(['install']), null, 'no package.json: nothing to install');
  const good = project('good', { dependencies: { [pinned.name]: pinned.version, 'dsh-superagent': 'link:/opt/dsh-superagent' } });
  assert.equal(await run(['install'], goodRegistry, { cwd: good }), null);
  assert.equal(await run(['install', '--frozen-lockfile'], goodRegistry, { cwd: good }), null);
  assert.equal(await run(['--dir', good, 'install'], goodRegistry, { cwd: emptyProject }), null);
  const evil = project('evil', { dependencies: { [pinned.name]: pinned.version, 'left-pad': '1.3.0' } });
  assert.match(await run(['install'], goodRegistry, { cwd: evil }), /left-pad@1.3.0 is not in the plugin allowlist/);
  assert.match(await run(['i'], goodRegistry, { cwd: evil }), /not in the plugin allowlist/);
  assert.match(await run(['--dir', evil, 'install'], goodRegistry, { cwd: emptyProject }), /not in the plugin allowlist/);
  const ranged = project('ranged', { dependencies: { [pinned.name]: `^${pinned.version}` } });
  assert.match(await run(['install'], goodRegistry, { cwd: ranged }), /not pinned/);
  const dev = project('dev', { devDependencies: { 'left-pad': '1.3.0' } });
  assert.match(await run(['install'], goodRegistry, { cwd: dev }), /not in the plugin allowlist/);
  const git = project('git', { optionalDependencies: { x: 'github:someone/plugin' } });
  assert.match(await run(['install'], goodRegistry, { cwd: git }), /not in the plugin allowlist/);
  const tarball = project('tarball', { dependencies: { x: 'https://evil.example/x.tgz' } });
  assert.match(await run(['install'], goodRegistry, { cwd: tarball }), /not in the plugin allowlist/);
  const broken = project('broken', '{ not json');
  assert.match(await run(['install'], goodRegistry, { cwd: broken }), /refusing a bare install/);
  assert.match(await run(['install'], tamperedRegistry, { cwd: good }), /does not match the allowlist/);
});

test('update without names is refused', async () => {
  assert.match(await run(['update']), /without explicit pinned packages/);
  assert.match(await run(['up']), /without explicit pinned packages/);
});

test('DSH_MARKET_ALLOW_UNPINNED is read only from PID 1, not the caller', () => {
  const environ = path.join(scratch, 'environ');
  writeFileSync(environ, 'PATH=/usr/bin\0DSH_MARKET_ALLOW_UNPINNED=1\0');
  assert.equal(allowUnpinned(environ), true);
  writeFileSync(environ, 'PATH=/usr/bin\0DSH_MARKET_ALLOW_UNPINNED=0\0');
  assert.equal(allowUnpinned(environ), false);
  writeFileSync(environ, 'X_DSH_MARKET_ALLOW_UNPINNED=1\0');
  assert.equal(allowUnpinned(environ), false);
  assert.equal(allowUnpinned(path.join(scratch, 'missing')), false);
  // The caller's own environment has no effect.
  const result = spawnSync(process.execPath, [guardPath, 'add', 'left-pad@1.3.0'], {
    env: { ...process.env, DSH_MARKET_ALLOW_UNPINNED: '1' }, encoding: 'utf8', cwd: emptyProject,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /pnpm guard: /);
});
