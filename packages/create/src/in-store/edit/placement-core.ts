/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Core placement-chain reader + generic IfcProduct edits.
 *
 * Walks the standard product placement chain
 *
 *   IfcProduct → ObjectPlacement → IfcLocalPlacement
 *              → RelativePlacement → IfcAxis2Placement3D
 *              → Location → IfcCartesianPoint → Coordinates [x, y, z]
 *
 * Reads honour the `StoreEditor` overlay (overlay-only entities,
 * named/positional mutations and current retypes on top of source-buffer entities for placement owners).
 * Writes go through `setPositionalAttribute` so they stack with
 * other overlay edits and participate in the standard undo path.
 *
 * Wall-specific edits live in `wall-edit.ts`; this module stays
 * generic so file size + cognitive scope stay manageable.
 */

import { readPlacementAttributes } from './placement-read.js';
import { asExpressIdRef } from './placement-reference.js';
import { ensureOwnedPlacement } from './placement-ownership.js';
import { elementUnitRefusal } from './element-unit-guard.js';
import { attachedKind } from '../storey/storey-attached.js';
import { refreshTopAttachmentsInStore } from '../top-attachment-refresh.js';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';

export { readAttributes, readPlacementAttributes, readRelationAttributes, setSourceAttrsReader, type SourceAttrsReader } from './placement-read.js';
export { asExpressIdRef };
export { ensureOwnedRecord, type OwnedRecordResult } from './record-ownership.js';

export function asCoordinateTriple(value: unknown): [number, number, number] | null {
  if (!Array.isArray(value)) return null;
  if (value.length < 2) return null;
  const x = typeof value[0] === 'number' ? value[0] : NaN;
  const y = typeof value[1] === 'number' ? value[1] : NaN;
  // Coordinates may be 2D ([x, y]) — treat the missing Z as 0.
  const z = value.length >= 3 && typeof value[2] === 'number' ? value[2] : 0;
  if (Number.isNaN(x) || Number.isNaN(y)) return null;
  return [x, y, z];
}

export function asDirectionRatios(value: unknown): [number, number, number] | null {
  if (!Array.isArray(value)) return null;
  if (value.length < 2) return null;
  const x = typeof value[0] === 'number' ? value[0] : NaN;
  const y = typeof value[1] === 'number' ? value[1] : NaN;
  const z = value.length >= 3 && typeof value[2] === 'number' ? value[2] : 0;
  if (Number.isNaN(x) || Number.isNaN(y)) return null;
  return [x, y, z];
}

export interface PlacementChain {
  /** IfcProduct.ObjectPlacement target (IfcLocalPlacement express id). */
  localPlacementId: number;
  /** IfcLocalPlacement.RelativePlacement target (IfcAxis2Placement3D express id). */
  axisPlacementId: number;
  /** IfcAxis2Placement3D.Location target (IfcCartesianPoint express id). */
  cartesianPointId: number;
  /** Current coordinates on the IfcCartesianPoint (storey-local, IFC Z-up). */
  coordinates: [number, number, number];
}

/**
 * Resolve the full placement chain for an IfcProduct. Returns `null`
 * if any link is missing or has the wrong shape — callers should treat
 * this as "this entity's placement isn't directly translatable" and
 * surface a clear message rather than crashing. An element of a project with
 * another length unit than the first one reads as null too (`elementUnitRefusal`).
 *
 * Indices follow the IfcProduct attribute order:
 *   [0] GlobalId · [1] OwnerHistory · [2] Name · [3] Description
 *   [4] ObjectType · [5] ObjectPlacement · [6] Representation · ...
 *
 * For non-product entities (e.g. profiles, points themselves) attrs[5]
 * either doesn't exist or isn't a placement reference, so we bail.
 */
export function resolvePlacementChain(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor,
  expressId: number,
): PlacementChain | null {
  if (elementUnitRefusal(dataStore, view, expressId)) return null;
  const productAttrs = readPlacementAttributes(dataStore, view, editor, expressId);
  if (!productAttrs) return null;

  const localPlacementId = asExpressIdRef(productAttrs[5]);
  if (localPlacementId === null || editor.getEntityType(localPlacementId)?.toUpperCase() !== 'IFCLOCALPLACEMENT') return null;

  // This API exposes the same point to both numeric edits and the move gizmo.
  // A child-local point below IfcGridPlacement is not a storey-local writable
  // position: returning zero would offer a misleading edit origin (#6232).
  // Inspect the complete parent chain so an intermediate local placement
  // cannot hide the grid frame. File references are iterative and bounded.
  const visited = new Set<number>();
  let ancestor: number | null = localPlacementId;
  while (ancestor !== null) {
    if (visited.size >= 10_000 || visited.has(ancestor)) return null;
    visited.add(ancestor);
    if (editor.getEntityType(ancestor)?.toUpperCase() !== 'IFCLOCALPLACEMENT') return null;
    const attrs = readPlacementAttributes(dataStore, view, editor, ancestor);
    if (!attrs) return null;
    const parent = attrs[0];
    ancestor = parent === null || parent === undefined ? null : asExpressIdRef(parent);
    if (parent !== null && parent !== undefined && ancestor === null) return null;
  }

  const localPlacementAttrs = readPlacementAttributes(dataStore, view, editor, localPlacementId);
  if (!localPlacementAttrs) return null;

  // IfcLocalPlacement.RelativePlacement is at index 1
  // ([0] = PlacementRelTo (parent placement)).
  const axisPlacementId = asExpressIdRef(localPlacementAttrs[1]);
  if (axisPlacementId === null) return null;

  const axisAttrs = readPlacementAttributes(dataStore, view, editor, axisPlacementId);
  if (!axisAttrs) return null;

  // IfcAxis2Placement3D.Location at index 0.
  const cartesianPointId = asExpressIdRef(axisAttrs[0]);
  if (cartesianPointId === null) return null;

  const pointAttrs = readPlacementAttributes(dataStore, view, editor, cartesianPointId);
  if (!pointAttrs) return null;

  const coordinates = asCoordinateTriple(pointAttrs[0]);
  if (!coordinates) return null;

  return { localPlacementId, axisPlacementId, cartesianPointId, coordinates };
}

/** Pure preview shared by atomic preflight and the placement writer. */
export function translatedCoordinates(coordinates: readonly number[], delta: readonly number[]): [number, number, number] | null {
  const next: [number, number, number] = [coordinates[0] + delta[0], coordinates[1] + delta[1], coordinates[2] + delta[2]];
  return delta.every(Number.isFinite) && next.every(Number.isFinite) ? next : null;
}

export type TranslateResult =
  | {
      ok: true;
      oldCoordinates: [number, number, number];
      newCoordinates: [number, number, number];
      remesh?: number[];
      carried?: number[];
      leftBehind?: number[];
    }
  | { ok: false; reason: string };

function writeProductPosition(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor,
  expressId: number,
  chain: PlacementChain,
  next: [number, number, number],
  options: { readonly refreshAttachedTops?: boolean },
): TranslateResult {
  const type = editor.getEntityType?.(expressId)?.toUpperCase() ?? '';
  const follows = /^(IFCROOF|IFCSLAB|IFCSLABSTANDARDCASE|IFCSLABELEMENTEDCASE)$/.test(type) || attachedKind(type) !== null;
  // A transform batch refits once after every root has its final placement.
  if (!follows || options.refreshAttachedTops === false) {
    const owned = ensureOwnedPlacement(dataStore, view, editor, expressId, chain, { point: true, targetCoordinates: next });
    if (!owned.ok) return owned;
    const written = owned.targetCoordinates ?? next;
    const coords = owned.pointDimensions === 2 ? [written[0], written[1]] : written;
    editor.setPositionalAttribute(owned.chain.cartesianPointId, 0, coords);
    return {
      ok: true,
      oldCoordinates: chain.coordinates,
      newCoordinates: written,
      ...(owned.carriedIds.length > 0 ? { carried: [...owned.carriedIds] } : {}),
      ...(owned.leftBehindIds.length > 0 ? { leftBehind: [...owned.leftBehindIds] } : {}),
    };
  }
  try {
    const fitted = editor.runAtomic(draft => {
      const draftView = draft.getMutationView();
      const owned = ensureOwnedPlacement(dataStore, draftView, draft, expressId, chain, { point: true, targetCoordinates: next });
      if (!owned.ok) throw new Error(owned.reason);
      const written = owned.targetCoordinates ?? next;
      const coords = owned.pointDimensions === 2 ? [written[0], written[1]] : written;
      draft.setPositionalAttribute(owned.chain.cartesianPointId, 0, coords);
      const remesh = refreshTopAttachmentsInStore({ dataStore, view: draftView, editor: draft }, [expressId], [expressId]);
      const final = resolvePlacementChain(dataStore, draftView, draft, expressId);
      if (!final) throw new Error('The translated placement cannot be read after fitting its attached top');
      return {
        newCoordinates: final.coordinates,
        remesh,
        ...(owned.carriedIds.length > 0 ? { carried: [...owned.carriedIds] } : {}),
        ...(owned.leftBehindIds.length > 0 ? { leftBehind: [...owned.leftBehindIds] } : {}),
      };
    });
    return { ok: true, oldCoordinates: chain.coordinates, ...fitted };
  } catch (error) { return { ok: false, reason: error instanceof Error ? error.message : String(error) }; }
}

/**
 * Translate an IfcProduct by `delta` (storey-local IFC Z-up). Reads
 * the current coordinates from the chain, adds the delta, clones any shared
 * placement records first, and writes back via `setPositionalAttribute`.
 */
export function translateProduct(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor,
  expressId: number,
  delta: [number, number, number],
  options: { readonly refreshAttachedTops?: boolean } = {},
): TranslateResult {
  const chain = resolvePlacementChain(dataStore, view, editor, expressId);
  if (!chain) {
    return {
      ok: false,
      reason: elementUnitRefusal(dataStore, view, expressId)
        ?? 'Entity placement is not a simple IfcLocalPlacement → IfcAxis2Placement3D → IfcCartesianPoint chain',
    };
  }
  const next = translatedCoordinates(chain.coordinates, delta);
  if (!next) return { ok: false, reason: 'Placement translation overflow: derived coordinates must be finite' };
  return writeProductPosition(dataStore, view, editor, expressId, chain, next, options);
}

/**
 * Set the entity's position to an exact absolute storey-local coordinate
 * without `old + (new - old)` floating-point drift (#15403).
 */
export function setProductPosition(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor,
  expressId: number,
  position: [number, number, number],
  options: { readonly refreshAttachedTops?: boolean } = {},
): TranslateResult {
  const chain = resolvePlacementChain(dataStore, view, editor, expressId);
  if (!chain) {
    return {
      ok: false,
      reason: elementUnitRefusal(dataStore, view, expressId)
        ?? 'Entity placement is not a simple IfcLocalPlacement → IfcAxis2Placement3D → IfcCartesianPoint chain',
    };
  }
  if (!position.every(Number.isFinite)) return { ok: false, reason: 'Placement coordinates must be finite' };
  return writeProductPosition(dataStore, view, editor, expressId, chain, position, options);
}
