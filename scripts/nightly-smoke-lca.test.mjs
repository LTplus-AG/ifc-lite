/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The lca nightly smoke must fail when lca's model matcher breaks against
 * npm's @ifc-lite/ai, not only when an export is missing. Runs the smoke in
 * a scratch install whose @ifc-lite/lca and @ifc-lite/ai are small fakes.
 * #13686: the smoke used to check only that modelMatcher was exported.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { NIGHTLY_ALLOW } from './lib/nightly-hold.mjs';

const REPO_ROOT = join(import.meta.dirname, '..');
const TMP = mkdtempSync(join(tmpdir(), 'nightly-smoke-lca-'));
test.after(() => rmSync(TMP, { recursive: true, force: true }));

/** A package under `dir`/node_modules whose entry points are `files` (export subpath to source). */
function fakePackage(dir, name, files) {
  const root = join(dir, 'node_modules', ...name.split('/'));
  mkdirSync(root, { recursive: true });
  const exports = {};
  for (const [i, [subpath, source]] of Object.entries(files).entries()) {
    const file = `entry${i}.mjs`;
    writeFileSync(join(root, file), source);
    exports[subpath] = `./${file}`;
  }
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name, version: '0.0.0', type: 'module', exports }));
}

const LCA_INDEX = `
export const parseDataset = (json) => json;
export const calculate = () => ({ totals: { gwp: { total: 600 } }, rows: [{}] });
`;

// Refuses the limits the real createRootBudget refuses.
const AI = 'const ok = (x) => Number.isSafeInteger(x) && x >= 1;\nexport const createRootBudget = (l) => { if (!ok(l.maxRequests) || !ok(l.maxOutputTokens)) throw new Error("Root budget limits must be positive safe integers"); return {}; };\n';

/** Runs the smoke against a fake lca whose model-matcher module is `matcher`, and a fake ai. */
function smokeWith(name, matcher, ai = AI) {
  const dir = join(TMP, name);
  fakePackage(dir, '@ifc-lite/ai', { '.': ai });
  fakePackage(dir, '@ifc-lite/lca', { '.': LCA_INDEX, './model-matcher': matcher });
  const script = NIGHTLY_ALLOW.get('@ifc-lite/lca');
  const smoke = join(dir, basename(script));
  cpSync(join(REPO_ROOT, script), smoke);
  return spawnSync(process.execPath, [smoke], { cwd: dir, encoding: 'utf8' });
}

// Asks the transport, as lca's model matcher does through runModelRequest, and reads the ranking it streams back.
const WORKING = `
export const modelMatcher = ({ transport }) => ({
  async match(query, dataset) {
    let text = '';
    await transport({ messages: [], onChunk: (t) => { text += t; }, onFinishReason() {}, onComplete() {} });
    return JSON.parse(text).ranking.map((r) => ({ code: dataset.materials[r.candidate - 1].code, score: r.score }));
  },
});
`;

test('lca smoke: passes when a model match runs through the transport', () => {
  const r = smokeWith('working', WORKING);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'lca smoke: GWP 600 for 2 m3 of a synthetic material; model match SMOKE.1 at 0.9');
});

test('lca smoke: fails when the model matcher throws at its first call (npm ai drifted)', () => {
  const r = smokeWith('throws', 'export const modelMatcher = () => ({ match: async () => { throw new TypeError("runModelRequest: options.route is required"); } });\n');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /^TypeError: runModelRequest: options\.route is required$/m);
});

test('lca smoke: fails when the model matcher never reaches the transport', () => {
  const r = smokeWith('silent', 'export const modelMatcher = () => ({ match: async () => [] });\n');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /^Error: modelMatcher gave \[\] after 0 request\(s\), expected SMOKE\.1 at 0\.9 after 1$/m);
});

// A hypothetical drift: a published ai that requires a budget limit the smoke does not pass.
test('lca smoke: fails when npm\'s ai refuses the budget the smoke builds', () => {
  const r = smokeWith('budget', WORKING, 'export const createRootBudget = (l) => { if (l.maxTotalCost === undefined) throw new RangeError("maxTotalCost is required"); return {}; };\n');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /^RangeError: maxTotalCost is required$/m);
});
