/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Drives the unmodified gate against small git trees, never this repository's state.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const GATE = join(dirname(fileURLToPath(import.meta.url)), 'check-ifcx-param-pin.mjs');

function run(t, lock, manifests) {
  const root = mkdtempSync(join(tmpdir(), 'ifcx-param-pin-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'Cargo.lock'), lock);
  for (const [path, manifest] of Object.entries(manifests)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  }
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  const { status, stdout, stderr } = spawnSync(process.execPath, [GATE, '--root', root], { encoding: 'utf8' });
  return { status, stdout, stderr };
}

const entry = (name, version) => `[[package]]\nname = "${name}"\nversion = "${version}"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\ndependencies = [\n "unicode-normalization",\n]\n`;
const lockOf = (...versions) => ['version = 4\n', entry('ifc-lite-ifcx-kernel', '9.9.9').replace('unicode-normalization', 'ifcx-param'),
  ...versions.map((version) => entry('ifcx-param', version)), entry('ifcx-param-extra', '8.8.8')].join('\n');
const PIN = lockOf('0.4.0');
const dep = (spec, field = 'dependencies') => ({ [field]: { 'ifcx-param': spec } });

test('passes when every manifest pins the locked crate version exactly', (t) => {
  const r = run(t, PIN, { 'packages/mcp/package.json': dep('0.4.0'), 'apps/viewer/package.json': dep('0.4.0', 'devDependencies') });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /0\.4\.0 in Cargo\.lock and apps\/viewer\/package\.json, packages\/mcp\/package\.json/);
});

test('names the one package that drifts, wherever it is', (t) => {
  for (const path of ['package.json', 'apps/viewer/package.json', 'examples/deep/nested/package.json']) {
    const r = run(t, PIN, { 'packages/mcp/package.json': dep('0.4.0'), [path]: dep('0.3.0') });
    assert.equal(r.status, 1, path);
    assert.ok(r.stderr.startsWith(`${path}: dependencies["ifcx-param"] is "0.3.0"`), r.stderr);
  }
});

test('refuses ranges, tags, aliases and overrides that do not name the exact version', (t) => {
  const cases = [
    dep('^0.4.0'), dep('=0.4.0'), dep('latest'), dep('>=0.4.0', 'peerDependencies'), dep('0.4.1', 'optionalDependencies'),
    { dependencies: { evaluator: 'npm:ifcx-param@0.3.0' } },
    { pnpm: { overrides: { 'ifcx-param@0': '0.5.0' } } },
  ];
  const manifests = Object.fromEntries(cases.map((manifest, i) => [`packages/p${i}/package.json`, manifest]));
  const r = run(t, PIN, { ...manifests, 'packages/ok/package.json': dep('0.4.0') });
  assert.equal(r.status, 1);
  assert.equal(r.stderr.trim().split('\n').length, cases.length, r.stderr);
});

test('reads nested overrides, where "." stands for the package that holds it', (t) => {
  const overrides = {
    parent: { 'ifcx-param': '0.3.0', deeper: { 'ifcx-param@0': { '.': '0.2.0', other: '1.0.0' } }, fine: { 'ifcx-param': { '.': '0.4.0' } } },
    other: { '.': '3.0.0' },
  };
  const r = run(t, PIN, { 'package.json': { ...dep('0.4.0'), overrides } });
  assert.equal(r.status, 1);
  assert.deepEqual(r.stderr.trim().split('\n').map((line) => line.split(', but')[0]), [
    'package.json: overrides["parent"]["ifcx-param"] is "0.3.0"',
    'package.json: overrides["parent"]["deeper"]["ifcx-param@0"]["."] is "0.2.0"',
  ]);
});

test('proposes a remedy that keeps an alias an alias', (t) => {
  const r = run(t, PIN, { 'package.json': { dependencies: { evaluator: 'npm:ifcx-param@0.3.0', 'ifcx-param': '0.3.0' } } });
  assert.match(r.stderr, /\["evaluator"\].*Write "npm:ifcx-param@0\.4\.0"\.\n/);
  assert.match(r.stderr, /\["ifcx-param"\].*Write "0\.4\.0"\.\n/);
  const fixed = run(t, PIN, { 'package.json': { dependencies: { evaluator: 'npm:ifcx-param@0.4.0' } } });
  assert.equal(fixed.status, 0, fixed.stderr);
});

test('needs one version across every tracked lock, and at least one', (t) => {
  const npm = { 'package.json': dep('0.4.0') };
  assert.equal(run(t, PIN, { ...npm, 'tools/product-edit/Cargo.lock': PIN, 'rust/python/Cargo.lock': lockOf() }).status, 0);
  const cases = [
    [PIN, { 'tools/product-edit/Cargo.lock': lockOf('0.3.0') }, /found 0\.4\.0 in Cargo\.lock, 0\.3\.0 in tools\/product-edit\/Cargo\.lock/],
    [lockOf('0.3.0', '0.4.0'), {}, /found 0\.3\.0 in Cargo\.lock, 0\.4\.0 in Cargo\.lock/],
    [lockOf(), {}, /found none/],
  ];
  for (const [lock, more, message] of cases) {
    const r = run(t, lock, { ...npm, ...more });
    assert.equal(r.status, 1);
    assert.match(r.stderr, message);
  }
});

test('fails when no manifest names the package', (t) => {
  const r = run(t, PIN, { 'package.json': { name: 'x' } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no package\.json names ifcx-param/);
});
