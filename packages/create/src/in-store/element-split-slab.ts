/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { editOwnershipRefusal } from '@ifc-lite/export';
import type { StoreEditor } from '@ifc-lite/mutations';
import { addSlabToStore } from './slab.js';
import { addRoofToStore } from './roof.js';
import { addPlateToStore } from './plate.js';
import { buildSpaceInStore } from './space.js';
import { reassignHostedOpeningsInStore } from './hosted-placement-edit.js';
import { preserveSplitParentPlacement, readSplitPlacement, splitAnchor } from './element-split-placement.js';
import { toNativeLength, type SpatialAnchor } from './anchor.js';
import { computeSlabSplitGeometry } from './edit/slab-edit.js';
import { keepsFirstPiece } from './edit/split-guid.js';
import type { Point2D } from './edit/polygon-clip.js';
import { pointInPolygon, polygonArea } from './polygon-2d.js';
import { cloneElementMetadata } from './edit/metadata-clone.js';
import { attachSavedSpaceCommon, carrySpaceCommonProperties, savedSpaceCommonSets, setSpaceAreasInStore } from './edit/space-areas.js';
import { withSplitProductAttributes } from './split-identity.js';
import { polygonPerimeter } from './base-quantities-measure.js';
import { planSlabOpeningCarry } from './edit/slab-opening-carry.js';
import type { SlabSplitChain } from './edit/split-target.js';
import type { ElementSplitResult, SplitEnvironment } from './element-split.js';
import type { OrdinaryInStoreElement } from './ordinary-element.js';
/** Whether `polygon` holds `p` — on a vertex / edge counts, as a clipped half keeps the source's corners. */
function holds(polygon: Point2D[], p: Point2D): boolean {
  return polygon.some(([x, y]) => Math.abs(x - p[0]) < 1e-9 && Math.abs(y - p[1]) < 1e-9) || pointInPolygon(p[0], p[1], polygon);
}

/**
 * A closed polyline profile at `outline` minus `origin` (the source placement's
 * origin), in native units, on an unrotated solid position `rise` above the
 * placement, extruded straight up or (`hanging`) straight down: the rewrite
 * places the clipped footprint exactly where the chain reader measured it, at
 * the height the source's extrusion started (the split predicate only accepts
 * vertical extrusions, which may start below their placement, #6233).
 */
export function emitClippedProfile(editor: StoreEditor, outline: readonly Point2D[], origin: readonly number[], rise: number, k: number, hanging = false) {
  const n = (v: number) => toNativeLength({ lengthUnitScale: k }, v);
  const ids = [...outline, outline[0]].map(([x, y]) =>
    editor.addEntity('IfcCartesianPoint', [[n(x - origin[0]), n(y - origin[1])]]).expressId);
  const polyline = editor.addEntity('IfcPolyline', [ids.map((id) => `#${id}`)]).expressId;
  const profile = editor.addEntity('IfcArbitraryClosedProfileDef', ['.AREA.', null, `#${polyline}`]).expressId;
  const solidOrigin = editor.addEntity('IfcCartesianPoint', [[0, 0, n(rise)]]).expressId;
  const solidPosition = editor.addEntity('IfcAxis2Placement3D', [`#${solidOrigin}`, null, null]).expressId;
  const direction = editor.addEntity('IfcDirection', [[0, 0, hanging ? -1 : 1]]).expressId;
  return { profile, solidPosition, direction };
}

function buildPiece(editor: StoreEditor, anchor: SpatialAnchor, env: SplitEnvironment, type: string, outline: Point2D[], thickness: number, originZ: number, hanging: boolean, omitCommonPset = false): { expressId: number; element: OrdinaryInStoreElement } {
  const base = { Profile: 'polygon' as const, Position: [0, 0, originZ] as [number, number, number], OuterCurve: outline, ...env.identity, GlobalId: env.newGlobalId };
  const params = { ...base, Thickness: thickness };
  switch (type) {
    case 'IfcSlab': {
      const slab = { ...params, ...(hanging ? { ExtrudedDirection: [0, 0, -1] as [0, 0, -1] } : {}) };
      return { expressId: addSlabToStore(editor, anchor, slab).slabId, element: { kind: 'slab', params: slab } };
    }
    case 'IfcRoof': return { expressId: addRoofToStore(editor, anchor, params).roofId, element: { kind: 'roof', params } };
    case 'IfcPlate': return { expressId: addPlateToStore(editor, anchor, params).plateId, element: { kind: 'plate', params } };
    default: {
      const params = { ...base, Height: thickness, ...(env.external ? { PredefinedType: 'EXTERNAL' } : {}) };
      return { expressId: buildSpaceInStore(editor, anchor, params, { omitCommonPset }).spaceId, element: { kind: 'space', params } };
    }
  }
}

export function splitSlabDraft(env: SplitEnvironment, expressId: number, chain: SlabSplitChain, cutA: Point2D, cutB: Point2D): ElementSplitResult {
  const parent = readSplitPlacement(env, expressId).parent;
  const ownership = editOwnershipRefusal(env.dataStore, env.view, [chain.extrudedSolidId], new Set([expressId]));
  if (ownership) throw new Error(ownership);
  const geo = computeSlabSplitGeometry(chain, cutA, cutB);
  if (!geo.ok) throw new Error(geo.reason);
  const leftIsFirst = holds(geo.leftFootprint, chain.footprint[0]);
  const [first, second] = leftIsFirst ? [geo.leftFootprint, geo.rightFootprint] : [geo.rightFootprint, geo.leftFootprint];
  const keepFirst = keepsFirstPiece(polygonArea(first), polygonArea(second));
  const kept = keepFirst ? first : second, cut = keepFirst ? second : first;
  // A slab hung from its top stays hung, or its pieces' next thickness edit would move their tops.
  const hanging = chain.elementType === 'IfcSlab' && !chain.extrusionUp;
  const originZ = hanging ? chain.baseElevation + chain.thickness : chain.baseElevation;
  const moves = planSlabOpeningCarry(env, expressId, chain, cut, cutA, cutB, originZ);
  const { editor, dataStore, view } = env;
  const anchor = splitAnchor(env);
  const savedCommon = chain.elementType === 'IfcSpace' ? savedSpaceCommonSets(dataStore, editor, expressId, env.external) : [];
  const added = withSplitProductAttributes(editor, env.source, patched =>
    buildPiece(patched, anchor, env, chain.elementType, cut, geo.thickness, originZ, hanging, savedCommon.length > 0));
  preserveSplitParentPlacement(env, added.expressId, parent);
  const origin = chain.placementOrigin;
  const emitted = emitClippedProfile(editor, kept, origin, originZ - origin[2], env.lengthUnitScale, hanging);
  editor.setPositionalAttribute(chain.extrudedSolidId, 0, `#${emitted.profile}`);
  editor.setPositionalAttribute(chain.extrudedSolidId, 1, `#${emitted.solidPosition}`);
  editor.setPositionalAttribute(chain.extrudedSolidId, 2, `#${emitted.direction}`);
  reassignHostedOpeningsInStore(dataStore, editor, expressId, moves.map(move => ({ ...move, hostId: added.expressId })));
  attachSavedSpaceCommon(editor, anchor.ownerHistoryId, [added.expressId], savedCommon, env.guidRandom);
  cloneElementMetadata(dataStore, view, editor, expressId, [added.expressId], env.guidRandom);
  if (chain.elementType === 'IfcSpace') {
    carrySpaceCommonProperties(dataStore, editor, expressId, [added.expressId], env.external, savedCommon.length > 0, env.guidRandom);
    // Slab and wall quantities are derived from the body; a space stores its own, so both pieces get the areas of their outlines.
    for (const [id, outline] of [[expressId, kept], [added.expressId, cut]] as const) {
      const area = polygonArea(outline), perimeter = polygonPerimeter(outline);
      setSpaceAreasInStore(dataStore, editor, id, { grossArea: area, netArea: area, grossPerimeter: perimeter, netPerimeter: perimeter }, geo.thickness, id !== expressId);
    }
  }
  const [leftId, rightId] = keepFirst === leftIsFirst ? [expressId, added.expressId] : [added.expressId, expressId];
  return { sourceId: expressId, addedId: added.expressId, leftId, rightId, storeyId: env.storeyExpressId, element: added.element,
    openings: { toLeft: 0, toRight: 0, skipped: 0 } };
}
