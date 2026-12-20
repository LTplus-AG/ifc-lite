/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Unit tests for the glob reading check-test-glob-coverage.mjs relies on. A
// too-wide include glob counts unreached test files as reached; a too-narrow
// one reports reached files as unrun.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { globToRegExp, parseViteInclude } from './vitest-include-glob.mjs';

test('a single * or ? stays inside one path segment', () => {
  assert.ok(globToRegExp('src/*.test.ts').test('src/a.test.ts'));
  assert.ok(!globToRegExp('src/*.test.ts').test('src/sub/a.test.ts'));
  assert.ok(globToRegExp('src/?.test.ts').test('src/a.test.ts'));
  assert.ok(!globToRegExp('src/?.test.ts').test('src//.test.ts'));
});

test('the glob must match the whole path', () => {
  assert.ok(!globToRegExp('test/*.test.ts').test('pkg/test/a.test.ts'));
  assert.ok(!globToRegExp('test/*.test.ts').test('test/a.test.ts.bak'));
});

test('{a,b} expands to an alternation of literal options', () => {
  const re = globToRegExp('src/*.{test,spec}.ts');
  assert.ok(re.test('src/a.test.ts') && re.test('src/a.spec.ts'));
  assert.ok(!globToRegExp('{a.b,c}').test('axb'));
});

test('** matches zero or more path segments', () => {
  const re = globToRegExp('test/**/*.test.ts');
  assert.ok(re.test('test/a.test.ts'), 'zero intermediate segments');
  assert.ok(re.test('test/nested/a.test.ts'), 'one intermediate segment');
  assert.ok(re.test('test/a/b/c.test.ts'), 'multiple intermediate segments');
  assert.ok(!re.test('src/a.test.ts'), 'wrong root dir');
  assert.ok(!re.test('test/a.spec.ts'), 'wrong suffix');
});

test('the first include array in the config is read', () => {
  const source = `export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    typecheck: { include: ['typecheck/**/*.test-d.ts'] },
  },
});`;
  assert.deepEqual(parseViteInclude(source), ['test/**/*.test.ts']);
});

test('no include key reads as null (vitest default applies)', () => {
  assert.equal(parseViteInclude('export default defineConfig({ test: {} });'), null);
});
