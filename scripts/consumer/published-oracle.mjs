/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';

// #16104. Match the multiset of parts for each product, irrespective of worker
// completion order. Never collapse a multipart product into one bounding box.
export function verify(expected, parts, shift) {
  const pending = new Map();
  for (const part of expected) {
    if (!pending.has(part.id)) pending.set(part.id, []);
    pending.get(part.id).push(part);
  }
  const extra = [], misplaced = [];
  for (const { id, type, triangles, corners } of parts) {
    assert.equal(triangles, 12, `#${id}: expected six triangulated faces`);
    const candidates = pending.get(id);
    if (!candidates?.length) {
      extra.push(id);
      continue;
    }
    const world = corners.map(point => point.map((v, i) => v + shift[i]));
    const match = candidates.findIndex(p => p.type === type
      && p.corners.length === world.length
      && p.corners.every(wanted => world.some(point => wanted.every((v, i) => Math.abs(v - point[i]) < 0.001))));
    if (match < 0) misplaced.push({ id, type, world, wanted: candidates[0] });
    else candidates.splice(match, 1);
  }
  const missing = [...pending.values()].flat().map(p => p.id);
  const sample = ids => ids.length ? ` (e.g. #${ids.slice(0, 3).join(', #')})` : '';
  assert.ok(!missing.length && !extra.length && !misplaced.length,
    `missing ${missing.length}${sample(missing)}, extra ${extra.length}${sample(extra)}, ` +
    `misplaced or wrong class ${misplaced.length}` + (misplaced.length ? ' ' + JSON.stringify(misplaced[0]) : ''));
}

// Exercise the oracle on observed deliveries, including a real default-mode
// packed batch. A broken control must fail for its specific reason.
export function checkControls(fixture, { parts, batches, shift }) {
  const expected = [...fixture.expected, ...fixture.volumes];
  assert.ok(batches.length, 'No packed occurrences with default settings');
  const catalogue = parts.find(p => p.type && p.id === 13);
  assert.ok(catalogue, 'The original README should have drawn the type');
  assert.throws(() => verify(expected, parts, shift), /missing [1-9].*extra 2 .*#(13|18)/);
  const flat = parts.filter(p => !p.type);
  const all = [...batches.flat(), ...flat];
  verify(expected, all, shift);
  assert.throws(() => verify(expected, [...flat, ...batches.slice(1).flat()], shift), /missing [1-9]/);
  assert.throws(() => verify(expected, [...all, catalogue], shift), /missing 0, extra 1 .*#13/);
  assert.throws(() => verify(fixture.expected, all, shift), /missing 0, extra 5 /);
  const [a, b, ...rest] = all;
  assert.throws(() => verify(expected, [{ ...a, triangles: a.triangles - 2 }, b, ...rest], shift),
    /expected six triangulated faces/);
  assert.throws(() => verify(expected, [{ ...a, id: b.id }, { ...b, id: a.id }, ...rest], shift),
    /misplaced or wrong class 2/);
  return { batches: batches.length, packed: batches.flat().length };
}
