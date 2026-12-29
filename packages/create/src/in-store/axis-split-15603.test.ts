/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { StepExporter } from '@ifc-lite/export';
import { IfcCreator } from '../ifc-creator.js';
import { deriveAuthoredBaseQuantities, deriveBaseQuantitySet } from './base-quantities.js';
import { addBeamToStore } from './beam.js';
import { addColumnToStore } from './column.js';
import { setElementSizeInStore } from './element-size-edit.js';
import { splitElementInStore } from './element-split.js';
import { addHostedElementInStore } from './hosted-element.js';
import { readHostedFill } from './hosted-fill-read.js';
import { addOpeningToStore } from './opening.js';
import { resolveSpatialAnchor } from './resolve-anchor.js';
import { resolveHostAnchor } from './resolve-host.js';
import { addSlabToStore } from './slab.js';
import { addWallToStore } from './wall.js';
import { readLinearBodyMeasures, resolveLinearElementChain } from './edit/linear-element-edit.js';
import { asExpressIdRef, readAttributes } from './edit/placement-core.js';
import { resolveSplitTarget } from './edit/split-target.js';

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
  const creator = new IfcCreator({ Name: 'AxisSplitRegression', Schema: 'IFC4' });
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

function emitLinearOpening(
  s: Session,
  hostId: number,
  hostPlacementId: number,
  zCenter: number,
  zSpan: number,
): number {
  const pt = s.editor.addEntity('IfcCartesianPoint', [[0, 0, zCenter - zSpan / 2]]).expressId;
  const axis = s.editor.addEntity('IfcAxis2Placement3D', [`#${pt}`, null, null]).expressId;
  const placement = s.editor.addEntity('IfcLocalPlacement', [`#${hostPlacementId}`, `#${axis}`]).expressId;
  const profOrigin = s.editor.addEntity('IfcCartesianPoint', [[0, 0]]).expressId;
  const profPos = s.editor.addEntity('IfcAxis2Placement2D', [`#${profOrigin}`, null]).expressId;
  const profile = s.editor.addEntity('IfcRectangleProfileDef', ['.AREA.', null, `#${profPos}`, 0.4, 0.4]).expressId;
  const solidPt = s.editor.addEntity('IfcCartesianPoint', [[0, 0, 0]]).expressId;
  const solidPos = s.editor.addEntity('IfcAxis2Placement3D', [`#${solidPt}`, null, null]).expressId;
  const dir = s.editor.addEntity('IfcDirection', [[0, 0, 1]]).expressId;
  const solid = s.editor.addEntity('IfcExtrudedAreaSolid', [`#${profile}`, `#${solidPos}`, `#${dir}`, zSpan]).expressId;
  const rep = s.editor.addEntity('IfcShapeRepresentation', [`#${s.anchor.bodyContextId}`, 'Body', 'SweptSolid', [`#${solid}`]]).expressId;
  const prodShape = s.editor.addEntity('IfcProductDefinitionShape', [null, null, [`#${rep}`]]).expressId;
  const openingId = s.editor.addEntity('IfcOpeningElement', [
    '0Opening15603Test00001',
    s.anchor.ownerHistoryId ? `#${s.anchor.ownerHistoryId}` : null,
    'Penetration',
    null,
    null,
    `#${placement}`,
    `#${prodShape}`,
    null,
    '.OPENING.',
  ]).expressId;
  s.editor.addEntity('IfcRelVoidsElement', [
    '0RelVoid15603Test00001',
    s.anchor.ownerHistoryId ? `#${s.anchor.ownerHistoryId}` : null,
    null,
    null,
    `#${hostId}`,
    `#${openingId}`,
  ]);
  return openingId;
}

function makeTaperedBeam(s: Session, startW: number, startH: number, endW: number, endH: number, length: number) {
  const beam = addBeamToStore(s.editor, s.anchor, {
    Start: [0, 0, 3],
    End: [length, 0, 3],
    Width: startW,
    Height: startH,
  });
  const oldSolid = readAttributes(s.store, s.view, s.editor, beam.solidId)!;
  const endOrigin = s.editor.addEntity('IfcCartesianPoint', [[0, 0]]).expressId;
  const endPos = s.editor.addEntity('IfcAxis2Placement2D', [`#${endOrigin}`, null]).expressId;
  const endProfileId = s.editor.addEntity('IfcRectangleProfileDef', ['.AREA.', null, `#${endPos}`, endW, endH]).expressId;
  const taperedSolidId = s.editor.addEntity('IfcExtrudedAreaSolidTapered', [
    `#${asExpressIdRef(oldSolid[0])!}`,
    `#${asExpressIdRef(oldSolid[1])!}`,
    `#${asExpressIdRef(oldSolid[2])!}`,
    length,
    `#${endProfileId}`,
  ]).expressId;
  s.editor.setPositionalAttribute(beam.shapeRepId, 2, 'AdvancedSweptSolid');
  s.editor.setPositionalAttribute(beam.shapeRepId, 3, [`#${taperedSolidId}`]);
  s.editor.removeEntity(beam.solidId);
  return { beamId: beam.beamId, solidId: taperedSolidId, shapeRepId: beam.shapeRepId };
}

function readTaperedRectSolid(store: IfcDataStore, view: MutablePropertyView, editor: StoreEditor, elementId: number) {
  const attrs = readAttributes(store, view, editor, elementId)!;
  const shapeId = asExpressIdRef(attrs[6])!;
  const reps = readAttributes(store, view, editor, shapeId)![2] as unknown[];
  const rep = readAttributes(store, view, editor, asExpressIdRef(reps[0])!)!;
  const solidId = asExpressIdRef((rep[3] as unknown[])[0])!;
  const solidType = editor.getEntityType(solidId)?.toUpperCase();
  const solid = readAttributes(store, view, editor, solidId)!;
  const startProf = readAttributes(store, view, editor, asExpressIdRef(solid[0])!)!;
  const endProfId = asExpressIdRef(solid[4]);
  const endProf = endProfId === null ? null : readAttributes(store, view, editor, endProfId);
  return {
    representationType: rep[2],
    solidType,
    depth: solid[3] as number,
    startX: startProf[3] as number,
    startY: startProf[4] as number,
    endX: endProf ? (endProf[3] as number) : null,
    endY: endProf ? (endProf[4] as number) : null,
  };
}

function quantityMap(set: ReturnType<typeof deriveBaseQuantitySet>): Record<string, number> {
  return Object.fromEntries(set?.quantities.map((q) => [q.name, q.value]) ?? []);
}

describe('#15603 wall crossing doorway refusal and linear host opening reassignment', () => {
  it('refuses splitting a 6 m wall at x = 3.0 across a 1 m doorway centred at x = 2.9 atomically', async () => {
    const s = await createSession();
    const wall = addWallToStore(s.editor, s.anchor, {
      Start: [0, 0, 0],
      End: [6, 0, 0],
      Thickness: 0.2,
      Height: 3,
    });
    const door = addHostedElementInStore(s.store, s.editor, wall.wallId, {
      kind: 'door',
      params: { Offset: 2.9, Width: 1.0, Height: 2.1 },
    });
    const before = snapshot(s.view);
    expect(() => splitElementInStore(s.store, s.editor, wall.wallId, {
      kind: 'wall',
      distance: 3.0,
    })).toThrow(/crosses a hosted opening/i);
    expect(snapshot(s.view)).toEqual(before);
    expect(readHostedFill(s.store, door.expressId, s.view)?.hostId).toBe(wall.wallId);
  });

  it('reassigns a beam penetration at z = 5.0 onto the [4, 6] piece when split at z = 4.0', async () => {
    const s = await createSession();
    const beam = addBeamToStore(s.editor, s.anchor, {
      Start: [0, 0, 3],
      End: [6, 0, 3],
      Width: 0.3,
      Height: 0.5,
    });
    const openingId = emitLinearOpening(s, beam.beamId, beam.placementId, 5.0, 0.4);
    const result = splitElementInStore(s.store, s.editor, beam.beamId, {
      kind: 'linear',
      distance: 4.0,
    });
    expect(result.leftId).toBe(beam.beamId);
    expect(result.rightId).toBe(result.addedId);
    expect(result.openings.toRight).toBe(1);
    expect(result.openings.toLeft).toBe(0);
    expect(result.openings.skipped).toBe(0);
    const read = readHostedFill(s.store, openingId, s.view)!;
    expect(read.hostId).toBe(result.rightId);
    expect(read.location[2]).toBeCloseTo(0.8, 9);
  });

  it('shifts a retained beam penetration when the right half keeps source identity and refuses crossing cuts', async () => {
    const s = await createSession();
    const beam = addBeamToStore(s.editor, s.anchor, {
      Start: [0, 0, 3],
      End: [6, 0, 3],
      Width: 0.3,
      Height: 0.5,
    });
    const openingId = emitLinearOpening(s, beam.beamId, beam.placementId, 5.0, 0.4);
    const before = snapshot(s.view);
    expect(() => splitElementInStore(s.store, s.editor, beam.beamId, {
      kind: 'linear',
      distance: 5.0,
    })).toThrow(/crosses a hosted opening/i);
    expect(snapshot(s.view)).toEqual(before);

    const split = splitElementInStore(s.store, s.editor, beam.beamId, {
      kind: 'linear',
      distance: 2.0,
    });
    expect(split.rightId).toBe(beam.beamId);
    const read = readHostedFill(s.store, openingId, s.view)!;
    expect(read.hostId).toBe(beam.beamId);
    expect(read.location[2]).toBeCloseTo(2.8, 9);
  });

  it('reassigns a column penetration at z = 5.0 onto the upper [4, 6] segment', async () => {
    const s = await createSession();
    const col = addColumnToStore(s.editor, s.anchor, {
      Position: [0, 0, 0],
      Width: 0.4,
      Depth: 0.4,
      Height: 6,
    });
    const openingId = emitLinearOpening(s, col.columnId, col.placementId, 5.0, 0.4);
    const split = splitElementInStore(s.store, s.editor, col.columnId, {
      kind: 'linear',
      distance: 4.0,
    });
    const read = readHostedFill(s.store, openingId, s.view)!;
    expect(read.hostId).toBe(split.rightId);
    expect(read.location[2]).toBeCloseTo(0.8, 9);
  });

  it('keeps a round IfcCircleProfileDef pipe hole on its wall piece and refuses cuts crossing the hole', async () => {
    const s = await createSession();
    const wall = addWallToStore(s.editor, s.anchor, {
      Start: [0, 0, 0],
      End: [6, 0, 0],
      Thickness: 0.2,
      Height: 3,
    });
    const pt = s.editor.addEntity('IfcCartesianPoint', [[1.0, 0, 1.5]]).expressId;
    const axis = s.editor.addEntity('IfcAxis2Placement3D', [`#${pt}`, null, null]).expressId;
    const placement = s.editor.addEntity('IfcLocalPlacement', [`#${wall.placementId}`, `#${axis}`]).expressId;
    const profOrigin = s.editor.addEntity('IfcCartesianPoint', [[0, 0]]).expressId;
    const profPos = s.editor.addEntity('IfcAxis2Placement2D', [`#${profOrigin}`, null]).expressId;
    const circle = s.editor.addEntity('IfcCircleProfileDef', ['.AREA.', null, `#${profPos}`, 0.15]).expressId;
    const solidPt = s.editor.addEntity('IfcCartesianPoint', [[0, -0.2, 0]]).expressId;
    const axisY = s.editor.addEntity('IfcDirection', [[0, 1, 0]]).expressId;
    const refX = s.editor.addEntity('IfcDirection', [[1, 0, 0]]).expressId;
    const solidPos = s.editor.addEntity('IfcAxis2Placement3D', [`#${solidPt}`, `#${axisY}`, `#${refX}`]).expressId;
    const dir = s.editor.addEntity('IfcDirection', [[0, 0, 1]]).expressId;
    const solid = s.editor.addEntity('IfcExtrudedAreaSolid', [`#${circle}`, `#${solidPos}`, `#${dir}`, 0.4]).expressId;
    const rep = s.editor.addEntity('IfcShapeRepresentation', [`#${s.anchor.bodyContextId}`, 'Body', 'SweptSolid', [`#${solid}`]]).expressId;
    const prodShape = s.editor.addEntity('IfcProductDefinitionShape', [null, null, [`#${rep}`]]).expressId;
    const openingId = s.editor.addEntity('IfcOpeningElement', [
      '0CircleHole15603Test01',
      s.anchor.ownerHistoryId ? `#${s.anchor.ownerHistoryId}` : null,
      'PipeHole',
      null,
      null,
      `#${placement}`,
      `#${prodShape}`,
      null,
      '.OPENING.',
    ]).expressId;
    s.editor.addEntity('IfcRelVoidsElement', [
      '0RelCircle15603Test001',
      s.anchor.ownerHistoryId ? `#${s.anchor.ownerHistoryId}` : null,
      null,
      null,
      `#${wall.wallId}`,
      `#${openingId}`,
    ]);

    const before = snapshot(s.view);
    expect(() => splitElementInStore(s.store, s.editor, wall.wallId, {
      kind: 'wall',
      distance: 1.05,
    })).toThrow(/crosses a hosted opening/i);
    expect(snapshot(s.view)).toEqual(before);

    const split = splitElementInStore(s.store, s.editor, wall.wallId, {
      kind: 'wall',
      distance: 4.0,
    });
    const read = readHostedFill(s.store, openingId, s.view)!;
    expect(read.hostId).toBe(split.leftId);
    expect(read.location[0]).toBeCloseTo(1.0, 9);
  });

  it('falls back to placement point for unreadable wall openings while still refusing them on linear hosts', async () => {
    const s = await createSession();
    const wall = addWallToStore(s.editor, s.anchor, {
      Start: [0, 0, 0],
      End: [6, 0, 0],
      Thickness: 0.2,
      Height: 3,
    });
    const brep = s.editor.addEntity('IfcFacetedBrep', [null]).expressId;
    const wallRep = s.editor.addEntity('IfcShapeRepresentation', [`#${s.anchor.bodyContextId}`, 'Body', 'Brep', [`#${brep}`]]).expressId;
    const wallShape = s.editor.addEntity('IfcProductDefinitionShape', [null, null, [`#${wallRep}`]]).expressId;
    const wPt = s.editor.addEntity('IfcCartesianPoint', [[1.0, 0, 1.0]]).expressId;
    const wAxis = s.editor.addEntity('IfcAxis2Placement3D', [`#${wPt}`, null, null]).expressId;
    const wPlace = s.editor.addEntity('IfcLocalPlacement', [`#${wall.placementId}`, `#${wAxis}`]).expressId;
    const wallOpening = s.editor.addEntity('IfcOpeningElement', [
      '0BrepWallOp15603Test01',
      s.anchor.ownerHistoryId ? `#${s.anchor.ownerHistoryId}` : null,
      'BrepHole',
      null,
      null,
      `#${wPlace}`,
      `#${wallShape}`,
      null,
      '.OPENING.',
    ]).expressId;
    s.editor.addEntity('IfcRelVoidsElement', [
      '0RelBrepWall15603Test1',
      s.anchor.ownerHistoryId ? `#${s.anchor.ownerHistoryId}` : null,
      null,
      null,
      `#${wall.wallId}`,
      `#${wallOpening}`,
    ]);
    const wallSplit = splitElementInStore(s.store, s.editor, wall.wallId, { kind: 'wall', distance: 4.0 });
    expect(readHostedFill(s.store, wallOpening, s.view)?.hostId).toBe(wallSplit.leftId);

    const beam = addBeamToStore(s.editor, s.anchor, { Start: [0, 2, 3], End: [6, 2, 3], Width: 0.3, Height: 0.5 });
    const bPt = s.editor.addEntity('IfcCartesianPoint', [[0, 0, 5.0]]).expressId;
    const bAxis = s.editor.addEntity('IfcAxis2Placement3D', [`#${bPt}`, null, null]).expressId;
    const bPlace = s.editor.addEntity('IfcLocalPlacement', [`#${beam.placementId}`, `#${bAxis}`]).expressId;
    const beamOpening = s.editor.addEntity('IfcOpeningElement', [
      '0BrepBeamOp15603Test01',
      s.anchor.ownerHistoryId ? `#${s.anchor.ownerHistoryId}` : null,
      'BrepBeamHole',
      null,
      null,
      `#${bPlace}`,
      `#${wallShape}`,
      null,
      '.OPENING.',
    ]).expressId;
    s.editor.addEntity('IfcRelVoidsElement', [
      '0RelBrepBeam15603Test1',
      s.anchor.ownerHistoryId ? `#${s.anchor.ownerHistoryId}` : null,
      null,
      null,
      `#${beam.beamId}`,
      `#${beamOpening}`,
    ]);
    expect(() => splitElementInStore(s.store, s.editor, beam.beamId, { kind: 'linear', distance: 4.0 }))
      .toThrow(/unreadable linear element opening/i);
  });
});

describe('#15603 a round opening leaves net quantities out instead of deducting its bounding square', () => {
  it.each(['wall', 'slab'] as const)('of a %s', async (kind) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const s = await createSession();
      const host = kind === 'wall'
        ? addWallToStore(s.editor, s.anchor, { Start: [0, 0, 0], End: [6, 0, 0], Thickness: 0.2, Height: 3 }).wallId
        : addSlabToStore(s.editor, s.anchor, { Position: [0, 0, 0], Width: 8, Depth: 6, Thickness: 0.25 }).slabId;
      const opening = addOpeningToStore(s.editor, resolveHostAnchor(s.store, host, s.view), kind === 'wall'
        ? { Offset: 2, Sill: 1, Width: 1, Height: 1 }
        : { Position: [4, 3], Width: 1, Depth: 1 });
      const netRows = () => Object.keys(quantityMap(deriveBaseQuantitySet(s.store, s.view, host))).filter((name) => name.startsWith('Net'));
      expect(netRows()).toContain('NetVolume'); // the square opening is deducted

      const origin = s.editor.addEntity('IfcCartesianPoint', [[0, 0]]).expressId;
      const position = s.editor.addEntity('IfcAxis2Placement2D', [`#${origin}`, null]).expressId;
      const circle = s.editor.addEntity('IfcCircleProfileDef', ['.AREA.', null, `#${position}`, 0.5]).expressId;
      s.editor.setPositionalAttribute(opening.solidId, 0, `#${circle}`);
      expect(netRows()).toEqual([]);
      expect(quantityMap(deriveBaseQuantitySet(s.store, s.view, host)).GrossVolume).toBeCloseTo(kind === 'wall' ? 3.6 : 12, 9);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('reports gross quantities only'));
    } finally {
      warn.mockRestore();
    }
  });
});

describe('#15604 tapered linear element quantities and split interpolation', () => {
  it('computes exact frustum volume (0.56 m3) and interpolates 1/3 m section across z = 4 m split', async () => {
    const s = await createSession();
    const { beamId } = makeTaperedBeam(s, 0.2, 0.2, 0.4, 0.4, 6);

    // Default constant-section readers refuse tapered size edits.
    expect(resolveLinearElementChain(s.store, s.view, s.editor, beamId, 1)).toBeNull();
    expect(readLinearBodyMeasures(s.store, s.view, s.editor, beamId, 1)).toBeNull();
    expect(setElementSizeInStore(
      { dataStore: s.store, view: s.view, editor: s.editor },
      beamId,
      { kind: 'linear', width: 0.5 },
    ).ok).toBe(false);

    // Exact frustum volume before split: (6 / 6) * (0.04 + 4 * 0.09 + 0.16) = 0.56 m3.
    const beforeQty = quantityMap(deriveBaseQuantitySet(s.store, s.view, beamId));
    expect(beforeQty.Length).toBeCloseTo(6, 9);
    expect(beforeQty.GrossVolume).toBeCloseTo(0.56, 9);
    expect(beforeQty.NetVolume).toBeCloseTo(0.56, 9);

    // Split at z = 4 m: [0, 4] tapers 0.2 -> 1/3, [4, 6] tapers 1/3 -> 0.4.
    expect(resolveSplitTarget(s.store, s.view, s.editor, beamId, 1).ok).toBe(true);
    const split = splitElementInStore(s.store, s.editor, beamId, {
      kind: 'linear',
      distance: 4,
    });
    const leftSolid = readTaperedRectSolid(s.store, s.view, s.editor, split.leftId);
    const rightSolid = readTaperedRectSolid(s.store, s.view, s.editor, split.rightId);
    expect(leftSolid.solidType).toBe('IFCEXTRUDEDAREASOLIDTAPERED');
    expect(rightSolid.solidType).toBe('IFCEXTRUDEDAREASOLIDTAPERED');
    // The kept piece keeps its type; the added one must not stay a `SweptSolid`.
    expect(split.leftId).toBe(beamId);
    expect(leftSolid.representationType).toBe('AdvancedSweptSolid');
    expect(rightSolid.representationType).toBe('AdvancedSweptSolid');
    expect(leftSolid.depth).toBeCloseTo(4, 9);
    expect(leftSolid.startX).toBeCloseTo(0.2, 9);
    expect(leftSolid.startY).toBeCloseTo(0.2, 9);
    expect(leftSolid.endX!).toBeCloseTo(1 / 3, 9);
    expect(leftSolid.endY!).toBeCloseTo(1 / 3, 9);
    expect(rightSolid.depth).toBeCloseTo(2, 9);
    expect(rightSolid.startX).toBeCloseTo(1 / 3, 9);
    expect(rightSolid.startY).toBeCloseTo(1 / 3, 9);
    expect(rightSolid.endX!).toBeCloseTo(0.4, 9);
    expect(rightSolid.endY!).toBeCloseTo(0.4, 9);

    const leftQty = quantityMap(deriveBaseQuantitySet(s.store, s.view, split.leftId));
    const rightQty = quantityMap(deriveBaseQuantitySet(s.store, s.view, split.rightId));
    expect(leftQty.GrossVolume).toBeCloseTo(196 / 675, 9);
    expect(rightQty.GrossVolume).toBeCloseTo(182 / 675, 9);
    expect(leftQty.GrossVolume + rightQty.GrossVolume).toBeCloseTo(0.56, 9);

    // STEP round-trip keeps both tapered solids intact.
    const saved = new StepExporter(s.store, s.view).export({
      schema: 'IFC4',
      applyMutations: true,
      timeStamp: '2026-10-03T00:00:00',
    }).content;
    const reopened = await parseIfc(new TextDecoder().decode(saved));
    const reopenedView = new MutablePropertyView(null, 'm');
    const reopenedEditor = new StoreEditor(reopened, reopenedView);
    const reLeft = readTaperedRectSolid(reopened, reopenedView, reopenedEditor, split.leftId);
    const reRight = readTaperedRectSolid(reopened, reopenedView, reopenedEditor, split.rightId);
    expect(reLeft.solidType).toBe('IFCEXTRUDEDAREASOLIDTAPERED');
    expect(reRight.solidType).toBe('IFCEXTRUDEDAREASOLIDTAPERED');
    expect(reLeft.representationType).toBe('AdvancedSweptSolid');
    expect(reRight.representationType).toBe('AdvancedSweptSolid');
    expect(reLeft.endX!).toBeCloseTo(1 / 3, 6);
    expect(reRight.startX).toBeCloseTo(1 / 3, 6);
  });

  it('keeps exact prismoidal volume when keeping the right piece on a non-homothetic tapered beam', async () => {
    const s = await createSession();
    // 0.2 x 0.6 -> 0.4 x 0.2 over 6 m: V = (6/6)*(0.12 + 4*(0.3*0.4) + 0.08) = 0.68 m3.
    const { beamId } = makeTaperedBeam(s, 0.2, 0.6, 0.4, 0.2, 6);
    expect(quantityMap(deriveBaseQuantitySet(s.store, s.view, beamId)).GrossVolume).toBeCloseTo(0.68, 9);

    const split = splitElementInStore(s.store, s.editor, beamId, {
      kind: 'linear',
      distance: 2,
    });
    expect(split.rightId).toBe(beamId);
    for (const id of [split.leftId, split.rightId]) {
      expect(readTaperedRectSolid(s.store, s.view, s.editor, id).representationType).toBe('AdvancedSweptSolid');
    }
    const leftVol = quantityMap(deriveBaseQuantitySet(s.store, s.view, split.leftId)).GrossVolume;
    const rightVol = quantityMap(deriveBaseQuantitySet(s.store, s.view, split.rightId)).GrossVolume;
    expect(leftVol + rightVol).toBeCloseTo(0.68, 9);
  });
});
