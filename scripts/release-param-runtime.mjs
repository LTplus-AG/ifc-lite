/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #13830. One stable release needs a maintainer's first publish in the
// middle. Never hand its full publish plan to the prerequisite publisher.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isMainEntry } from './lib/is-main-entry.mjs';

const item = (name, version) => ({ kind: 'publish', name: '@ifc-lite/' + name, version, access: 'public', tag: 'latest' });
export const batches = [
  [item('data', '7.3.1'), item('wasm', '17.1.0'), item('wasm-lifecycle', '0.3.1')],
  [item('geo', '0.2.2'), item('mutations', '5.1.0')],
  [item('pointcloud', '0.16.1')],
  [item('ifcx', '5.0.0')],
];
const manual = item('param-runtime', '0.2.0');
export const cohort = [...batches.flat(), manual];
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const digest = (bytes, encoding) => createHash('sha256').update(bytes).digest(encoding);
const exec = (command, args, cwd = process.cwd()) =>
  execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();

export function route(version, approval) {
  // A stale approval must never silently select an ordinary release.
  return version === '17.1.0' || approval ? 'guarded' : 'ordinary';
}

export function validatePlan(plan) {
  assert.deepEqual(plan, { version: 1, plan: plan.plan });
  assert.ok(plan.plan.every(batch => Array.isArray(batch) && batch.length > 0));
  const rows = plan.plan.flat();
  assert.equal(new Set(rows.map(row => row.name)).size, rows.length, 'duplicate release');
  for (const row of rows) {
    assert.match(row.name, /^(?:@ifc-lite\/[a-z0-9-]+|create-ifc-lite)$/);
    assert.match(row.version, /^\d+\.\d+\.\d+$/);
    assert.deepEqual(row, {
      kind: 'publish', name: row.name, version: row.version, access: 'public', tag: 'latest',
    });
  }
  const protectedRows = rows.filter(row => cohort.some(p => p.name === row.name));
  if (!protectedRows.length) return 'continue';
  const selected = plan.plan.map(batch => batch.filter(row => protectedRows.includes(row)));
  assert.deepEqual(selected.slice(0, batches.length + 1), [...batches, [manual]], 'wrong prerequisite or batch');
  assert.equal(protectedRows.length, cohort.length);
  return 'bootstrap';
}

function verifyManifest(archive, row, root) {
  const files = exec('tar', ['-tzf', archive]).split('\n');
  assert.equal(files.length, new Set(files).size);
  assert.ok(files.every(file => file.startsWith('package/') && !file.split('/').includes('..')));
  const packed = JSON.parse(exec('tar', ['-xOzf', archive, 'package/package.json']));
  assert.equal(packed.name, row.name);
  assert.equal(packed.version, row.version);
  assert.ok(!packed.private);
  assert.deepEqual(packed.publishConfig, { access: 'public' });
  assert.ok(!JSON.stringify(packed).includes('workspace:'));
  // The seven bootstrap packages also have a fixed source layout and dependency policy.
  if (!cohort.some(p => p.name === row.name)) return;
  const manifest = json(join(root, 'packages', row.name.split('/')[1], 'package.json'));
  assert.equal(manifest.name, row.name);
  assert.equal(manifest.version, row.version);
  assert.ok(!manifest.private);
  assert.deepEqual(manifest.publishConfig, { access: 'public' });
  for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
    if (!version.startsWith('workspace:')) continue;
    assert.equal(version, 'workspace:^');
    assert.ok(name.startsWith('@ifc-lite/'));
    const dep = json(join(root, 'packages', name.split('/')[1], 'package.json'));
    assert.equal(dep.name, name);
    manifest.dependencies[name] = '^' + dep.version;
  }
  assert.deepEqual(packed, manifest, 'packed manifest drift');
  const targets = value => {
    if (typeof value === 'string' && !value.includes('*')) {
      assert.ok(files.includes('package/' + value.replace(/^\.\//, '')), 'missing ' + value);
    } else if (value && typeof value === 'object') Object.values(value).forEach(targets);
  };
  targets([packed.main, packed.types, packed.exports, packed.bin]);
  if (row.name === '@ifc-lite/wasm') targets(['pkg-core/ifc-lite.js', 'pkg-core/ifc-lite_bg.wasm']);
}

export function verifyPacks(dir, root, selected = batches) {
  assert.deepEqual(readdirSync(dir).sort(), ['packages', 'publish-plan.json']);
  assert.ok(lstatSync(join(dir, 'packages')).isDirectory());
  assert.ok(lstatSync(join(dir, 'publish-plan.json')).isFile());
  const packed = json(join(dir, 'publish-plan.json'));
  const expected = [];
  const plan = selected.map(batch => batch.map(row => {
    const file = row.name.replace('@ifc-lite/', 'ifc-lite-') + '-' + row.version + '.tgz';
    expected.push(file);
    const archive = join(dir, 'packages', file);
    assert.ok(lstatSync(archive).isFile());
    const integrity = 'sha256-' + digest(readFileSync(archive), 'base64');
    verifyManifest(archive, row, root);
    return { ...row, tarball: { path: 'packages/' + file, integrity } };
  }));
  assert.deepEqual(readdirSync(join(dir, 'packages')).sort(), expected.sort());
  assert.deepEqual(packed, { version: 1, plan }, 'unexpected packed plan or bytes');
  return packed;
}

export function cleanInstall(dir, run) {
  const registry = 'https://registry.npmjs.org/';
  writeFileSync(join(dir, 'package.json'), '{"name":"bootstrap-resolution","private":true}');
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-online',
    '--registry=' + registry, ...cohort.map(row => row.name + '@' + row.version)], dir);
  run('npm', ['ls', '--all'], dir);
  const lock = json(join(dir, 'package-lock.json'));
  return cohort.map(({ name, version }) => {
    const path = 'node_modules/' + name;
    const resolved = lock.packages[path];
    assert.equal(resolved.version, version);
    assert.ok(resolved.resolved.startsWith(registry + name + '/-/'));
    assert.match(resolved.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
    const registryIntegrity = JSON.parse(run('npm', ['view', name + '@' + version, 'dist.integrity',
      '--json', '--prefer-online', '--registry=' + registry], dir));
    assert.equal(registryIntegrity, resolved.integrity, 'registry and install differ for ' + name);
    const manifest = json(join(dir, path, 'package.json'));
    assert.equal(manifest.name, name);
    assert.equal(manifest.version, version);
    return [name, version, resolved.integrity];
  });
}

function checkSource(root, env, run) {
  const sha = env.GITHUB_SHA;
  assert.equal(env.GITHUB_EVENT_NAME, 'push');
  assert.equal(env.GITHUB_REF, 'refs/heads/main');
  assert.equal(env.GITHUB_REPOSITORY, 'LTplus-AG/ifc-lite');
  assert.match(sha, /^[a-f0-9]{40}$/);
  assert.equal(json(join(root, 'package.json')).version, '17.1.0');
  assert.equal(run('git', ['rev-parse', 'HEAD']), sha);
  run('git', ['diff', '--exit-code', '--quiet', 'HEAD', '--']);
  return sha;
}

export function currentPlan(dir, run, filename) {
  const file = join(dir, filename);
  run('pnpm', ['exec', 'changeset', 'publish-plan', '--output', file]);
  return json(file);
}

// The first (unapproved) run produces only a review receipt. Its digest
// binds the fresh plan, the selected archives and, on continuation, eight npm SRIs.
export function release({ root, dir, env, run = exec, log = console.log }) {
  const sha = checkSource(root, env, run);
  const approval = env.PARAM_RUNTIME_APPROVAL || '';
  if (env.VERSION_CHANGED === 'false' && !approval) return 'noop';
  assert.equal(env.VERSION_CHANGED, 'true');
  if (approval) assert.equal(approval.split(':')[1], sha, 'approval for another source');
  const plan = currentPlan(dir, run, 'full.json');
  const phase = validatePlan(plan);
  const packs = join(dir, 'packs');
  let installed;
  if (phase === 'continue') {
    installed = cleanInstall(dir, run);
    assert.deepEqual(currentPlan(dir, run, 'fresh.json'), plan, 'plan changed during clean install');
  }
  run('pnpm', ['test:esm']);
  const selected = phase === 'bootstrap' ? batches : plan.plan;
  const subset = join(dir, 'selected.json');
  writeFileSync(subset, JSON.stringify({ version: 1, plan: selected }));
  run('pnpm', ['exec', 'changeset', 'pack', '--from-publish-plan', subset, '--out-dir', packs]);
  const evidence = verifyPacks(packs, root, selected);
  const receipt = JSON.stringify({ phase, sha, plan, evidence, installed });
  log(receipt);
  const expected = [phase, sha, digest(receipt, 'hex')].join(':');
  log('Review required for ' + expected);
  assert.equal(approval, expected, 'missing or stale release approval');
  checkSource(root, env, run);
  if (phase === 'bootstrap') {
    assert.deepEqual(verifyPacks(packs, root), evidence);
    run('pnpm', ['exec', 'changeset', 'publish', '--from-pack-dir', packs, '--no-git-tag']);
  } else {
    writeFileSync(join(dir, 'receipt.json'), receipt);
  }
  return phase;
}

// Called at the npm write boundary, before either registry step in release-all.
// The last registry read can veto the write but can never add a package to it.
export function npmPublishArgs({ root, env, run = exec }) {
  const dir = env.PARAM_RUNTIME_DIR;
  const approval = env.PARAM_RUNTIME_APPROVAL;
  if (!dir && route(json(join(root, 'package.json')).version, approval) === 'ordinary') return ['release:npm'];
  assert.ok(dir && approval, 'missing approved continuation');
  const sha = checkSource(root, env, run);
  const receipt = readFileSync(join(dir, 'receipt.json'), 'utf8');
  assert.equal(approval, ['continue', sha, digest(receipt, 'hex')].join(':'), 'stale continuation');
  const { phase, sha: reviewed, plan, evidence } = JSON.parse(receipt);
  assert.equal(reviewed, sha);
  assert.equal(phase, 'continue');
  assert.equal(validatePlan(plan), phase);
  assert.deepEqual(currentPlan(dir, run, 'before-write.json'), plan, 'registry plan changed after approval');
  const packs = join(dir, 'packs');
  assert.deepEqual(verifyPacks(packs, root, plan.plan), evidence);
  return ['exec', 'changeset', 'publish', '--from-pack-dir', packs, '--no-git-tag'];
}

if (isMainEntry(import.meta.url)) {
  const env = process.env;
  const mode = route(json('package.json').version, env.PARAM_RUNTIME_APPROVAL);
  const output = value => appendFileSync(env.GITHUB_OUTPUT, 'mode=' + value + '\n');
  if (mode === 'ordinary') output(mode);
  else {
    const dir = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), 'param-release-'));
    let retained = false;
    try {
      const phase = release({ root: process.cwd(), dir, env });
      if (phase === 'continue') {
        appendFileSync(env.GITHUB_OUTPUT, 'dir=' + dir + '\n');
        retained = true;
      }
      output(phase);
    } finally {
      if (!retained) rmSync(dir, { recursive: true, force: true });
    }
  }
}
