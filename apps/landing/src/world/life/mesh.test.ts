/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { neighbours, stepsFrom } from './neighbours.js';

interface Head { vertices: number[][]; triangles: number[][] }
const { head } = JSON.parse(readFileSync(new URL('../../../public/world/mesh/head.json', import.meta.url), 'utf8')) as { head: Head };
const corners = head.triangles.flatMap((triangle) => triangle.flatMap((i) => head.vertices[i]));

test('every triangle of the head has a neighbour on each side', () => {
  assert.deepEqual(neighbours(corners).filter((others) => new Set(others.filter((other) => other >= 0)).size < 3), []);
});

test('light finds a way to every triangle, one edge at a time', () => {
  const next = neighbours(corners);
  const steps = stepsFrom([0], next);
  assert.equal(steps[0], 0);
  steps.forEach((step, t) => {
    assert.ok(Number.isFinite(step));
    if (step > 0) assert.ok(next[t].some((other) => steps[other] === step - 1));
  });
});
