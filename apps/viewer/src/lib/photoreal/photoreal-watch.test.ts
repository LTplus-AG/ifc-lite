/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SectionPlane } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';
import { photorealBlocker, photorealContentKey, photorealSceneSignature } from './photoreal-watch';

const noShift = { x: 0, y: 0 };
const plane = (enabled: boolean): SectionPlane => ({ axis: 'down', position: 50, enabled } as SectionPlane);

describe('photorealContentKey', () => {
  it('is stable while geometry and visibility are unchanged', () => {
    const hidden = new Set([1, 2]);
    assert.equal(photorealContentKey({ hiddenIds: hidden, isolatedIds: null }, 7), photorealContentKey({ hiddenIds: hidden, isolatedIds: null }, 7));
  });

  it('changes when geometry, the hidden set or the isolated set changes', () => {
    const hidden = new Set([1, 2]);
    const base = photorealContentKey({ hiddenIds: hidden, isolatedIds: null }, 7);
    assert.notEqual(photorealContentKey({ hiddenIds: hidden, isolatedIds: null }, 8), base, 'a model loaded or unloaded');
    assert.notEqual(photorealContentKey({ hiddenIds: new Set([1, 2]), isolatedIds: null }, 7), base, 'the store replaced the set');
    hidden.add(3);
    assert.notEqual(photorealContentKey({ hiddenIds: hidden, isolatedIds: null }, 7), base, 'an id was added in place');
    hidden.delete(3);
    assert.notEqual(photorealContentKey({ hiddenIds: hidden, isolatedIds: new Set([4]) }, 7), base, 'isolation started');
    assert.notEqual(photorealContentKey({ hiddenIds: hidden, isolatedIds: new Set() }, 7), base, 'an empty isolation hides everything');
  });
});

describe('photorealBlocker', () => {
  it('allows a plain view', () => {
    assert.equal(photorealBlocker({ sectionPlane: plane(false), extraSectionPlanes: [plane(false)] }, noShift), null);
  });

  it('refuses any active section plane or box, which the path tracer cannot cut yet', () => {
    assert.equal(photorealBlocker({ sectionPlane: plane(true) }, noShift), 'section');
    assert.equal(photorealBlocker({ extraSectionPlanes: [plane(false), plane(true)] }, noShift), 'section');
    assert.equal(photorealBlocker({ clipBox: { min: [0, 0, 0], max: [1, 1, 1], enabled: true } }, noShift), 'section');
  });

  it('refuses a shifted lens (two-point perspective), which MuTracer cannot project', () => {
    assert.equal(photorealBlocker({}, { x: 0, y: 0.2 }), 'lens-shift');
  });
});

describe('photorealBlocker world context', () => {
  it('refuses the Cesium world context before anything else', () => {
    assert.equal(photorealBlocker({}, noShift, true), 'world');
    assert.equal(photorealBlocker({ sectionPlane: plane(true) }, noShift, true), 'world');
    assert.equal(photorealBlocker({}, noShift, false), null);
  });
});

describe('photorealSceneSignature', () => {
  const piece = (expressId: number, x: number): MeshData => ({
    expressId, ifcType: 'IfcWall', positions: new Float32Array([x, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), color: [0.5, 0.5, 0.5, 1],
  } as MeshData);
  const source = (pieces: MeshData[]) => ({ forEachMeshData: (visit: (md: MeshData) => void) => pieces.forEach(visit) });
  const all = { hiddenIds: new Set<number>(), isolatedIds: null };

  it('matches for the same visible scene, so a no-op geometry event skips the rebuild', () => {
    assert.equal(photorealSceneSignature(source([piece(1, 0), piece(2, 5)]), all), photorealSceneSignature(source([piece(1, 0), piece(2, 5)]), all));
  });

  it('differs when a piece is hidden, added or moved', () => {
    const base = photorealSceneSignature(source([piece(1, 0), piece(2, 5)]), all);
    assert.notEqual(photorealSceneSignature(source([piece(1, 0), piece(2, 5)]), { hiddenIds: new Set([2]), isolatedIds: null }), base);
    assert.notEqual(photorealSceneSignature(source([piece(1, 0), piece(2, 5), piece(3, 9)]), all), base);
    assert.notEqual(photorealSceneSignature(source([piece(1, 0), piece(2, 6)]), all), base);
  });
});
