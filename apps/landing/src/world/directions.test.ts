/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const HERE = new URL('.', import.meta.url);
const sources = readdirSync(HERE, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'));

test('no shader takes a normal from the change between pixels without facet(), which knows the triangle that has none', () => {
  const found = sources.filter((file) => /normalize\(\s*cross\(\s*dFd/.test(readFileSync(new URL(file, HERE), 'utf8')));
  assert.deepEqual(found, []);
});

test('no shader raises a difference to a power that may be below zero', () => {
  // `pow(1.0 - x, 5.0)` is NaN on some cards once rounding makes a cosine 1.0000001. A clamp or a square says it safely.
  const found = sources.flatMap((file) => (readFileSync(new URL(file, HERE), 'utf8').match(/pow\(1\.0 - (?!clamp|pow)[^;]*;/g) ?? [])
    .filter((use) => !/^pow\(1\.0 - (straight|facing|one)\b/.test(use)).map((use) => `${file}: ${use}`));
  assert.deepEqual(found, []);
});
