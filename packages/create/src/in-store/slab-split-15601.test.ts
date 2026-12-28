/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { IfcCreator } from '../ifc-creator.js';
import { deriveAuthoredBaseQuantities, deriveBaseQuantitySet } from './base-quantities.js';
import { addBeamToStore } from './beam.js';
import { readElementSizeInStore, setElementSizeInStore } from './element-size-edit.js';
import { splitElementInStore } from './element-split.js';
import { polygonArea } from './polygon-2d.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import { addSlabToStore } from './slab.js';
import { addWallToStore } from './wall.js';
import { readWallJoinTarget } from './wall-join-read.js';
import { readLinearBodyMeasures, resolveLinearElementChain } from './edit/linear-element-edit.js';
import { asExpressIdRef, readAttributes } from './edit/placement-core.js';
import { clipPolygonByLine, type Point2D } from './edit/polygon-clip.js';
import { resolveSlabEditChain } from './edit/slab-edit.js';
import { resolveSplitTarget } from './edit/split-target.js';
import { resolveWallEditChain } from './edit/wall-edit.js';

interface Session {
  store: IfcDataStore;
  view: MutablePropertyView;
  editor: StoreEditor;
  storeyId: number;
  anchor: ReturnType<typeof resolveSpatialAnchor>;
}

async function parseIfc(content: string): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(content);
  return new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
}

async function createSession(): Promise<Session> {
  const creator = new IfcCreator({ Name: 'SlabSplitRegression', Schema: 'IFC4' });
  const storeyId = creator.addIfcBuildingStorey({ Name: 'GF', Elevation: 0 });
  const store = await parseIfc(creator.toIfc().content);
  const view = new MutablePropertyView(null, 'm');
  view.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
  view.setQuantityExtractor((id, asking, occurrence) => {
    const own = extractQuantitiesOnDemand(store, id);
    return own.length > 0 ? own : deriveAuthoredBaseQuantities(store, asking, occurrence);
  });
  const editor = new StoreEditor(store, view);
  return { store, view, editor, storeyId, anchor: resolveSpatialAnchor(store, storeyId, view) };
}

function snapshot(view: MutablePropertyView) {
  return structuredClone({
    entities: [...view.getNewEntities()].sort((a, b) => a.expressId - b.expressId),
    mutations: view.getMutations(),
    next: view.peekNextExpressId(),
  });
}

function bounds2D(points: readonly Point2D[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
}

describe('#15601 concave U-shaped slab split refusal and simple concave parity', () => {
  const uShape: Point2D[] = [
    [0, 0], [6, 0], [6, 6], [4, 6], [4, 2], [2, 2], [2, 6], [0, 6],
  ];

  it('refuses a horizontal cut across the two arms of a U-shaped polygon and at its notch bottom', () => {
    const acrossArms = clipPolygonByLine(uShape, [0, 3], [6, 3]);
    expect(acrossArms.ok).toBe(false);

    const atNotch = clipPolygonByLine(uShape, [0, 2], [6, 2]);
    expect(atNotch.ok).toBe(false);

    const diagonalArms = clipPolygonByLine(uShape, [0, 2.5], [6, 3.5]);
    expect(diagonalArms.ok).toBe(false);
  });

  it('refuses splitting a U-shaped slab across both arms atomically without leaving partial writes', async () => {
    const s = await createSession();
    const slab = addSlabToStore(s.editor, s.anchor, {
      Profile: 'polygon',
      OuterCurve: uShape,
      Thickness: 0.2,
    });
    const before = snapshot(s.view);
    expect(() => splitElementInStore(s.store, s.editor, slab.slabId, {
      kind: 'slab',
      a: [0, 3],
      b: [6, 3],
    })).toThrow(/disconnected/i);
    expect(snapshot(s.view)).toEqual(before);
  });

  it('still allows single-component cuts of U-shaped and L-shaped slabs without foldback spikes', async () => {
    const s = await createSession();
    const uSlab = addSlabToStore(s.editor, s.anchor, {
      Profile: 'polygon',
      OuterCurve: uShape,
      Thickness: 0.2,
    });
    const uSplit = splitElementInStore(s.store, s.editor, uSlab.slabId, {
      kind: 'slab',
      a: [1, -1],
      b: [1, 7],
    });
    const leftChain = resolveSlabEditChain(s.store, s.view, s.editor, uSplit.leftId, 1);
    const rightChain = resolveSlabEditChain(s.store, s.view, s.editor, uSplit.rightId, 1);
    expect(leftChain).not.toBeNull();
    expect(rightChain).not.toBeNull();
    expect(polygonArea(leftChain!.footprint) + polygonArea(rightChain!.footprint)).toBeCloseTo(28, 9);

    const lShape: Point2D[] = [[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6]];
    const lClip = clipPolygonByLine(lShape, [0, 2], [6, 2]);
    expect(lClip.ok).toBe(true);
    if (!lClip.ok) return;
    expect(lClip.left).toHaveLength(4);
    expect(polygonArea(lClip.left)).toBeCloseTo(8, 9);
    expect(polygonArea(lClip.right)).toBeCloseTo(12, 9);
  });

  it('preserves precision when clipping rotated simple slabs at national-grid coordinates', () => {
    const ox = 2_600_000;
    const oy = 1_200_000;
    const angle = Math.PI / 7;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const local: Point2D[] = [[-3, -1], [3, -1], [3, 1], [-3, 1]];
    const rotated: Point2D[] = local.map(([x, y]) => [ox + x * cos - y * sin, oy + x * sin + y * cos]);
    const clipped = clipPolygonByLine(rotated, [ox, oy - 10], [ox, oy + 10]);
    expect(clipped.ok).toBe(true);
    if (!clipped.ok) return;
    const shift = (pts: readonly Point2D[]): Point2D[] => pts.map(([x, y]) => [x - ox, y - oy]);
    expect(polygonArea(shift(clipped.left)) + polygonArea(shift(clipped.right))).toBeCloseTo(12, 6);
  });
});

describe('#15602 rotated IfcRectangleProfileDef Position.RefDirection', () => {
  it('preserves 90-degree RefDirection rotation through footprint resolution, split, and STEP round-trip', async () => {
    const s = await createSession();
    const slab = addSlabToStore(s.editor, s.anchor, {
      Position: [0, 0, 0],
      Width: 6,
      Depth: 2,
      Thickness: 0.2,
    });
    const profileAttrs = readAttributes(s.store, s.view, s.editor, slab.profileId)!;
    const posId = asExpressIdRef(profileAttrs[2])!;
    const posAttrs = readAttributes(s.store, s.view, s.editor, posId)!;
    const locId = asExpressIdRef(posAttrs[0])!;
    s.editor.setPositionalAttribute(locId, 0, [0, 0]);
    const refDirId = s.editor.addEntity('IfcDirection', [[0, 1]]).expressId;
    s.editor.setPositionalAttribute(posId, 1, `#${refDirId}`);

    const chain = resolveSlabEditChain(s.store, s.view, s.editor, slab.slabId, 1);
    expect(chain).not.toBeNull();
    const beforeBounds = bounds2D(chain!.footprint);
    expect(beforeBounds.minX).toBeCloseTo(-1, 9);
    expect(beforeBounds.maxX).toBeCloseTo(1, 9);
    expect(beforeBounds.minY).toBeCloseTo(-3, 9);
    expect(beforeBounds.maxY).toBeCloseTo(3, 9);

    const split = splitElementInStore(s.store, s.editor, slab.slabId, {
      kind: 'slab',
      a: [0, -10],
      b: [0, 10],
    });
    const savedBytes = new StepExporter(s.store, s.view).export({
      schema: 'IFC4',
      applyMutations: true,
      timeStamp: '2026-10-03T00:00:00',
    }).content;
    const reopened = await parseIfc(new TextDecoder().decode(savedBytes));
    const reopenedView = new MutablePropertyView(null, 'm');
    const reopenedEditor = new StoreEditor(reopened, reopenedView);
    const left = resolveSlabEditChain(reopened, reopenedView, reopenedEditor, split.leftId, 1);
    const right = resolveSlabEditChain(reopened, reopenedView, reopenedEditor, split.rightId, 1);
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();

    const unionBounds = bounds2D([...left!.footprint, ...right!.footprint]);
    expect(unionBounds.maxX - unionBounds.minX).toBeCloseTo(2, 9);
    expect(unionBounds.maxY - unionBounds.minY).toBeCloseTo(6, 9);
    expect(polygonArea(left!.footprint)).toBeCloseTo(6, 9);
    expect(polygonArea(right!.footprint)).toBeCloseTo(6, 9);
  });

  it('normalizes non-unit RefDirection ratios and refuses degenerate zero-length RefDirection', async () => {
    const s = await createSession();
    const slab = addSlabToStore(s.editor, s.anchor, {
      Position: [0, 0, 0],
      Width: 6,
      Depth: 2,
      Thickness: 0.2,
    });
    const profileAttrs = readAttributes(s.store, s.view, s.editor, slab.profileId)!;
    const posId = asExpressIdRef(profileAttrs[2])!;
    const posAttrs = readAttributes(s.store, s.view, s.editor, posId)!;
    const locId = asExpressIdRef(posAttrs[0])!;
    s.editor.setPositionalAttribute(locId, 0, [0, 0]);
    const refDirId = s.editor.addEntity('IfcDirection', [[3, 4]]).expressId;
    s.editor.setPositionalAttribute(posId, 1, `#${refDirId}`);

    const chain = resolveSlabEditChain(s.store, s.view, s.editor, slab.slabId, 1);
    expect(chain).not.toBeNull();
    expect(polygonArea(chain!.footprint)).toBeCloseTo(12, 9);
    const [p0, p1, p2] = chain!.footprint;
    expect(Math.hypot(p1[0] - p0[0], p1[1] - p0[1])).toBeCloseTo(6, 9);
    expect(Math.hypot(p2[0] - p1[0], p2[1] - p1[1])).toBeCloseTo(2, 9);

    s.editor.setPositionalAttribute(refDirId, 0, [0, 0]);
    expect(resolveSlabEditChain(s.store, s.view, s.editor, slab.slabId, 1)).toBeNull();
  });
});

describe('#15605 multi-item Body representations refuse split, resize, and base quantities cleanly', () => {
  function emitSecondSlabSolid(editor: StoreEditor): number {
    const origin = editor.addEntity('IfcCartesianPoint', [[3, 4]]).expressId;
    const profilePos = editor.addEntity('IfcAxis2Placement2D', [`#${origin}`, null]).expressId;
    const profile = editor.addEntity('IfcRectangleProfileDef', ['.AREA.', null, `#${profilePos}`, 6, 2]).expressId;
    const solidPt = editor.addEntity('IfcCartesianPoint', [[0, 0, 0]]).expressId;
    const solidPos = editor.addEntity('IfcAxis2Placement3D', [`#${solidPt}`, null, null]).expressId;
    const dir = editor.addEntity('IfcDirection', [[0, 0, 1]]).expressId;
    return editor.addEntity('IfcExtrudedAreaSolid', [`#${profile}`, `#${solidPos}`, `#${dir}`, 0.2]).expressId;
  }

  it('refuses split, thickness resize, and derived quantities for a two-strip Body slab', async () => {
    const s = await createSession();
    const slab = addSlabToStore(s.editor, s.anchor, {
      Position: [0, 0, 0],
      Width: 6,
      Depth: 2,
      Thickness: 0.2,
    });
    const secondSolid = emitSecondSlabSolid(s.editor);
    s.editor.setPositionalAttribute(slab.shapeRepId, 3, [`#${slab.solidId}`, `#${secondSolid}`]);

    expect(resolveSlabEditChain(s.store, s.view, s.editor, slab.slabId, 1)).toBeNull();
    expect(resolveSplitTarget(s.store, s.view, s.editor, slab.slabId, 1)).toEqual({ ok: false, code: 'shape' });
    expect(readElementSizeInStore({ dataStore: s.store, view: s.view, editor: s.editor }, slab.slabId)).toBeNull();
    expect(deriveAuthoredBaseQuantities(s.store, s.view, slab.slabId)).toEqual([]);
    expect(deriveBaseQuantitySet(s.store, s.view, slab.slabId)).toBeNull();

    const before = snapshot(s.view);
    expect(() => splitElementInStore(s.store, s.editor, slab.slabId, {
      kind: 'slab',
      a: [1, -1],
      b: [1, 6],
    })).toThrow('Split unavailable: shape');
    const resize = setElementSizeInStore(
      { dataStore: s.store, view: s.view, editor: s.editor },
      slab.slabId,
      { kind: 'slab', thickness: 0.3 },
    );
    expect(resize.ok).toBe(false);
    expect(readAttributes(s.store, s.view, s.editor, slab.solidId)?.[3]).toBe(0.2);
    expect(readAttributes(s.store, s.view, s.editor, secondSolid)?.[3]).toBe(0.2);
    expect(snapshot(s.view)).toEqual(before);
  });

  it('refuses multi-item Body representations on walls, beams, and duplicate Body representations', async () => {
    const s = await createSession();
    const wall = addWallToStore(s.editor, s.anchor, { Start: [0, 0, 0], End: [6, 0, 0], Thickness: 0.2, Height: 3 });
    const wallExtra = emitSecondSlabSolid(s.editor);
    s.editor.setPositionalAttribute(wall.shapeRepId, 3, [`#${wall.solidId}`, `#${wallExtra}`]);
    expect(resolveWallEditChain(s.store, s.view, s.editor, wall.wallId, 1)).toBeNull();
    expect(readWallJoinTarget(s.store, s.view, wall.wallId, 1)).toBeNull();
    expect(resolveSplitTarget(s.store, s.view, s.editor, wall.wallId, 1)).toEqual({ ok: false, code: 'shape' });
    expect(deriveBaseQuantitySet(s.store, s.view, wall.wallId)).toBeNull();

    const beam = addBeamToStore(s.editor, s.anchor, { Start: [0, 2, 3], End: [6, 2, 3], Width: 0.2, Height: 0.4 });
    const beamExtra = emitSecondSlabSolid(s.editor);
    s.editor.setPositionalAttribute(beam.shapeRepId, 3, [`#${beam.solidId}`, `#${beamExtra}`]);
    expect(resolveLinearElementChain(s.store, s.view, s.editor, beam.beamId, 1)).toBeNull();
    expect(readLinearBodyMeasures(s.store, s.view, s.editor, beam.beamId, 1)).toBeNull();
    expect(resolveSplitTarget(s.store, s.view, s.editor, beam.beamId, 1)).toEqual({ ok: false, code: 'shape' });
    expect(deriveBaseQuantitySet(s.store, s.view, beam.beamId)).toBeNull();

    const dupSlab = addSlabToStore(s.editor, s.anchor, { Position: [0, 5, 0], Width: 4, Depth: 3, Thickness: 0.2 });
    const extraSolid = emitSecondSlabSolid(s.editor);
    const secondBodyRep = s.editor.addEntity('IfcShapeRepresentation', [
      `#${s.anchor.bodyContextId}`,
      'Body',
      'SweptSolid',
      [`#${extraSolid}`],
    ]).expressId;
    s.editor.setPositionalAttribute(dupSlab.productShapeId, 2, [`#${dupSlab.shapeRepId}`, `#${secondBodyRep}`]);
    expect(resolveSlabEditChain(s.store, s.view, s.editor, dupSlab.slabId, 1)).toBeNull();
  });
});
