/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression tests for lazy OPFS `SpatialHierarchy` unpacking:
 * - defers O(N) Map, Set, and non-empty node element array materialization
 *   until first read while keeping all payload validation eager
 * - settles each property to a plain own data descriptor on first read
 * - preserves lookup helper semantics, mutation, reassignment, spread, and
 *   corrupt-payload rejection
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { IfcTypeEnum, type SpatialHierarchy } from '@ifc-lite/data';
import { PayloadPacker } from './opfs-format.js';
import { packSpatialHierarchy, unpackSpatialHierarchy } from './opfs-spatial-codec.js';

function assemblePayload(packer: PayloadPacker): ArrayBuffer {
  const out = new ArrayBuffer(packer.totalBytes);
  const dst = new Uint8Array(out);
  let cursor = 0;
  for (const chunk of packer.chunks) {
    dst.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return out;
}

function isLazyGetter(obj: object, key: string): boolean {
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  return desc !== undefined && typeof desc.get === 'function';
}

function isPlainDataProperty(obj: object, key: string): boolean {
  const desc = Object.getOwnPropertyDescriptor(obj, key);
  return desc !== undefined
    && desc.get === undefined
    && desc.set === undefined
    && desc.writable === true
    && desc.enumerable === true
    && desc.configurable === true;
}

function makeFixtureHierarchy(options: { withOptional?: boolean } = {}): SpatialHierarchy {
  const withOptional = options.withOptional ?? true;
  const byStorey = new Map<number, number[]>([[10, [100, 101]]]);
  const byBuilding = new Map<number, number[]>([[5, [100, 101, 200]]]);
  const bySite = new Map<number, number[]>([[2, [100, 101, 200]]]);
  const bySpace = new Map<number, number[]>([[20, [200]]]);
  const elementToStorey = new Map<number, number>([[100, 10], [101, 10], [200, 10]]);
  const elementToContainer = withOptional
    ? new Map<number, number>([[100, 10], [101, 10], [200, 20]])
    : undefined;

  return {
    project: {
      expressId: 1,
      type: IfcTypeEnum.IfcProject,
      name: 'Project',
      elements: [],
      children: [{
        expressId: 2,
        type: IfcTypeEnum.IfcSite,
        name: 'Site',
        elements: [],
        children: [{
          expressId: 5,
          type: IfcTypeEnum.IfcBuilding,
          name: 'Building',
          elements: [],
          children: [{
            expressId: 10,
            type: IfcTypeEnum.IfcBuildingStorey,
            name: 'Level 1',
            elevation: 3.25,
            elements: [100, 101],
            children: [{
              expressId: 20,
              type: IfcTypeEnum.IfcSpace,
              name: 'Room 101',
              elements: [200],
              children: [],
            }],
          }],
        }],
      }],
    },
    byStorey,
    byBuilding,
    bySite,
    bySpace,
    storeyElevations: new Map([[10, 3.25]]),
    storeyHeights: new Map([[10, 3.0]]),
    elementToStorey,
    ...(elementToContainer ? { elementToContainer } : {}),
    ...(withOptional ? { ambiguousStorey: new Set([101]), reachableSpatialNodes: new Set([1, 2, 5, 10, 20]) } : {}),
    getStoreyElements: (id) => byStorey.get(id) ?? [],
    getStoreyByElevation: () => 10,
    getContainingSpace: (id) => (id === 200 ? 20 : null),
    getPath: () => [],
  };
}

function packAndUnpack(sh: SpatialHierarchy) {
  const packer = new PayloadPacker();
  const meta = packSpatialHierarchy(packer, sh);
  const buffer = assemblePayload(packer);
  const unpacked = unpackSpatialHierarchy(buffer, 0, buffer.byteLength, meta);
  return { buffer, meta, unpacked };
}

describe('opfs-spatial-codec lazy unpacking', () => {
  it('defers Map, Set, and non-empty node element array materialization until first read', () => {
    const { unpacked } = packAndUnpack(makeFixtureHierarchy());
    assert.ok(unpacked);

    for (const key of [
      'byStorey',
      'byBuilding',
      'bySite',
      'bySpace',
      'elementToStorey',
      'elementToContainer',
      'ambiguousStorey',
      'reachableSpatialNodes',
    ]) {
      assert.equal(isLazyGetter(unpacked, key), true, `expected ${key} to stay lazy after unpack`);
    }

    const storeyNode = unpacked.project.children[0].children[0].children[0];
    const spaceNode = storeyNode.children[0];
    assert.equal(isPlainDataProperty(unpacked.project, 'elements'), true);
    assert.equal(isLazyGetter(storeyNode, 'elements'), true);
    assert.equal(isLazyGetter(spaceNode, 'elements'), true);

    assert.deepEqual(unpacked.byStorey.get(10), [100, 101]);
    assert.deepEqual(unpacked.byBuilding.get(5), [100, 101, 200]);
    assert.deepEqual(unpacked.bySite.get(2), [100, 101, 200]);
    assert.deepEqual(unpacked.bySpace.get(20), [200]);
    assert.equal(unpacked.elementToStorey.get(100), 10);
    assert.equal(unpacked.elementToContainer?.get(200), 20);
    assert.equal(unpacked.ambiguousStorey?.has(101), true);
    assert.equal(unpacked.reachableSpatialNodes?.has(20), true);
    assert.deepEqual(storeyNode.elements, [100, 101]);
    assert.deepEqual(spaceNode.elements, [200]);

    for (const key of [
      'byStorey',
      'byBuilding',
      'bySite',
      'bySpace',
      'elementToStorey',
      'elementToContainer',
      'ambiguousStorey',
      'reachableSpatialNodes',
    ]) {
      assert.equal(isPlainDataProperty(unpacked, key), true, `expected ${key} to settle to a plain data property`);
    }
    assert.equal(isPlainDataProperty(storeyNode, 'elements'), true);
    assert.equal(isPlainDataProperty(spaceNode, 'elements'), true);
    assert.equal(unpacked.elementToStorey, unpacked.elementToStorey);
    assert.equal(storeyNode.elements, storeyNode.elements);
  });

  it('lookup helpers only materialize the specific tables they consult', () => {
    const { unpacked } = packAndUnpack(makeFixtureHierarchy());
    assert.ok(unpacked);

    assert.equal(unpacked.getStoreyByElevation(3.25), 10);
    assert.equal(isLazyGetter(unpacked, 'byStorey'), true);
    assert.equal(isLazyGetter(unpacked, 'elementToStorey'), true);
    assert.equal(isLazyGetter(unpacked, 'elementToContainer'), true);
    assert.equal(isLazyGetter(unpacked, 'bySpace'), true);

    const path = unpacked.getPath(100);
    assert.deepEqual(path.map((n) => n.expressId), [1, 2, 5, 10]);
    assert.equal(isLazyGetter(unpacked, 'byStorey'), true);
    assert.equal(isLazyGetter(unpacked, 'byBuilding'), true);
    assert.equal(isLazyGetter(unpacked, 'bySite'), true);
    assert.equal(isLazyGetter(unpacked, 'bySpace'), true);
    assert.equal(isLazyGetter(unpacked, 'elementToStorey'), true);
    assert.equal(isLazyGetter(unpacked, 'elementToContainer'), true);

    assert.equal(unpacked.getContainingSpace(999_999), null);
    assert.equal(isPlainDataProperty(unpacked, 'elementToContainer'), true);
    assert.equal(isLazyGetter(unpacked, 'bySpace'), true);

    assert.equal(unpacked.getContainingSpace(200), 20);
    assert.equal(isPlainDataProperty(unpacked, 'bySpace'), true);
    assert.equal(isLazyGetter(unpacked, 'byStorey'), true);
    assert.equal(isLazyGetter(unpacked, 'elementToStorey'), true);

    assert.deepEqual(unpacked.getStoreyElements(10), [100, 101]);
    assert.equal(isPlainDataProperty(unpacked, 'byStorey'), true);
    assert.equal(isLazyGetter(unpacked, 'byBuilding'), true);
    assert.equal(isLazyGetter(unpacked, 'bySite'), true);
    assert.equal(isLazyGetter(unpacked, 'elementToStorey'), true);
  });

  it('preserves mutation, reassignment, spread, and optional-field omission', () => {
    const { unpacked } = packAndUnpack(makeFixtureHierarchy({ withOptional: false }));
    assert.ok(unpacked);

    assert.equal('elementToContainer' in unpacked, false);
    assert.equal('ambiguousStorey' in unpacked, false);
    assert.equal('reachableSpatialNodes' in unpacked, false);
    assert.equal(unpacked.getContainingSpace(200), 20);

    const replacement = new Map([[777, 10]]);
    unpacked.elementToStorey = replacement;
    assert.equal(unpacked.elementToStorey, replacement);
    assert.equal(isPlainDataProperty(unpacked, 'elementToStorey'), true);

    unpacked.byStorey.set(10, [100, 101, 777]);
    assert.deepEqual(unpacked.getStoreyElements(10), [100, 101, 777]);

    const shallow = { ...unpacked };
    assert.equal(shallow.elementToStorey, replacement);
    assert.deepEqual(shallow.bySite.get(2), [100, 101, 200]);
  });

  it('falls back to bySpace when elementToContainer is deleted before or after materialization, and after re-pack', () => {
    const { unpacked: beforeRead } = packAndUnpack(makeFixtureHierarchy());
    assert.ok(beforeRead);
    assert.equal(isLazyGetter(beforeRead, 'elementToContainer'), true);
    assert.equal(isLazyGetter(beforeRead, 'bySpace'), true);

    delete beforeRead.elementToContainer;
    assert.equal('elementToContainer' in beforeRead, false);
    assert.equal(beforeRead.getContainingSpace(200), 20);
    assert.equal(isPlainDataProperty(beforeRead, 'bySpace'), true);

    const { unpacked: reopenedBefore } = packAndUnpack(beforeRead);
    assert.ok(reopenedBefore);
    assert.equal('elementToContainer' in reopenedBefore, false);
    assert.equal(reopenedBefore.getContainingSpace(200), 20);

    const { unpacked: afterRead } = packAndUnpack(makeFixtureHierarchy());
    assert.ok(afterRead);
    assert.equal(afterRead.elementToContainer?.get(200), 20);
    assert.equal(isPlainDataProperty(afterRead, 'elementToContainer'), true);

    delete afterRead.elementToContainer;
    assert.equal('elementToContainer' in afterRead, false);
    assert.equal(afterRead.getContainingSpace(200), 20);

    const { unpacked: reopenedAfter } = packAndUnpack(afterRead);
    assert.ok(reopenedAfter);
    assert.equal('elementToContainer' in reopenedAfter, false);
    assert.equal(reopenedAfter.getContainingSpace(200), 20);
  });

  it('short-circuits getContainingSpace to null when elementToContainer is present but empty', () => {
    const emptyIndexFixture = makeFixtureHierarchy();
    emptyIndexFixture.elementToContainer = new Map();

    const { unpacked } = packAndUnpack(emptyIndexFixture);
    assert.ok(unpacked);
    assert.equal(isLazyGetter(unpacked, 'elementToContainer'), true);
    assert.equal(isLazyGetter(unpacked, 'bySpace'), true);

    assert.equal(unpacked.getContainingSpace(200), null);
    assert.equal(isPlainDataProperty(unpacked, 'elementToContainer'), true);
    assert.equal(unpacked.elementToContainer?.size, 0);
    assert.equal(isLazyGetter(unpacked, 'bySpace'), true);

    const { unpacked: replaced } = packAndUnpack(makeFixtureHierarchy());
    assert.ok(replaced);
    replaced.elementToContainer = new Map();
    assert.equal(replaced.getContainingSpace(200), null);
    assert.equal(isLazyGetter(replaced, 'bySpace'), true);
  });

  it('eagerly rejects corrupt or out-of-bounds payloads during unpack', () => {
    const packer = new PayloadPacker();
    const meta = packSpatialHierarchy(packer, makeFixtureHierarchy());
    const buffer = assemblePayload(packer);
    const bytes = buffer.byteLength;

    assert.equal(
      unpackSpatialHierarchy(buffer, 0, bytes, { ...meta, nodeElements: [bytes + 4, 4] }),
      null,
    );
    assert.equal(
      unpackSpatialHierarchy(buffer, 0, bytes, {
        ...meta,
        project: { ...meta.project, elStart: 0, elCount: 999_999 },
      }),
      null,
    );
    assert.equal(
      unpackSpatialHierarchy(buffer, 0, bytes, {
        ...meta,
        byStorey: { ...meta.byStorey, counts: [999_999] },
      }),
      null,
    );
    assert.equal(
      unpackSpatialHierarchy(buffer, 0, bytes, {
        ...meta,
        elementToStoreyVals: [meta.elementToStoreyVals[0], meta.elementToStoreyVals[1] + 4],
      }),
      null,
    );
    assert.equal(
      unpackSpatialHierarchy(buffer, 0, bytes, {
        ...meta,
        elementToContainerVals: [bytes + 4, 4],
      }),
      null,
    );
    assert.equal(
      unpackSpatialHierarchy(buffer, 0, bytes, {
        ...meta,
        ambiguousStorey: [bytes + 4, 4],
      }),
      null,
    );
    assert.equal(
      unpackSpatialHierarchy(buffer, 0, bytes, {
        ...meta,
        reachableSpatialNodes: [bytes + 4, 4],
      }),
      null,
    );
  });

  it('round-trips a large hierarchy lazily without materializing until accessed', () => {
    const elementCount = 10_000;
    const storeyCount = 20;
    const byStorey = new Map<number, number[]>();
    const bySpace = new Map<number, number[]>();
    const elementToStorey = new Map<number, number>();
    const elementToContainer = new Map<number, number>();
    const storeyChildren = [];

    for (let s = 0; s < storeyCount; s++) {
      const storeyId = 100 + s;
      const spaceId = 500 + s;
      const elems: number[] = [];
      for (let i = s; i < elementCount; i += storeyCount) {
        const eid = 10_000 + i;
        elems.push(eid);
        elementToStorey.set(eid, storeyId);
        elementToContainer.set(eid, spaceId);
      }
      byStorey.set(storeyId, elems);
      bySpace.set(spaceId, elems);
      storeyChildren.push({
        expressId: storeyId,
        type: IfcTypeEnum.IfcBuildingStorey,
        name: `Storey ${s}`,
        elevation: s * 3.5,
        elements: elems,
        children: [],
      });
    }

    const large: SpatialHierarchy = {
      project: {
        expressId: 1,
        type: IfcTypeEnum.IfcProject,
        name: 'Large Project',
        elements: [],
        children: storeyChildren,
      },
      byStorey,
      byBuilding: new Map(),
      bySite: new Map(),
      bySpace,
      storeyElevations: new Map(storeyChildren.map((s) => [s.expressId, s.elevation])),
      storeyHeights: new Map(),
      elementToStorey,
      elementToContainer,
      getStoreyElements: (id) => byStorey.get(id) ?? [],
      getStoreyByElevation: () => null,
      getContainingSpace: () => null,
      getPath: () => [],
    };

    const { unpacked } = packAndUnpack(large);
    assert.ok(unpacked);

    assert.equal(isLazyGetter(unpacked, 'elementToStorey'), true);
    assert.equal(isLazyGetter(unpacked, 'elementToContainer'), true);
    assert.equal(isLazyGetter(unpacked, 'byStorey'), true);
    assert.equal(isLazyGetter(unpacked, 'bySpace'), true);
    assert.equal(isLazyGetter(unpacked.project.children[0], 'elements'), true);

    assert.equal(unpacked.elementToStorey.size, elementCount);
    assert.equal(unpacked.elementToStorey.get(10_000), 100);
    assert.equal(unpacked.elementToStorey.get(19_999), 119);
    assert.equal(unpacked.elementToContainer?.size, elementCount);
    assert.equal(unpacked.getContainingSpace(19_999), 519);
    assert.equal(unpacked.project.children[0].elements.length, elementCount / storeyCount);
  });
});
