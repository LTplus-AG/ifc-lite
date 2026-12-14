/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Second-site retrieval (#3609, #3732): the keys a diff yields and the
// unchanged sites a base-tree grep returns for them. `exec` is faked with
// recorded `git grep -n <ref>` output, so no repository is read.

import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_KEY_LENGTH, searchKeys, siblingSites } from './sibling-search.mjs';

const patch = (...lines) => ['--- a/x.ts', '+++ b/x.ts', '@@ -1,3 +1,3 @@', ...lines].join('\n');

/** A fake `exec` that answers every grep with `output`. */
const grepAnswering = (output) => () => output;

/** Like grepAnswering, and records the argv each call was given. */
function grepRecording(output) {
  const calls = [];
  const exec = (cmd, args) => {
    calls.push([cmd, ...args]);
    return output;
  };
  return { exec, calls };
}

test('searchKeys: removed-line identifiers come first, prose and imports yield none', () => {
  const keys = searchKeys(patch(
    '+ * Mozilla Public License header prose',
    "-import { baseColorFactor } from '@ifc-lite/data';",
    '+  const scaled = siScale * value;',
    '-  const total = missingLanes.length;',
    '+  // explains getForEntity in a comment',
  ));
  assert.deepEqual(keys.slice(0, 2), ['missingLanes', 'siScale']);
  for (const k of ['baseColorFactor', 'getForEntity', 'prose', 'header']) {
    assert.ok(!keys.includes(k), `${k} came from an import, a comment or prose`);
  }
});

test('searchKeys: a markdown or lockfile path yields no keys', () => {
  const p = patch('-  const total = missingLanes.length;');
  assert.deepEqual(searchKeys(p, { path: 'docs/guide.md' }), []);
  assert.deepEqual(searchKeys(p, { path: 'Cargo.lock' }), []);
  assert.ok(searchKeys(p, { path: 'src/a.ts' }).includes('missingLanes'));
});

test('a capped key is marked, and the grep searches its prefix without the marker', () => {
  const long = `veryLong${'X'.repeat(80)}`;
  const [key] = searchKeys(patch(`-  const ${long} = 1;`));
  assert.equal(key.length, MAX_KEY_LENGTH);
  assert.ok(key.endsWith('…'));
  const { exec, calls } = grepRecording('');
  siblingSites(key, [], 'base', { exec });
  const pattern = calls[0][calls[0].indexOf('-e') + 1];
  assert.equal(pattern, long.slice(0, MAX_KEY_LENGTH - 1));
});

test('siblingSites drops changed, vendored, fixture and prose paths', () => {
  const out = [
    'base:packages/cache/src/glb.ts:10:baseColorFactor',
    'base:node_modules/x/glb.js:1:baseColorFactor',
    'base:packages/a/__fixtures__/f.ts:2:baseColorFactor',
    'base:packages/a/CHANGELOG.md:3:baseColorFactor',
    'base:packages/a/data.json:4:baseColorFactor',
    'base:packages/viewer/src/material.ts:7:  baseColorFactor: [1, 1, 1, 1],',
  ].join('\n');
  const hits = siblingSites('baseColorFactor', ['packages/cache/src/glb.ts'], 'base', { exec: grepAnswering(out) });
  assert.deepEqual(hits, [{ path: 'packages/viewer/src/material.ts', line: 7, text: 'baseColorFactor: [1, 1, 1, 1],' }]);
});

test('the same-basename twin in another package outranks every other hit (#3609)', () => {
  const out = [
    'base:apps/viewer/src/a.ts:1:baseColorFactor',
    'base:packages/export/src/glb.test.ts:2:baseColorFactor',
    'base:packages/alpha/src/b.ts:3:baseColorFactor',
    'base:packages/export/src/glb.ts:4:baseColorFactor',
  ].join('\n');
  const hits = siblingSites('baseColorFactor', ['packages/cache/src/glb.ts'], 'base', { exec: grepAnswering(out) });
  assert.equal(hits[0].path, 'packages/export/src/glb.ts');
  assert.equal(hits.at(-1).path, 'packages/export/src/glb.test.ts', 'a test hit ranks last');
});

test('touched paths are filtered, but only changed paths boost their twins (#8876, #9027)', () => {
  const out = [
    'base:packages/a/src/excluded.ts:1:theKey',
    'base:packages/b/src/excluded.ts:2:theKey',
    'base:packages/alpha/src/z.ts:3:theKey',
    'base:packages/b/src/glb.ts:4:theKey',
  ].join('\n');
  const touched = ['packages/a/src/excluded.ts', 'packages/cache/src/glb.ts'];
  const hits = siblingSites('theKey', touched, 'base', { exec: grepAnswering(out), rankBy: ['packages/cache/src/glb.ts'] });
  assert.ok(!hits.some((h) => h.path === 'packages/a/src/excluded.ts'), 'a touched path is never a sibling');
  assert.equal(hits[0].path, 'packages/b/src/glb.ts');
  assert.equal(hits.at(-1).path, 'packages/b/src/excluded.ts', 'a twin of a touched-only path gets no boost');
});

test('siblingSites keeps at most `keep` hits, and a failed grep is no hits', () => {
  const out = Array.from({ length: 9 }, (_, i) => `base:packages/p${i}/src/x.ts:${i + 1}:theKey`).join('\n');
  assert.equal(siblingSites('theKey', [], 'base', { exec: grepAnswering(out), keep: 3 }).length, 3);
  const exec = () => { throw new Error('exit 1'); };
  assert.deepEqual(siblingSites('theKey', [], 'base', { exec }), []);
});
