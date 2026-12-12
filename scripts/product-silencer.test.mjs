// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The adapter build runs blocked_duct_cannot_emit_a_body against the actual evaluator.
// Independent physical oracle for the paired-product fixture. Do not use the
// definition's expressions to decide whether its saved expectations are sound.
test('silencer fixture expectations agree with the available duct width', () => {
  const source = new URL('../tools/product-edit/original.json', import.meta.url);
  const { inputs, flex } = JSON.parse(readFileSync(source, 'utf8'));
  const outcomes = new Set();
  for (const { values, expect } of flex) {
    const get = (id) => values[id] ?? inputs[id].default;
    const mm = (id) => {
      const { q, u } = get(id);
      assert.equal(u, 'mm');
      return Number(q);
    };
    const count = get('splitters');
    const free = mm('width') - count * mm('splitterThickness');
    if (free <= 0) {
      assert.equal(expect.geometry, 'none');
      assert.equal(expect.checks.gapOpen, 'fail');
      outcomes.add('blocked');
    } else if (expect.derived?.gap) {
      assert.equal(expect.derived.gap.u, 'm');
      assert.ok(Math.abs(Number(expect.derived.gap.q) * 1000 * count - free) < 1e-9);
      assert.equal(expect.checks.gapOpen, 'pass');
      outcomes.add('open');
    }
  }
  assert.deepEqual(outcomes, new Set(['blocked', 'open']));
});
