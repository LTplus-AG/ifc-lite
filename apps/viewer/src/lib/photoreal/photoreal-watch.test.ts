/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MeshData } from '@ifc-lite/geometry';
import type { SectionPlane } from '@ifc-lite/renderer';
import { hasPhotorealEntity, PhotorealContentWatch, photorealBlocker, photorealContentKey } from './photoreal-watch';

const plane = (enabled: boolean): SectionPlane => ({ axis: 'down', position: 50, enabled } as SectionPlane);

describe('photorealContentKey', () => {
  it('is stable while geometry and visibility are unchanged', () => {
    const hidden = new Set([1, 2]);
    assert.equal(photorealContentKey({ hiddenIds: hidden, isolatedIds: null }, 7), photorealContentKey({ hiddenIds: hidden, isolatedIds: null }, 7));
  });

  for (const field of ['hiddenIds', 'isolatedIds'] as const) {
    it(`invalidates a rendered image after an in-place ${field} swap (#12386)`, () => {
      const ids = new Set([1]);
      const frame = { [field]: ids };
      const watch = new PhotorealContentWatch();
      watch.update(frame, 7, () => true);
      const originalKey = watch.key;

      ids.delete(1);
      ids.add(2);

      assert.notEqual(photorealContentKey(frame, 7), originalKey);
      assert.equal(watch.update(frame, 7, () => true), false);
      assert.equal(photorealContentKey(frame, 7), watch.key);
    });
  }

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
    assert.equal(photorealBlocker({ sectionPlane: plane(false), extraSectionPlanes: [plane(false)] }), null);
  });

  it('allows active section planes, clip boxes and terrain clip (#12386)', () => {
    assert.equal(photorealBlocker({ terrainClipY: 0 }), null);
    assert.equal(photorealBlocker({ sectionPlane: plane(true) }), null);
    assert.equal(photorealBlocker({ extraSectionPlanes: [plane(false), plane(true)] }), null);
    assert.equal(photorealBlocker({ clipBox: { min: [0, 0, 0], max: [1, 1, 1], enabled: true } }), null);
  });

  it('tracks section, clip box, terrain clip and colour overrides in photorealContentKey (#12386)', () => {
    const base = photorealContentKey({}, 7);
    assert.notEqual(photorealContentKey({ sectionPlane: plane(true) }, 7), base);
    assert.notEqual(
      photorealContentKey({ sectionPlane: { ...plane(true), position: 60 } }, 7),
      photorealContentKey({ sectionPlane: plane(true) }, 7),
    );
    assert.notEqual(photorealContentKey({ clipBox: { min: [0, 0, 0], max: [1, 1, 1], enabled: true } }, 7), base);
    const boxKey = (x: number) => photorealContentKey({ clipBox: { min: [x, 0, 0], max: [1, 1, 1], enabled: true } }, 7);
    assert.notEqual(boxKey(0), boxKey(0.00004), 'submillimetre clip-box edits invalidate Render (#13025)');
    const box = { clipBox: { min: [0, 0, 0] as [number, number, number], max: [1, 1, 1] as [number, number, number], enabled: true } };
    assert.equal(photorealContentKey(box, 7), photorealContentKey({ ...box, buildingRotation: 1 }, 7));
    const side = { sectionPlane: { ...plane(true), axis: 'side' as const } };
    assert.notEqual(photorealContentKey(side, 7), photorealContentKey({ ...side, buildingRotation: 1 }, 7));

    const section = { sectionPlane: plane(true), sectionExcludedIds: new Set([42]) };
    const sectionKey = photorealContentKey(section, 7);
    section.sectionExcludedIds.add(43);
    assert.notEqual(photorealContentKey(section, 7), sectionKey, 'editing section exemptions invalidates the image (#13025)');


    assert.notEqual(photorealContentKey({ terrainClipY: 0 }, 7), base);
    const overrides = new Map<number, readonly [number, number, number, number]>([[1, [1, 0, 0, 1]]]);
    assert.notEqual(photorealContentKey({}, 7, overrides), base);
    const initialOverrideKey = photorealContentKey({}, 7, overrides);
    overrides.set(1, [1, 0, 0, 0.95]);
    const updatedOverrideKey = photorealContentKey({}, 7, overrides);
    assert.notEqual(updatedOverrideKey, initialOverrideKey);
    overrides.delete(1);
    overrides.set(2, [1, 0, 0, 0.95]);
    assert.notEqual(photorealContentKey({}, 7, overrides), updatedOverrideKey);

    const watch = new PhotorealContentWatch();
    watch.update({}, 7, () => true);
    assert.equal(watch.update({ sectionPlane: plane(true) }, 7, () => true), false);
    assert.equal(watch.update({ sectionPlane: plane(true) }, 7, () => true, overrides), false);
    const replacement = new Map([...overrides].map(([id, color]) => [id, [...color] as [number, number, number, number]]));
    assert.equal(watch.update({ sectionPlane: plane(true) }, 7, () => true, replacement), true, 'equivalent cloned overrides preserve the image (#13025)');
    replacement.get(2)![3] = 0.8;
    assert.equal(watch.update({ sectionPlane: plane(true) }, 7, () => true, replacement), false, 'editing a cloned tuple still invalidates the image');

  });

});

describe('photorealBlocker world context', () => {
  it('refuses the Cesium world context before anything else', () => {
    assert.equal(photorealBlocker({}, true), 'world');
    assert.equal(photorealBlocker({ sectionPlane: plane(true) }, true), 'world');
    assert.equal(photorealBlocker({}, false), null);
  });
});

describe('PhotorealContentWatch effective visibility (#12609)', () => {
  it('keeps the image when the edit hides an element the isolation already hides', () => {
    const watch = new PhotorealContentWatch();
    const isolatedIds = new Set([1]);
    watch.update({ hiddenIds: new Set(), isolatedIds }, 7, () => true);
    assert.equal(watch.update({ hiddenIds: new Set([2]), isolatedIds }, 7, () => true), true);
  });

  it('drops the image when the edit hides an isolated element', () => {
    const watch = new PhotorealContentWatch();
    const isolatedIds = new Set([1]);
    watch.update({ hiddenIds: new Set(), isolatedIds }, 7, () => true);
    assert.equal(watch.update({ hiddenIds: new Set([1]), isolatedIds }, 7, () => true), false);
  });

  it('keeps the image when isolation drops an element that is hidden anyway', () => {
    const watch = new PhotorealContentWatch();
    const hiddenIds = new Set([2]);
    watch.update({ hiddenIds, isolatedIds: new Set([1, 2]) }, 7, () => true);
    assert.equal(watch.update({ hiddenIds, isolatedIds: new Set([1]) }, 7, () => true), true);
  });
});

describe('hasPhotorealEntity (#12609)', () => {
  const piece = (fields: Partial<MeshData>): MeshData => ({
    expressId: 5, positions: new Float32Array(9), normals: new Float32Array(9), indices: new Uint32Array(3), color: [1, 1, 1, 1], ...fields,
  });
  const scene = (pieces: MeshData[]) => ({
    hasMeshData: () => pieces.length > 0,
    isInstancedEntity: () => false,
    getMeshDataPieceList: () => pieces,
    getMeshDataPieces: () => assert.fail('extracts merged geometry for a metadata check'),
  });
  const space = () => 'IFCSPACE';

  it('reads stored piece types without extracting merged batches', () => {
    assert.equal(hasPhotorealEntity(scene([piece({ ifcType: 'IfcWall' })]), 5, space), true);
    assert.equal(hasPhotorealEntity(scene([piece({ ifcType: 'IfcSpace' })]), 5, space), false);
  });

  it('ignores the representative type of a merged batch', () => {
    const merged = piece({ ifcType: 'IfcWall', entityIds: new Uint32Array([5, 5, 5]) });
    assert.equal(hasPhotorealEntity(scene([merged]), 5, space), false);
  });

  it('counts any owner whose own type Render traces', () => {
    assert.equal(hasPhotorealEntity(scene([piece({ ifcType: 'IfcSpace' })]), 5, () => 'IFCWALL'), true);
  });
});
