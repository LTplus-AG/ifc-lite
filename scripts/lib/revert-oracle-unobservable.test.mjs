/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The CI NOT APPLICABLE shortcut, extracted from check-test-revert-oracle.mjs
// in #13376. The comment-only shape is #4165.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unobservableDiffReason } from './revert-oracle-unobservable.mjs';

const VERSION_BUMP = [
  'diff --git a/packages/x/package.json b/packages/x/package.json',
  '--- a/packages/x/package.json',
  '+++ b/packages/x/package.json',
  '@@ -3 +3 @@',
  '-  "version": "1.2.3",',
  '+  "version": "1.2.4",',
].join('\n');

const COMMENT_ONLY = [
  'diff --git a/scripts/lib/a.mjs b/scripts/lib/a.mjs',
  '--- a/scripts/lib/a.mjs',
  '+++ b/scripts/lib/a.mjs',
  '@@ -10,0 +11,2 @@',
  '+// Why .svg stays inert:',
  '+// it is never imported by a test.',
].join('\n');

const CODE_CHANGE = [
  'diff --git a/scripts/lib/a.mjs b/scripts/lib/a.mjs',
  '--- a/scripts/lib/a.mjs',
  '+++ b/scripts/lib/a.mjs',
  '@@ -10 +10 @@',
  '-const LIMIT = 4; // note',
  '+const LIMIT = 5; // note',
].join('\n');

const noContents = () => assert.fail('contentsOf is read only for rust-major-offset.json');

function reason(diffs) {
  const production = Object.keys(diffs).map((path) => ({ path }));
  return unobservableDiffReason(production, (path) => diffs[path], noContents);
}

test('a package.json version bump is the release-PR shape', () => {
  assert.match(reason({ 'packages/x/package.json': VERSION_BUMP }), /version-only bump \(release PR shape\)/);
});

test('a Cargo.toml version literal bump is the release-PR shape too', () => {
  const diff = '@@ -3 +3 @@\n-version = "1.2.3"\n+version = "1.2.4"';
  assert.match(reason({ 'rust/core/Cargo.toml': diff }), /version-only bump/);
});

test('rust-major-offset.json is judged on its full contents, which only it is handed', () => {
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const contents = {
    beforeText: json({ $comment: 'c', majorOffset: 1, reason: 'r', latestBreak: 'b1', refs: ['#1'] }),
    afterText: json({ $comment: 'c', majorOffset: 2, reason: 'r b1', latestBreak: 'b2', refs: ['#1', '#2'] }),
  };
  const diff = '@@ -3 +3 @@\n-  "majorOffset": 1,\n+  "majorOffset": 2,';
  const production = [{ path: 'rust-major-offset.json' }, { path: 'packages/x/package.json' }];
  const diffs = { 'rust-major-offset.json': diff, 'packages/x/package.json': VERSION_BUMP };
  const asked = [];
  const contentsOf = (path) => { asked.push(path); return contents; };
  assert.match(unobservableDiffReason(production, (path) => diffs[path], contentsOf), /version-only bump/);
  assert.deepEqual(asked, ['rust-major-offset.json']);
});

test('a comment-only JS diff is not observable (#4165)', () => {
  assert.match(reason({ 'scripts/lib/a.mjs': COMMENT_ONLY }), /diff is comment-only \(no code changed\)/);
});

test('a Rust `///` doc-comment-only diff is not observable either', () => {
  const diff = '@@ -10,0 +11 @@\n+/// Returns the offset unchanged when it is already canonical.';
  assert.match(reason({ 'rust/core/src/lib.rs': diff }), /diff is comment-only/);
});

test('#7949: a Rust line starting with `*` is code, not a comment continuation', () => {
  assert.equal(reason({ 'rust/core/src/lib.rs': '@@ -10 +10 @@\n-    *p += 1;\n+    *p += 2;' }), null);
});

test('a real code line, even with a trailing comment, owes a test', () => {
  assert.equal(reason({ 'scripts/lib/a.mjs': CODE_CHANGE }), null);
});

test('every file must fit the SAME shape: a version bump plus a comment edit owes a test', () => {
  assert.equal(reason({ 'packages/x/package.json': VERSION_BUMP, 'scripts/lib/a.mjs': COMMENT_ONLY }), null);
});

test('one comment-only file next to a code change owes a test', () => {
  assert.equal(reason({ 'scripts/lib/a.mjs': COMMENT_ONLY, 'scripts/lib/b.mjs': CODE_CHANGE }), null);
});

test('no production files certifies nothing, rather than passing `every` vacuously', () => {
  const diffOf = () => assert.fail('no file, so no diff to read');
  assert.equal(unobservableDiffReason([], diffOf, noContents), null);
});
