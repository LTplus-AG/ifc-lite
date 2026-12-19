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

function run(t, cargo, manifests) {
  const root = mkdtempSync(join(tmpdir(), 'ifcx-param-pin-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'Cargo.toml'), `[workspace.dependencies]\n${cargo}\n`);
  for (const [path, manifest] of Object.entries(manifests)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  }
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  const { status, stdout, stderr } = spawnSync(process.execPath, [GATE, '--root', root], { encoding: 'utf8' });
  return { status, stdout, stderr };
}

const PIN = 'ifcx-param = "=0.4.0"';
const dep = (spec, field = 'dependencies') => ({ [field]: { 'ifcx-param': spec } });

test('passes when every manifest pins the crate version exactly', (t) => {
  const r = run(t, PIN, { 'packages/mcp/package.json': dep('0.4.0'), 'apps/viewer/package.json': dep('0.4.0', 'devDependencies') });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /3 manifest entries/);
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

test('fails closed without an exact crate pin, or with no manifest to check', (t) => {
  for (const cargo of ['', 'ifcx-param = "0.4.0"', 'ifcx-param = "^0.4"']) {
    assert.match(run(t, cargo, { 'package.json': dep('0.4.0') }).stderr, /must pin ifcx-param once/);
  }
  const none = run(t, PIN, { 'package.json': { name: 'x' } });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /no package\.json names ifcx-param/);
});

test('reads the table form of the crate pin', (t) => {
  assert.equal(run(t, 'ifcx-param = { version = "=0.4.0", default-features = false }', { 'package.json': dep('0.4.0') }).status, 0);
});

test('checks the pin of a separate cargo workspace, and leaves a Git patch or an inherited one alone', (t) => {
  const tool = (version) => `[dependencies]\nifcx-param = "${version}"\n[patch.crates-io]\nifcx-param = { git = "https://example.org/x.git", rev = "abc" }\n`;
  const rest = { 'package.json': dep('0.4.0'), 'rust/kernel/Cargo.toml': '[dependencies]\nifcx-param = { workspace = true }\n' };
  assert.equal(run(t, PIN, { ...rest, 'tools/product-edit/Cargo.toml': tool('=0.4.0') }).status, 0);
  for (const version of ['=0.3.0', '0.4.0']) {
    const r = run(t, PIN, { ...rest, 'tools/product-edit/Cargo.toml': tool(version) });
    assert.equal(r.status, 1, version);
    assert.ok(r.stderr.startsWith(`tools/product-edit/Cargo.toml: ifcx-param is "${version}"`), r.stderr);
  }
});

const others = { 'package.json': dep('0.4.0') };

test('reads every usual way to write the dependency', (t) => {
  const forms = [
    (v) => `[dependencies]\n  ifcx-param = "${v}" # why\n`,
    (v) => `[dependencies.ifcx-param]\nversion = "${v}"\noptional = true\n`,
    (v) => `  [ dev-dependencies . "ifcx-param" ]\n  version = '${v}'\n`,
    (v) => `[target.'cfg(unix)'.dependencies.ifcx-param]\nfeatures = []\nversion = "${v}"\n`,
    (v) => `[target.'cfg(target_arch = "wasm32")'.build-dependencies]\n"ifcx-param" = { features = ["x"], version = "${v}" }\n`,
    (v) => `[dependencies]\nifcx-param.version = "${v}"\n`,
  ];
  for (const form of forms) {
    const good = run(t, PIN, { ...others, 'a/Cargo.toml': form('=0.4.0') });
    assert.equal(good.status, 0, form('') + good.stderr);
    assert.match(good.stdout, /3 manifest entries/, form(''));
    const bad = run(t, PIN, { ...others, 'a/Cargo.toml': form('=0.3.0') });
    assert.equal(bad.status, 1, form(''));
    assert.match(bad.stderr, /^a\/Cargo\.toml: ifcx-param is "=0\.3\.0"/, form(''));
  }
});

test('fails on a mention it cannot read, and names the line', (t) => {
  const forms = [
    '[dependencies]\nevaluator = { package = "ifcx-param", version = "=0.3.0" }\n',
    '[dependencies.evaluator]\npackage = "ifcx-param"\nversion = "=0.3.0"\n',
    '[dependencies]\nifcx-param = {\n  version = "=0.3.0" }\n',
    'dependencies.ifcx-param = "=0.3.0"\n',
    '[workspace]\ndependencies = { ifcx-param = "=0.3.0" }\n',
    '[dependencies.ifcx-param]\nversion = """=0.3.0"""\n',
  ];
  for (const form of forms) {
    const r = run(t, PIN, { ...others, 'a/Cargo.toml': form });
    assert.equal(r.status, 1, form);
    assert.match(r.stderr, /a\/Cargo\.toml:\d+: cannot read how this names ifcx-param/, form);
  }
});

test('ignores the name in a comment, a description, a feature or a longer name', (t) => {
  const inert = '# ifcx-param\n[package]\ndescription = "ifcx-param kernel"\n[features]\nslice = [\n  "dep:ifcx-param",\n]\n[[bin]]\nname = "ifcx-param-slice"\n[dependencies]\nother = "1" # for ifcx-param\nifcx-param-kernel = "1"\nifcx-param.workspace = true\n';
  const r = run(t, PIN, { ...others, 'a/Cargo.toml': inert });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /2 manifest entries/);
});
