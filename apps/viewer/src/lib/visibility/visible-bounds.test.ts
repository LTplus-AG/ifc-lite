/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #5884: Fit All frames what is visible. Two boxes 1 km apart; hiding,
 * isolating or hiding the model of one of them must shrink the framed box to
 * the other. With nothing filtered it stays the outlier-trimmed whole-scene
 * box (#1394).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fixtureModel } from '@/test/store-fixture.js';
import type { FederatedModel } from '@/store';
import type { BoundingBox3D } from '@/utils/viewportUtils';
import { modelHiddenEntities } from './model-hidden-entities.js';
import { combineEntityBounds, fitAllBounds, hiddenModelIds, instancedPassDrawn, noModelShown, type FitAllInput } from './visible-bounds.js';

const box = (x: number, y = 0): BoundingBox3D => ({ min: { x, y, z: 0 }, max: { x: x + 1, y: y + 1, z: 1 } });
const span = (x0: number, x1: number, y1 = 1): BoundingBox3D => ({ min: { x: x0, y: 0, z: 0 }, max: { x: x1, y: y1, z: 1 } });

// A building of 300 elements on a 30 x 10 grid (x 0..30, y 0..10, ids 1..300),
// a far wing of 300 more 1 km east (ids 1001..1300, instanced), and one stray
// element 50 km out (id 9999).
const BOXES = new Map<number, BoundingBox3D>();
for (let i = 0; i < 300; i++) BOXES.set(1 + i, box(i % 30, Math.floor(i / 30)));
for (let i = 0; i < 300; i++) BOXES.set(1001 + i, box(1000 + (i % 30), Math.floor(i / 30)));
BOXES.set(9999, box(50_000));
const BUILDING = [...Array(300)].map((_, i) => 1 + i);
const WING = [...Array(300)].map((_, i) => 1001 + i);
const BUILDING_BOX = span(0, 30, 10);
const WHOLE: BoundingBox3D = { min: { x: -7, y: -7, z: -7 }, max: { x: 7, y: 7, z: 7 } };
const NONE = new Set<number>();
const meshes = (...ids: number[]) => ids.map((expressId) => ({ expressId }));

function fit(over: Partial<FitAllInput>): BoundingBox3D | null {
  return fitAllBounds({
    meshes: meshes(...BUILDING, 9999),
    instancedIds: WING,
    instancedDrawn: true,
    typeOf: () => undefined,
    boundsOf: (id) => BOXES.get(id) ?? null,
    visibility: { hidden: NONE, isolated: null },
    wholeScene: WHOLE,
    ...over,
  });
}

describe('fitAllBounds (#5884)', () => {
  it('nothing filtered: building and wing, the stray element trimmed away (#1394)', () => {
    assert.deepEqual(fit({}), span(0, 1030, 10));
  });

  it('hidden elements are left out, flat and instanced, and the tail stays trimmed', () => {
    assert.deepEqual(fit({ visibility: { hidden: new Set(WING), isolated: null } }), BUILDING_BOX);
    assert.deepEqual(
      fit({ visibility: { hidden: new Set([BUILDING[0]]), isolated: null } }),
      span(0, 1030, 10),
      'hiding one element does not bring the stray tail back',
    );
  });

  it('frames only the isolation (storey / class filter / isolate)', () => {
    assert.deepEqual(fit({ visibility: { hidden: NONE, isolated: new Set(WING) } }), span(1000, 1030, 10));
  });

  it('isolating the stray element itself frames it', () => {
    assert.deepEqual(fit({ visibility: { hidden: NONE, isolated: new Set([9999]) } }), box(50_000));
  });

  it('frames visible Gaussian capture centres alone or with IFC, never the empty fallback (#8565)', () => {
    const capture = span(-40, -20, 4);
    assert.deepEqual(fit({ meshes: [], instancedIds: [], captures: capture }), capture, 'a capture-only scene frames the capture');
    assert.deepEqual(fit({ meshes: [], instancedIds: [], captures: null }), WHOLE, 'no visible capture keeps the load-time box');
    assert.deepEqual(fit({ meshes: meshes(...BUILDING), instancedIds: [], captures: capture }), span(-40, 30, 10));
  });

  it('#12979 Home and Fit All frame a GPU-only snapshot and a flat-only addition together', () => {
    const added = { meshes: meshes(...BUILDING), instancedIds: [] };
    assert.deepEqual(fit({ ...added, directSnapshotBounds: span(1000, 1030) }), span(0, 1030, 10));
    assert.deepEqual(fit({ ...added, directSnapshotBounds: span(1000, 1040), untrimmed: true }), span(0, 1040, 10));
    assert.deepEqual(fit({
      ...added,
      directSnapshotBounds: span(1000, 1030),
      visibility: { hidden: NONE, isolated: new Set([BUILDING[0]]) },
    }), box(0), 'Fit All still frames an isolated flat entity');
  });

  it('with N=2 models, a hidden far-away model B is not framed, its instanced occurrences too', () => {
    const a = fixtureModel('a', { idOffset: 0 });
    const b = { ...fixtureModel('b', { idOffset: 1000 }), visible: false };
    // B's flat meshes are already dropped from the drawn list; its instanced
    // occurrences are still in the scene.
    b.geometryResult = {
      instancedGeometryAabbs: new Map(WING.map((id) => [id, {}])),
    } as unknown as FederatedModel['geometryResult'];
    const hidden = modelHiddenEntities(new Map([['a', a], ['b', b]]), new Set(), (m, id) => (m === 'b' ? id + 1000 : id));
    assert.deepEqual(fit({ meshes: meshes(...BUILDING), visibility: { hidden, isolated: null } }), BUILDING_BOX);
  });

  it('a hidden model with flat meshes only is not framed, whatever the load-time box spans', () => {
    assert.deepEqual(fit({ meshes: meshes(...BUILDING), instancedIds: [], wholeScene: span(0, 9001) }), BUILDING_BOX);
  });

  it('a model moved after load is framed where it now is (placed bounds, no cached box)', () => {
    // The wing moved 500 m further east; boundsOf reports placed bounds.
    const moved = (id: number) => {
      const b = BOXES.get(id) ?? null;
      if (!b || id < 1001 || id > 1300) return b;
      return { min: { ...b.min, x: b.min.x + 500 }, max: { ...b.max, x: b.max.x + 500 } };
    };
    assert.deepEqual(fit({ boundsOf: moved }), span(0, 1530, 10));
  });

  it('leaves coordination-marker proxies out, flat and instanced, as the load-time fit does (#5633)', () => {
    // Two small proxy markers ~0.6 building lengths east: one flat mesh, one
    // instanced occurrence whose class comes from the store.
    const markers = new Map<number, BoundingBox3D>([[7001, box(49)], [7002, box(50)]]);
    const boundsOf = (id: number) => markers.get(id) ?? BOXES.get(id) ?? null;
    const input = {
      meshes: [...meshes(...BUILDING), { expressId: 7001, ifcType: 'IfcBuildingElementProxy' }],
      instancedIds: [7002],
      boundsOf,
    };
    assert.deepEqual(fit({ ...input, typeOf: () => 'IfcBuildingElementProxy' }), BUILDING_BOX);
    // A lamp post there is typed as what it is, so it stays framed.
    assert.deepEqual(
      fit({ ...input, meshes: [...meshes(...BUILDING), { expressId: 7001, ifcType: 'IfcLamp' }], typeOf: () => 'IfcLamp' }),
      span(0, 51, 10),
    );
  });

  it('Types view: the undrawn instanced occurrences are not framed', () => {
    assert.deepEqual(fit({ instancedDrawn: false }), BUILDING_BOX);
  });

  it('falls back to the load-time box when nothing visible has bounds', () => {
    assert.deepEqual(fit({ visibility: { hidden: NONE, isolated: new Set([424242]) } }), WHOLE);
  });

  it('ignores a non-finite box instead of framing garbage', () => {
    const bad = (id: number) => (id === 1 ? box(Number.NaN) : id === 2 ? box(0) : null);
    assert.deepEqual(fit({ meshes: meshes(1, 2, 3), instancedIds: [], boundsOf: bad, visibility: { hidden: NONE, isolated: new Set([1, 2]) } }), box(0));
  });

  it('the instanced pass is hidden only in the Types view of a model with a type library', () => {
    assert.equal(instancedPassDrawn({ hasTypeGeometry: true, typeViewMode: 'types' }), false);
    assert.equal(instancedPassDrawn({ hasTypeGeometry: true, typeViewMode: 'model' }), true);
    assert.equal(instancedPassDrawn({ hasTypeGeometry: false, typeViewMode: 'types' }), true);
  });
});

describe('Home and Fit All over a federation (#11813)', () => {
  it("leave out a hidden model entirely, flat and instanced alike, also for Home's untrimmed fit", () => {
    // Model 2 owns the flat stray element (9999) and the instanced wing (1001..1300); it is hidden.
    const inHiddenModel = hiddenModelIds([{ visible: true, idOffset: 0, maxExpressId: 999 }, { visible: false, idOffset: 1000, maxExpressId: 9000 }]);
    for (const untrimmed of [false, true]) {
      assert.deepEqual(fit({ inHiddenModel, untrimmed, visibility: { hidden: NONE, isolated: null } }), BUILDING_BOX, `untrimmed ${untrimmed}`);
    }
    // Shown again: Home frames all of it, flat stray included.
    assert.deepEqual(fit({ untrimmed: true }), span(0, 50_001, 10));
  });

  it("leave out a hidden model's instanced elements, which the scene does not draw", () => {
    // The wing (1001..1300) is model 2's instanced part; model 2 is hidden.
    const inHiddenModel = hiddenModelIds([{ visible: true, idOffset: 0, maxExpressId: 999 }, { visible: false, idOffset: 1000, maxExpressId: 400 }]);
    assert.deepEqual(fit({ inHiddenModel }), BUILDING_BOX);
    assert.equal(hiddenModelIds([{ visible: true, idOffset: 0, maxExpressId: 9 }]), undefined, 'no hidden model, no filter');
  });

  it('untrimmed keeps a far element a trimmed fit would drop: Home frames every model', () => {
    assert.deepEqual(fit({ untrimmed: true }), span(0, 50_001, 10));
  });

  it('untrimmed past the sane span falls back to the trimmed federation box, not the load-time box alone', () => {
    const far = new Map(BOXES); far.set(9999, box(500_000));
    assert.deepEqual(fit({ untrimmed: true, boundsOf: (id) => far.get(id) ?? null }), span(0, 1030, 10));
  });
});

describe('nothing shown (#11813 review)', () => {
  const allHidden = hiddenModelIds([{ visible: false, idOffset: 0, maxExpressId: 9_999 }]);
  it('every model hidden: no box at all, so Fit All and Home leave the camera where it is', () => {
    assert.equal(fit({ inHiddenModel: allHidden }), null);
    assert.equal(fit({ inHiddenModel: allHidden, untrimmed: true }), null);
  });
  it('every model hidden with no geometry left to count (meshes released, instanced pass off): still no box (#11813 review)', () => {
    const noModels = noModelShown([{ visible: false }, { visible: false }]);
    assert.equal(fit({ meshes: [], instancedDrawn: false, noModelShown: noModels }), null);
    assert.equal(noModelShown([{ visible: false }, { visible: true }]), false);
    assert.equal(noModelShown([]), false, 'no model loaded is not "all hidden"');
  });

  it('a shown model whose elements have no bounds yet still falls back to the load-time box', () => {
    assert.deepEqual(fit({ boundsOf: () => null }), WHOLE);
  });

  it('frames only visible GPU-tessellated entities when a distant GPU entity is hidden, and hides them in Types view', () => {
    const gpuBoxes = new Map<number, ReturnType<typeof box>>([[501, box(0, 10)], [502, box(50_000, 1)]]);
    assert.deepEqual(
      fit({
        meshes: [],
        instancedIds: [],
        instancedDrawn: true,
        gpuEntityIds: [501, 502],
        boundsOf: (id) => gpuBoxes.get(id) ?? null,
        visibility: { hidden: new Set([502]), isolated: null },
      }),
      box(0, 10),
    );
    // Types view (`instancedDrawn: false`) hides class-0 GPU entities alongside instanced occurrences.
    assert.deepEqual(
      fit({
        meshes: [{ expressId: 1, ifcType: 'IfcWallType' }],
        instancedIds: [],
        instancedDrawn: false,
        gpuEntityIds: [501, 502],
        boundsOf: (id) => (id === 1 ? box(20, 2) : gpuBoxes.get(id) ?? null),
        visibility: { hidden: new Set(), isolated: null },
      }),
      box(20, 2),
    );
  });

  it('unions flat, instanced, and GPU-tessellated bounds for mixed-piece entities (#13182)', () => {
    const flatPiece = box(0, 0);
    const instancedPiece = box(5, 2);
    const gpuPiece = box(25, 4);
    assert.equal(combineEntityBounds(null, undefined, null), null);
    assert.deepEqual(
      combineEntityBounds(flatPiece, null, gpuPiece),
      { min: { x: 0, y: 0, z: 0 }, max: { x: 26, y: 5, z: 1 } },
      'non-null flat bounds must not hide a farther GPU piece on the same entity',
    );
    assert.deepEqual(
      combineEntityBounds(flatPiece, instancedPiece, gpuPiece),
      { min: { x: 0, y: 0, z: 0 }, max: { x: 26, y: 5, z: 1 } },
    );
    assert.deepEqual(
      fit({
        meshes: [{ expressId: 77, ifcType: 'IfcWall' }],
        instancedIds: [],
        instancedDrawn: true,
        gpuEntityIds: [77],
        boundsOf: (id) => (id === 77 ? combineEntityBounds(flatPiece, null, gpuPiece) : null),
        visibility: { hidden: new Set(), isolated: null },
      }),
      { min: { x: 0, y: 0, z: 0 }, max: { x: 26, y: 5, z: 1 } },
    );
  });
});
