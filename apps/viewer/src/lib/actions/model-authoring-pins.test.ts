/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseReplacementPin, parseSplitSnapshot } from './model-authoring-pins';
import { parseSizeParams } from './model-authoring-size-params';

// #13379: these parsers used to cast their checked JSON to the full native
// snapshot type. They now type only what they check, so the summary fields a
// review row reads must be real numbers, and nothing else is dropped from the
// pin that is compared whole with the current native read.
const placement = { frame: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } };
const wall = { ok: true, kind: 'wall', storeyId: 7, placement,
  chain: { startPointId: 11, startCoordinates: [0, 0, 0], wallLength: 4, height: 3, thickness: .2, direction: [1, 0, 0] } };
const linear = { ok: true, kind: 'linear', storeyId: 7, placement,
  chain: { startCoordinates: [0, 0, 0], depth: 5, profileWidth: .2, profileHeight: .4, axisDirection: [0, 0, 1] } };
const slab = { ok: true, kind: 'slab', storeyId: 7, placement,
  chain: { footprint: [[0, 0], [4, 0], [4, 3]], thickness: .25, baseElevation: 0, extrusionUp: true } };

describe('parseSplitSnapshot (#13379)', () => {
  it('keeps every pinned field, and adds no absent profile, for the whole-pin comparison', () => {
    for (const pin of [wall, linear, slab]) assert.deepEqual(parseSplitSnapshot(structuredClone(pin), 'expected'), pin);
  });

  for (const [kind, pin, dimensions] of [
    ['wall', wall, ['wallLength', 'height', 'thickness']],
    ['linear', linear, ['depth', 'profileWidth', 'profileHeight']],
    ['slab', slab, ['thickness']],
  ] as const) {
    for (const dimension of dimensions) {
      it(`refuses a ${kind} pin with a non-number ${dimension}`, () => {
        const bad = { ...pin, chain: { ...pin.chain, [dimension]: '0' } };
        assert.throws(() => parseSplitSnapshot(bad, 'expected'), /full canonical native split shape/);
      });
    }
  }

  for (const pin of [wall, linear]) {
    it(`refuses ${pin.kind} coordinates with a missing or non-number coordinate`, () => {
      for (const startCoordinates of [[0, 0], [0, '0', 0]]) {
        assert.throws(() => parseSplitSnapshot({ ...pin, chain: { ...pin.chain, startCoordinates } }, 'expected'),
          /full canonical native split shape/);
      }
    });

    it(`refuses ${pin.kind} coordinates containing infinity`, () => {
      assert.throws(() => parseSplitSnapshot({ ...pin, chain: { ...pin.chain, startCoordinates: [0, Infinity, 0] } }, 'expected'),
        /full canonical native split shape/);
    });
  }

  it('rejects non-primitive split profile display fields before review (#13818)', () => {
    for (const profile of [{ Type: { toString: null } }, { Type: 'I', XDim: [{ toString: null }] }]) {
      const pin = { ...linear, chain: { ...linear.chain, profile } };
      assert.throws(() => parseSplitSnapshot(pin, 'expected'), /full canonical native split shape/);
    }
  });

  it('preserves primitive split profile display fields for review and comparison (#13818)', () => {
    const profile = { Type: 'I', XDim: .2, Flag: false, Optional: null };
    const pin = { ...linear, chain: { ...linear.chain, profile } };
    assert.deepEqual(parseSplitSnapshot(structuredClone(pin), 'expected'), pin);
  });

  it('refuses a linear profile that is not a record', () => {
    assert.throws(() => parseSplitSnapshot({ ...linear, chain: { ...linear.chain, profile: 'I' } }, 'expected'),
      /full canonical native split shape/);
  });
});

describe('parseReplacementPin (#13379)', () => {
  const pin = { record: { type: 'IFCWALL', attributes: ['guid', null, 'Wall'] }, shape: { kind: 'unavailable', reason: 'x' }, companions: [],
    revision: 3, placement, storeyId: 7, materials: [], types: [{ expressId: 9, record: { type: 'IFCWALLTYPE', attributes: ['t', null, 'Type'] } }] };

  it('returns the complete copied pin, not a reduced one', () => {
    assert.deepEqual(parseReplacementPin(structuredClone(pin), 'op'), pin);
  });

  const withTypeAttributes = (attributes: unknown[]) => ({
    ...pin, types: [{ expressId: 9, record: { type: 'IFCWALLTYPE', attributes } }],
  });

  it('rejects non-primitive replacement type names before review (#13818)', () => {
    for (const name of [{ toString: null }, [{ toString: null }]]) {
      assert.throws(() => parseReplacementPin(withTypeAttributes(['t', null, name]), 'op'),
        /complete nativeReplacementExpected evidence/);
    }
  });

  it('preserves primitive and absent type names, and nested evidence outside the display slot (#13818)', () => {
    for (const attributes of [
      ['t', null], ['t', null, null], ['t', null, 0], ['t', null, false],
      ['t', null, 'Type', null, ['#7']],
    ]) {
      const expected = withTypeAttributes(attributes);
      assert.deepEqual(parseReplacementPin(structuredClone(expected), 'op'), expected);
    }
  });

  it('refuses a type pin the review summary cannot read', () => {
    for (const types of [[{ expressId: 9 }], [{ record: { type: 'IFCWALLTYPE' } }], ['IFCWALLTYPE']]) {
      assert.throws(() => parseReplacementPin({ ...pin, types }, 'op'), /complete nativeReplacementExpected evidence/);
    }
  });
});

describe('parseSizeParams (#13379)', () => {
  it('rejects an array size kind instead of coercing it to linear (#13816)', () => {
    assert.throws(() => parseSizeParams({ kind: ['linear'], length: 0.1 }, 'm', 'size', false),
      /state the native size kind wall, slab or linear/);
  });

  it('builds the expected size of its kind, and a patch with only the changed dimensions', () => {
    assert.deepEqual(parseSizeParams({ kind: 'linear', length: 2000, width: 200, cross: 400, profiled: true }, 'mm', 'expected', true),
      { kind: 'linear', length: 2000, width: 200, cross: 400, profiled: true });
    assert.deepEqual(parseSizeParams({ kind: 'linear', length: 2500, fixed: 'end' }, 'mm', 'size', false), { kind: 'linear', length: 2500, fixed: 'end' });
    assert.deepEqual(parseSizeParams({ kind: 'wall', thickness: .3 }, 'm', 'size', false), { kind: 'wall', thickness: .3 });
    assert.throws(() => parseSizeParams({ kind: 'linear', width: 200, fixed: 'end' }, 'mm', 'size', false), /fixed needs a changed length/);
  });
});
