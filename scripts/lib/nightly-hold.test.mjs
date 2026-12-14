/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the nightly holds back while create-ifc-lite 1.16.2 is `latest`, and
 * the allowlist's check against npm.
 *
 * Run: node --test scripts/lib/nightly-hold.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { NIGHTLY_ALLOW, SCAFFOLD_PINNED, closure, heldBack, pruneChangesets, staleReason, verifyAllowed } from './nightly-hold.mjs';

const TMP = mkdtempSync(join(tmpdir(), 'nightly-hold-'));
test.after(() => rmSync(TMP, { recursive: true, force: true }));

const DEPS = {
  '@ifc-lite/geometry': ['@ifc-lite/wasm'],
  '@ifc-lite/wasm': ['@ifc-lite/wasm-lifecycle'],
  '@ifc-lite/ai': ['@ifc-lite/geometry', '@ifc-lite/codegen'],
  '@ifc-lite/lca': ['@ifc-lite/ai'],
  '@ifc-lite/sdk': ['@ifc-lite/bridge'],
  '@ifc-lite/bridge': ['@ifc-lite/parser'],
};
const depsOf = (n) => DEPS[n] ?? [];

test('SCAFFOLD_PINNED: the six create-ifc-lite 1.16.2 resolves (templates/*.js, getPinnedPackageVersion)', () => {
  assert.deepEqual([...SCAFFOLD_PINNED].sort(), ['@ifc-lite/data', '@ifc-lite/geometry', '@ifc-lite/parser', '@ifc-lite/renderer', '@ifc-lite/server-bin', '@ifc-lite/server-client']);
  assert.deepEqual([...NIGHTLY_ALLOW.keys()], ['@ifc-lite/lca']);
  for (const smoke of NIGHTLY_ALLOW.values()) assert.ok(existsSync(join(import.meta.dirname, '..', '..', smoke)), smoke);
});

test('closure: the roots and everything they reach, once each, cycles included', () => {
  assert.deepEqual([...closure(['@ifc-lite/sdk'], depsOf)].sort(), ['@ifc-lite/bridge', '@ifc-lite/parser', '@ifc-lite/sdk']);
  assert.deepEqual([...closure(['a'], (n) => ({ a: ['b'], b: ['a'] })[n])].sort(), ['a', 'b']);
});

test('heldBack: the pinned six, what the allowlist depends on, and all their dependencies; not their dependents', () => {
  const held = heldBack(depsOf);
  for (const name of [...SCAFFOLD_PINNED, '@ifc-lite/wasm', '@ifc-lite/wasm-lifecycle', '@ifc-lite/ai', '@ifc-lite/codegen']) assert.ok(held.has(name), name);
  for (const name of ['@ifc-lite/lca', '@ifc-lite/sdk', '@ifc-lite/bridge']) assert.equal(held.has(name), false, name);
  // A private allowlisted package never ships, so it holds nothing back.
  const whileLcaPrivate = heldBack(depsOf, (n) => n === '@ifc-lite/lca');
  for (const name of ['@ifc-lite/ai', '@ifc-lite/codegen']) assert.equal(whileLcaPrivate.has(name), false, name);
});

test('pruneChangesets: strips held entries, keeps the summary, deletes what is left empty, and records the stale', () => {
  const held = new Set(['@ifc-lite/parser', '@ifc-lite/ai']);
  const got = pruneChangesets([
    { file: 'mixed.md', releases: [{ name: '@ifc-lite/lca', type: 'minor' }, { name: '@ifc-lite/parser', type: 'patch' }], summary: 'Two lines.\n\nOf summary.' },
    { file: 'held.md', releases: [{ name: '@ifc-lite/ai', type: 'major' }], summary: 'x' },
    { file: 'clean.md', releases: [{ name: '@ifc-lite/flow', type: 'patch' }], summary: 'y' },
  ], held);
  assert.equal(got.kept, 2);
  assert.deepEqual(got.stale, ['@ifc-lite/ai', '@ifc-lite/parser']);
  assert.deepEqual(got.edits, [
    { file: 'mixed.md', held: ['@ifc-lite/parser'], content: '---\n"@ifc-lite/lca": minor\n---\n\nTwo lines.\n\nOf summary.\n' },
    { file: 'held.md', held: ['@ifc-lite/ai'], content: null },
  ]);
});

test('staleReason: anything reaching a stale package at any depth, except the allowlist', () => {
  const stale = new Set(['@ifc-lite/parser']);
  assert.equal(staleReason('@ifc-lite/sdk', depsOf, stale), "built against main's @ifc-lite/parser, whose held-back changes are not on npm");
  assert.equal(staleReason('@ifc-lite/flow', depsOf, stale), null);
  assert.equal(staleReason('@ifc-lite/lca', (n) => (n === '@ifc-lite/lca' ? ['@ifc-lite/parser'] : []), stale), null);
});

test('verifyAllowed: packs, installs outside the repo from npm, runs the smoke script; any step failing fails the package', () => {
  const calls = [];
  const exec = (failAt) => (cmd, args, { cwd }) => {
    calls.push(`${cmd} ${args[0]} @ ${cwd.startsWith(TMP) ? cwd.slice(TMP.length) : cwd}`);
    if (cmd === failAt) throw Object.assign(new Error('Command failed'), { stderr: 'SyntaxError: The requested module does not provide an export named runModelRequest\n    at x' });
  };
  const input = { names: ['@ifc-lite/lca'], dirOf: () => '/repo/packages/lca', root: join(import.meta.dirname, '..', '..'), workDir: join(TMP, 'verify') };
  assert.deepEqual(verifyAllowed({ ...input, exec: exec(null) }), new Map());
  assert.deepEqual(calls, ['pnpm pack @ /repo/packages/lca', 'npm install @ /verify/_ifc-lite_lca', 'node smoke.mjs @ /verify/_ifc-lite_lca']);
  // The smoke script is copied in, so it resolves @ifc-lite/lca from that clean install only.
  assert.ok(existsSync(join(TMP, 'verify', '_ifc-lite_lca', 'smoke.mjs')));
  assert.deepEqual(verifyAllowed({ ...input, workDir: join(TMP, 'verify2'), exec: exec('node') }), new Map([['@ifc-lite/lca', 'SyntaxError: The requested module does not provide an export named runModelRequest']]));
  // pnpm reports on stdout; the pack failing stops before the install.
  calls.length = 0;
  const pnpmFails = () => { calls.push('pnpm'); throw Object.assign(new Error('Command failed'), { stdout: 'ERR_PNPM_CANNOT_RESOLVE_WORKSPACE_PROTOCOL x' }); };
  assert.deepEqual(verifyAllowed({ ...input, workDir: join(TMP, 'verify3'), exec: pnpmFails }), new Map([['@ifc-lite/lca', 'ERR_PNPM_CANNOT_RESOLVE_WORKSPACE_PROTOCOL x']]));
  assert.deepEqual(calls, ['pnpm']);
  // node prints the source line (which may say `Error`) before the error itself.
  const throws = (cmd) => { if (cmd === 'node') throw Object.assign(new Error('Command failed'), { stderr: 'file:///x/smoke.mjs:9\nif (!(gwp > 0)) throw new Error("bad GWP");\n ^\n\nError: GWP 0\n    at x' }); };
  assert.deepEqual(verifyAllowed({ ...input, workDir: join(TMP, 'verify4'), exec: throws }), new Map([['@ifc-lite/lca', 'Error: GWP 0']]));
});
