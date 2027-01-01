// SPDX-License-Identifier: MPL-2.0
// #16102. The denominator comes from the file, never from scheduled jobs.
// A mesh can arrive in several pieces. A fault can have several kinds.
import assert from 'node:assert/strict';

export function balance(bodies, drawn, { named = [], omitted = [], faults = [] } = {}) {
  const expected = new Set(bodies);
  const meshes = new Set(drawn);
  const skipped = new Set(omitted);
  const damaged = new Set(faults);
  const reported = new Set(named);
  const result = { whole: [], flawed: [], absent: [], omitted: [], silent: [] };
  for (const ids of [skipped, damaged, reported]) {
    for (const id of ids) assert.ok(expected.has(id), `#${id} has no 3D body`);
  }
  for (const id of expected) {
    if (skipped.has(id)) {
      assert.ok(!meshes.has(id) && !damaged.has(id) && !reported.has(id), `conflicting omission #${id}`);
      result.omitted.push(id);
    } else if (!meshes.has(id)) {
      assert.ok(!damaged.has(id), `fault on undrawn #${id}`);
      result.absent.push(id);
    } else if (damaged.has(id)) {
      result.flawed.push(id);
    } else {
      result.whole.push(id);
    }
  }
  for (const id of [...result.absent, ...result.flawed]) {
    if (!reported.has(id)) result.silent.push(id);
  }
  return result;
}

export function runBalanceControls(test) {
  test('#16102: duplicate meshes, multiple faults and intentional omissions count once', () => {
    // #9 is an opening. The file also has a body #4 lost before job discovery.
    const result = balance([1, 2, 3, 4, 5], [1, 1, 2, 9], {
      named: [2, 2, 3], faults: [2, 2], omitted: [5],
    });
    assert.deepEqual(result, { whole: [1], flawed: [2], absent: [3, 4], omitted: [5], silent: [4] });
    assert.throws(() => balance([1], [1], { omitted: [1] }), /conflicting omission/);
    assert.throws(() => balance([1], [], { faults: [1] }), /undrawn/);
    assert.throws(() => balance([1], [], { named: [9] }), /no 3D body/);
  });
}
