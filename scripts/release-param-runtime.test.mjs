/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { release, route, validatePlan } from './release-param-runtime.mjs';

const row = (pkg, version) => ({ kind: 'publish', name: '@ifc-lite/' + pkg, version, tag: 'latest', access: 'public' });
const first = [
  [row('data', '7.3.1'), row('wasm', '17.1.0'), row('wasm-lifecycle', '0.3.1')],
  [row('geo', '0.2.2'), row('mutations', '5.1.0')],
  [row('pointcloud', '0.16.1')],
  [row('ifcx', '5.0.0')],
];
const manual = row('param-runtime', '0.2.0');
const others = [row('tiles3d', '0.2.1')];
const full = { version: 1, plan: [[...others, ...first[0]], ...first.slice(1), [manual]] };
const source = '4'.repeat(40);
const write = (file, data) => writeFileSync(file, JSON.stringify(data));
const read = file => JSON.parse(readFileSync(file, 'utf8'));

// GNU tar rejects trailing garbage before the integrity check, while bsdtar
// accepts it. Change the payload but keep a valid archive and manifest.
function replacePayload(root, pkg, archive) {
  write(join(root, pkg, 'package', 'index.js'), 'changed after packing');
  execFileSync('tar', ['-czf', archive, '-C', join(root, pkg), 'package']);
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'param-runtime-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(join(root, 'package.json'), { version: '17.1.0' });
  const dir = mkdtempSync(join(root, 'run-'));
  const env = { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/main', GITHUB_SHA: source,
    GITHUB_REPOSITORY: 'LTplus-AG/ifc-lite', VERSION_CHANGED: 'true' };
  const writes = [];
  const state = { plan: structuredClone(full), head: source, root, dir, env, writes };
  for (const { name, version } of [...first.flat(), ...others]) {
    const path = join(root, 'packages', name.split('/')[1]);
    mkdirSync(path, { recursive: true });
    write(join(path, 'package.json'), { name, version, publishConfig: { access: 'public' }, main: './index.js' });
  }

  // Build real archives. No registry clients or release commands run in these tests.
  function pack(input, out) {
    const plan = read(input);
    mkdirSync(join(out, 'packages'), { recursive: true });
    for (const row of plan.plan.flat()) {
      const pkg = row.name.split('/')[1];
      const folder = join(root, pkg, 'package');
      mkdirSync(join(folder, 'pkg-core'), { recursive: true });
      const manifest = read(join(root, 'packages', pkg, 'package.json'));
      if (state.badManifest === pkg) manifest.dependencies = { unwanted: '1.0.0' };
      write(join(folder, 'package.json'), manifest);
      for (const f of ['index.js', 'pkg-core/ifc-lite.js', 'pkg-core/ifc-lite_bg.wasm']) write(join(folder, f), 'content');
      const path = 'packages/ifc-lite-' + pkg + '-' + row.version + '.tgz';
      const archive = join(out, path);
      execFileSync('tar', ['-czf', archive, '-C', join(root, pkg), 'package']);
      const integrity = 'sha256-' + createHash('sha256').update(readFileSync(archive)).digest('base64');
      row.tarball = { path, integrity };
      if (state.corrupt === pkg) replacePayload(root, pkg, archive);
    }
    if (state.extra) write(join(out, 'packages', 'other.tgz'), 'other');
    if (state.extraBatch) plan.plan.push([manual]);
    write(join(out, 'publish-plan.json'), plan);
  }

  function run(tool, args, cwd) {
    if (tool === 'git' && args[0] === 'rev-parse') return state.head;
    if (tool === 'git' && args[0] === 'diff') return;
    if (tool === 'pnpm' && args[0] === 'test:esm') return;
    if (tool === 'pnpm' && args[2] === 'publish-plan') {
      assert.equal(env.VERSION_CHANGED, 'true');
      return write(args.at(-1), state.plan);
    }
    if (tool === 'pnpm' && args[2] === 'pack') {
      if (!state.reuse) pack(args[4], args[6]);
      return;
    }
    if (tool === 'pnpm' && args[2] === 'publish') {
      writes.push({ args, plan: read(join(args[4], 'publish-plan.json')) });
      return;
    }
    if (tool === 'npm' && args[0] === 'install') {
      const packages = {};
      for (const { name, version } of [...first.flat(), manual]) {
        const path = 'node_modules/' + name;
        mkdirSync(join(cwd, path), { recursive: true });
        write(join(cwd, path, 'package.json'), { name, version });
        packages[path] = { version, resolved: 'https://registry.npmjs.org/' + name + '/-/file.tgz',
          integrity: 'sha512-' + Buffer.alloc(64, state.changed && name === manual.name ? 1 : 0).toString('base64') };
      }
      return write(join(cwd, 'package-lock.json'), { packages });
    }
    if (tool === 'npm' && args[0] === 'view') {
      if (state.wrongRegistry) return JSON.stringify('wrong');
      const name = args[1].slice(0, args[1].lastIndexOf('@'));
      return JSON.stringify(read(join(cwd, 'package-lock.json')).packages['node_modules/' + name].integrity);
    }
    if (tool === 'npm' && args[0] === 'ls') {
      if (state.broken) throw new Error('unresolved');
      return;
    }
    assert.fail('unexpected command ' + tool + ' ' + args.join(' '));
  }
  const log = line => {
    if (line.startsWith('Review required for ')) state.receipt = line.split(' ').at(-1);
  };
  state.execute = () => release({ root, dir, env, run, log });
  state.approve = () => {
    assert.throws(state.execute, /missing or stale/);
    assert.equal(writes.length, 0);
    env.PARAM_RUNTIME_APPROVAL = state.receipt;
    state.reuse = true;
  };
  return state;
}

// Exercise the real release-all entry point, including its spawned arguments.
// The isolated PATH supplies only local command doubles and system tar.
function writer(s, registryPlan, rejection) {
  const { root, dir } = s;
  mkdirSync(join(root, 'scripts/lib'), { recursive: true });
  for (const file of ['release-all', 'release-param-runtime', 'lib/is-main-entry', 'lib/npm-publish-result']) {
    copyFileSync('scripts/' + file + '.mjs', join(root, 'scripts', file + '.mjs'));
  }
  write(join(root, 'registry.json'), registryPlan);
  writeFileSync(join(root, 'commands'), '');
  writeFileSync(join(root, 'git'), '#!/bin/sh\nif [ "$1" = rev-parse ]; then echo "$GITHUB_SHA"; fi\n', { mode: 0o755 });
  writeFileSync(join(root, 'pnpm'), `#!/bin/sh
if [ "$3" = publish-plan ]; then
  /bin/cp registry.json "$5"
  exit $?
fi
echo "$*" >> commands
if [ "$3" = publish ]; then
  # Model withdrawal of param-runtime after the last read. Only packed
  # publication remains bounded when the registry changes at this point.
  /bin/cp withdrawn.json registry.json
  /bin/cp "$5/publish-plan.json" written.json
fi
`, { mode: 0o755 });
  write(join(root, 'withdrawn.json'), { version: 1, plan: [others, [manual]] });
  const invoke = () => execFileSync(process.execPath, ['scripts/release-all.mjs'], {
    cwd: root, stdio: 'pipe', env: { ...s.env, PARAM_RUNTIME_DIR: dir, PATH: root + ':/usr/bin:/bin' },
  });
  if (rejection) assert.throws(invoke, rejection);
  else invoke();
  return readFileSync(join(root, 'commands'), 'utf8').trim().split('\n').filter(Boolean);
}

test('#13830 restricts the full plan to exactly three ordered batches and stops before batch four', t => {
  const s = fixture(t);
  s.approve();
  assert.equal(s.execute(), 'bootstrap');
  assert.equal(s.writes.length, 1);
  const [{ args, plan }] = s.writes;
  assert.deepEqual(args, ['exec', 'changeset', 'publish', '--from-pack-dir', join(s.dir, 'packs'), '--no-git-tag']);
  assert.deepEqual(plan.plan.map(batch => batch.map(({ tarball: _tarball, ...pkg }) => pkg)), first);
});

test('source and plan drift are fatal before writes', t => {
  const s = fixture(t);
  s.approve();
  s.head = 'a'.repeat(40);
  assert.throws(s.execute);
  s.head = source;
  s.plan.plan[0][0].version = '0.2.2';
  assert.throws(s.execute, /stale/);
  assert.deepEqual(s.writes, []);
  for (const mutate of [p => p[0].pop(), p => p[0].push(manual), p => p[1].reverse(),
    p => { p[1][0].version = '9.9.9'; }, p => { p[2][0].tag = 'next'; }, p => p.pop()]) {
    const changed = structuredClone(full);
    mutate(changed.plan);
    assert.throws(() => validatePlan(changed));
  }
});

for (const [key, value, reason] of [
  ['corrupt', 'ifcx', /packed plan or bytes/], ['badManifest', 'ifcx', /manifest drift/],
  ['extra', true, /other.tgz/], ['extraBatch', true, /packed plan or bytes/],
]) {
  test('refuses ' + key + ' even at the last package before any write', t => {
    const s = fixture(t);
    s[key] = value;
    assert.throws(s.execute, reason);
    assert.equal(s.writes.length, 0);
  });
}

test('the continuation needs all eight resolved, a clean install and separate fresh approval', t => {
  const s = fixture(t);
  s.plan = { version: 1, plan: [others, [manual]] };
  assert.throws(s.execute, /wrong prerequisite/);
  s.plan.plan.pop();
  s.broken = true;
  assert.throws(s.execute, /unresolved/);
  s.broken = false;
  s.wrongRegistry = true;
  assert.throws(s.execute, /registry and install differ/);
  s.wrongRegistry = false;
  s.approve();
  s.changed = true;
  assert.throws(s.execute, /stale/);
  s.changed = false;
  assert.equal(s.execute(), 'continue');
  assert.deepEqual(s.writes, []);
});

test('#13830 registry changes after approval cannot expand the continuation at the writer', t => {
  const s = fixture(t);
  s.plan = { version: 1, plan: [others] };
  s.approve();
  assert.equal(s.execute(), 'continue');
  for (const plan of [[], [others, [manual]], [others, [first[0][0]]], [others, [row('new', '1.0.0')]]]) {
    assert.deepEqual(writer(s, { version: 1, plan }, /registry plan changed after approval/), []);
  }
  assert.deepEqual(writer(s, s.plan), [
    'exec changeset publish --from-pack-dir ' + join(s.dir, 'packs') + ' --no-git-tag', 'check:rust-semver', 'release:crates',
  ]);
  assert.deepEqual(read(join(s.root, 'registry.json')).plan, [others, [manual]]);
  const written = read(join(s.root, 'written.json'));
  assert.deepEqual(written.plan.map(batch => batch.map(({ tarball: _tarball, ...pkg }) => pkg)), [others]);
});

test('#13830 the writer refuses lost approval, receipt substitution and changed packed bytes', t => {
  const s = fixture(t);
  s.plan = { version: 1, plan: [others] };
  s.approve();
  assert.equal(s.execute(), 'continue');
  const reject = reason => assert.deepEqual(writer(s, s.plan, reason), []);
  s.env.PARAM_RUNTIME_APPROVAL = '';
  reject(/missing approved continuation/);
  s.env.PARAM_RUNTIME_APPROVAL = s.receipt;
  const dir = s.dir;
  s.dir = '';
  reject(/missing approved continuation/);
  s.dir = dir;
  const receipt = join(s.dir, 'receipt.json');
  const approved = read(receipt);
  write(receipt, { ...approved, plan: full });
  reject(/stale continuation/);
  write(receipt, approved);
  const file = join(s.dir, 'packs', 'publish-plan.json');
  const plan = read(file);
  const { name, tarball } = plan.plan[0][0];
  const path = join(s.dir, 'packs', tarball.path);
  replacePayload(s.root, name.split('/')[1], path);
  tarball.integrity = 'sha256-' + createHash('sha256').update(readFileSync(path)).digest('base64');
  write(file, plan);
  reject(/integrity/);
});

test('#13830 an unchanged push on the guarded train skips publication, stale approval still fails', t => {
  const s = fixture(t);
  s.env.VERSION_CHANGED = 'false';
  assert.equal(s.execute(), 'noop');
  s.env.PARAM_RUNTIME_APPROVAL = 'stale';
  assert.throws(s.execute);
  delete s.env.PARAM_RUNTIME_APPROVAL;
  delete s.env.VERSION_CHANGED;
  assert.throws(s.execute);
  assert.deepEqual(s.writes, []);
});

test('#13830 ordinary releases still run the standard npm and crates steps', t => {
  const s = fixture(t);
  write(join(s.root, 'package.json'), { version: '17.2.0' });
  s.dir = '';
  assert.deepEqual(writer(s, full), ['release:npm', 'check:rust-semver', 'release:crates']);
});

test('ordinary releases and PR refreshes keep their routes, the split release cannot fall through', () => {
  assert.equal(route('17.0.0', ''), 'ordinary');
  assert.equal(route('17.1.0', ''), 'guarded');
  assert.equal(route('17.2.0', 'stale'), 'guarded');
  const workflow = parse(readFileSync('.github/workflows/release.yml', 'utf8'));
  const job = workflow.jobs.release;
  assert.equal(job.environment, 'release-publish');
  assert.equal(job.permissions['id-token'], 'write');
  const step = id => job.steps.find(s => s.id === id);
  assert.equal(step('bootstrap').env.NPM_CONFIG_PROVENANCE, 'true');
  const expression = value => '$' + '{{ ' + value + ' }}';
  assert.equal(step('changesets').env.PARAM_RUNTIME_DIR, expression('steps.bootstrap.outputs.dir'));
  assert.equal(step('changesets').env.PARAM_RUNTIME_APPROVAL, expression('vars.PARAM_RUNTIME_APPROVAL'));
  assert.equal(step('changesets').with['publish-script'],
    expression("needs.route.outputs.mode == 'refresh' && 'node scripts/release-recovery.mjs deny' || steps.bootstrap.outputs.mode == 'continue' && 'node scripts/release-all.mjs' || 'pnpm run release'"));
  const gates = new Set(['bootstrap', 'crates-auth', 'changesets', 'release-gate']);
  assert.deepEqual(job.steps.map(s => s.id).filter(id => gates.has(id)), [...gates]);
  for (const id of ['crates-auth', 'changesets', 'release-gate']) {
    const enabled = (mode, publish) => {
      const values = new Map([
        ['steps.bootstrap.outputs.mode', mode],
        ['steps.changesets-read.outputs.publish', publish],
      ]);
      let condition = step(id).if;
      if (id === 'release-gate') {
        const prefix = "needs.route.outputs.mode == 'ordinary' && (";
        assert.equal(condition.slice(0, prefix.length), prefix);
        assert.equal(condition.at(-1), ')');
        condition = condition.slice(prefix.length, -1);
      }
      return condition.split(' || ').some(condition => {
        const [variable, expected] = condition.split(' == ');
        assert.ok(values.has(variable), 'unsupported condition ' + condition);
        return "'" + values.get(variable) + "'" === expected;
      });
    };
    assert.equal(enabled('bootstrap', 'true'), false);
    assert.equal(enabled('noop', 'true'), false);
    assert.equal(enabled('', 'true'), false);
    assert.equal(enabled('ordinary', 'true'), true);
    assert.equal(enabled('continue', 'true'), true);
    assert.equal(enabled('', 'false'), id !== 'crates-auth');
  }
});
