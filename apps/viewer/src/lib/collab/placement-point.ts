/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The point an IFC file turns an element about: where its own placement stands.
 *
 * Everyone in a shared room turns the drawn element about that same point, so
 * that the picture and the saved file agree (#14949). Someone who joins has no
 * placements to read, so whoever puts a shape into the room gives the point with it.
 */

import type { ViewerState } from '@/store/index.js';
import { pointToMetres } from '@/lib/length-unit-scale.js';
import { EntityExtractor } from '@ifc-lite/parser';
import { ifcToViewerAxes } from '@/lib/geo/coordinate-frame.js';
import { placementWorldToViewerPoint } from '@/lib/geo/placement-rotation.js';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake.js';
import { sourceCoordinateInfo } from '@/lib/remesh/render-frame.js';
import { applyFrame, axis3d, IDENTITY_FRAME3, placementInAncestor, refId, type Frame3 } from '../../../../../packages/create/src/in-store/host-geometry-frame.js';
import { readEntity } from '../../../../../packages/create/src/in-store/placement-frame.js';

export type Vec3 = [number, number, number];

/** A point of a model, turned with the heading its meshes have now. */
export function turnedWithModel(modelId: string, [x, y, z]: Readonly<Vec3>): Vec3 {
  const heading = modelRotationBaker.turnOf(modelId)?.heading;
  if (!heading) return [x, y, z];
  const cos = Math.cos(heading.angle), sin = Math.sin(heading.angle), dx = x - heading.px, dz = z - heading.pz;
  return [heading.px + dx * cos + dz * sin, y, heading.pz - dx * sin + dz * cos];
}

function placementWorldMetres(state: Pick<ViewerState, 'models' | 'mutationViews'>, modelId: string): (expressId: number) => Vec3 | null {
  const model = state.models.get(modelId), store = model?.ifcDataStore;
  if (!model || !store) return () => null;
  const view = state.mutationViews.get(modelId), extractor = new EntityExtractor(store.source);
  const reader = { entity: (id: number) => {
    const record = readEntity(store, extractor, view, id);
    return record?.type ? { type: record.type, attributes: record.attributes } : null;
  } };
  // Thousands of elements stand on one storey.
  const parents = new Map<number, Frame3 | null>();
  const parentFrame = (ref: unknown): Frame3 | null => {
    if (ref === null || ref === undefined) return IDENTITY_FRAME3;
    const id = refId(ref);
    if (id === null) return null;
    let frame = parents.get(id);
    if (frame === undefined) parents.set(id, frame = placementInAncestor(reader, id, null));
    return frame;
  };
  return (expressId) => {
    const own = refId(reader.entity(expressId)?.attributes[5]), placement = own === null ? null : reader.entity(own);
    if (placement?.type.toUpperCase() !== 'IFCLOCALPLACEMENT' || refId(placement.attributes[1]) === null) return null;
    const parent = parentFrame(placement.attributes[0]), axes = parent && axis3d(reader, placement.attributes[1]);
    if (!parent || !axes) return null;
    const [x, y, z] = pointToMetres(store, applyFrame(parent, axes.o));
    const yup = ifcToViewerAxes({ x, y, z });
    return [yup.x, yup.y, yup.z];
  };
}

/** Native IFC placement origin in unshifted, unaligned, unrotated model metres (Y-up). */
export function nativePlacementPoint(
  state: Pick<ViewerState, 'models' | 'mutationViews'>, modelId: string, expressId: number,
): Vec3 | null {
  return placementWorldMetres(state, modelId)(expressId);
}

/**
 * Reads where the placements of a model's elements stand in the scene, in
 * metres and Y-up, with all edits. Null where the file gives no simple one: on
 * a grid, along an alignment, unreadable, or no IFC file at all.
 */
export function placementPoints(state: Pick<ViewerState, 'models' | 'mutationViews'>, modelId: string): (expressId: number) => Vec3 | null {
  const model = state.models.get(modelId);
  if (!model) return () => null;
  const worldOf = placementWorldMetres(state, modelId);
  const info = sourceCoordinateInfo(model), align = model.instanceAlignment?.frame.map;
  return (expressId) => {
    const raw = worldOf(expressId);
    if (!raw) return null;
    const at = placementWorldToViewerPoint({ x: raw[0], y: raw[1], z: raw[2] }, info);
    const aligned = align ? align(at.x, at.y, at.z) : [at.x, at.y, at.z] as const;
    return aligned && aligned.every(Number.isFinite) ? turnedWithModel(modelId, [aligned[0], aligned[1], aligned[2]]) : null;
  };
}
