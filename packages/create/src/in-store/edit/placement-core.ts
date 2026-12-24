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

import { asExpressIdRef } from './placement-reference.js';
import { attachedKind } from '../storey/storey-attached.js';
import { refreshTopAttachmentsInStore } from '../top-attachment-refresh.js';
import { EntityExtractor, resolveEffectiveEntityRecord, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';

/** Synchronous source decoding for headless edits. The viewer may override
 * this reader at boot; overlay reads never require a source buffer. */
export type SourceAttrsReader = (
  dataStore: IfcDataStore,
  expressId: number,
) => unknown[] | null;

let configuredSourceReader: SourceAttrsReader | null = (store, id) => {
  // @raw-entity-enumeration-ok source baseline; readAttributes applies positional overlay edits
  const byId = store.entityIndex?.byId;
  if (!store.source?.length || !byId) return null;
  const ref = byId.get(id);
  return ref ? new EntityExtractor(store.source).extractEntity(ref)?.attributes ?? null : null;
};

/**
 * Override the parser-backed source reader at app boot.
 * Pass `null` to disable source reads (used by tests).
 */
export function setSourceAttrsReader(reader: SourceAttrsReader | null): void {
  configuredSourceReader = reader;
}

type EntityAttrs = unknown[];
type PlacementEditor = Pick<StoreEditor, 'getNewEntity'> & Partial<Pick<StoreEditor, 'readNewEntity'>>;

/** Shared source callback baseline; effective placement reads add no decoder. */
function baseAttributes(dataStore: IfcDataStore, editor: PlacementEditor, expressId: number): EntityAttrs | null {
  const overlay = editor.readNewEntity ? editor.readNewEntity(expressId) : editor.getNewEntity(expressId);
  let attrs: EntityAttrs | null = null;
  if (overlay) {
    attrs = overlay.attributes.slice();
  } else if (configuredSourceReader) {
    attrs = configuredSourceReader(dataStore, expressId);
    if (!attrs) return null;
    attrs = attrs.slice();
  } else {
    // No source reader configured and no overlay entry — typical in
    // unit tests that don't wire `setSourceAttrsReader`. Treat as
    // "unknown entity" so callers fall back gracefully.
    return null;
  }
  return attrs;
}

/** #7315: only native placement owners use current named/retyped fields.
 * The general body/profile reader retains its existing positional contract. */
export function readPlacementAttributes(dataStore: IfcDataStore, view: MutablePropertyView, editor: PlacementEditor & Partial<Pick<StoreEditor, 'getEntityType'>>, expressId: number): EntityAttrs | null {
  if (view.isDeleted(expressId)) return null;
  const attributes = baseAttributes(dataStore, editor, expressId);
  if (!attributes) return null;
  const type = editor.getNewEntity(expressId)?.type ?? dataStore.getEntity(expressId)?.type ?? editor.getEntityType?.(expressId);
  if (!type) return null;
  return resolveEffectiveEntityRecord({ type, attributes }, {
    retype: view.getEntityTypeMutation(expressId)?.newType,
    named: view.getAttributeMutationsForEntity(expressId).map(({ name, value }) => [name, value] as const),
    positional: view.getPositionalMutationsForEntity(expressId) ?? [],
  }, dataStore.schemaVersion).attributes;
}

/**
 * Read the effective attribute list for an express id. Overlay-only
 * entities come from the StoreEditor; source entities come from the
 * original buffer. Positional-mutation overrides are layered on top so
 * a previously-translated point reads back its mutated coords.
 */
export function readAttributes(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  /** Only its overlay lookup is read, so the view itself will do. */
  editor: Pick<StoreEditor, 'getNewEntity'>,
  expressId: number,
): EntityAttrs | null {
  let attrs = baseAttributes(dataStore, editor, expressId);
  if (!attrs) return null;
  // Apply positional mutations so a partially-edited entity reflects
  // its current state (relevant when the user translates the same
  // entity twice — the second read must see the first delta).
  const mutated = view.getPositionalMutationsForEntity(expressId);
  if (mutated) {
    for (const [index, value] of mutated.entries()) {
      attrs[index] = value;
    }
  }
  return attrs;
}

/**
 * The attributes of a relationship as the next export writes them: `readAttributes`
 * leaves out an attribute edited by name and a changed class. Only a record with
 * such an edit pays for the full read, since a caller can go over every
 * relationship of a file.
 */
export function readRelationAttributes(dataStore: IfcDataStore, view: MutablePropertyView, editor: PlacementEditor, expressId: number): EntityAttrs | null {
  return view.getEntityTypeMutation(expressId) || view.getAttributeMutationsForEntity(expressId).length > 0
    ? readPlacementAttributes(dataStore, view, editor, expressId)
    : readAttributes(dataStore, view, editor, expressId);
}

export { asExpressIdRef };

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
 * surface a clear message rather than crashing.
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
  | { ok: true; oldCoordinates: [number, number, number]; newCoordinates: [number, number, number]; remesh?: number[] }
  | { ok: false; reason: string };

/**
 * Translate an IfcProduct by `delta` (storey-local IFC Z-up). Reads
 * the current coordinates from the chain, adds the delta, writes back
 * via `setPositionalAttribute`. Caller is responsible for batching
 * undo (the upstream `setPositionalAttribute` action already pushes a
 * single mutation onto the model's undo stack).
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
      reason:
        'Entity placement is not a simple IfcLocalPlacement → IfcAxis2Placement3D → IfcCartesianPoint chain',
    };
  }
  const next = translatedCoordinates(chain.coordinates, delta);
  if (!next) return { ok: false, reason: 'Placement translation overflow: derived coordinates must be finite' };
  const type = editor.getEntityType?.(expressId)?.toUpperCase() ?? '';
  const follows = /^(IFCROOF|IFCSLAB|IFCSLABSTANDARDCASE|IFCSLABELEMENTEDCASE)$/.test(type) || attachedKind(type) !== null;
  // A transform batch refits once after every root has its final placement.
  if (!follows || options.refreshAttachedTops === false) {
    editor.setPositionalAttribute(chain.cartesianPointId, 0, next);
    return { ok: true, oldCoordinates: chain.coordinates, newCoordinates: next };
  }
  try {
    const fitted = editor.runAtomic(draft => {
      draft.setPositionalAttribute(chain.cartesianPointId, 0, next);
      const remesh = refreshTopAttachmentsInStore({ dataStore, view: draft.getMutationView(), editor: draft }, [expressId], [expressId]);
      const final = resolvePlacementChain(dataStore, draft.getMutationView(), draft, expressId);
      if (!final) throw new Error('The translated placement cannot be read after fitting its attached top');
      return { newCoordinates: final.coordinates, remesh };
    });
    return { ok: true, oldCoordinates: chain.coordinates, ...fitted };
  } catch (error) { return { ok: false, reason: error instanceof Error ? error.message : String(error) }; }
}

/**
 * Set the entity's position to an absolute storey-local coordinate.
 * Convenience over `translateProduct` when the caller has a target
 * (e.g. a numeric form bound to current coordinates).
 */
export function setProductPosition(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor,
  expressId: number,
  position: [number, number, number],
): TranslateResult {
  const chain = resolvePlacementChain(dataStore, view, editor, expressId);
  if (!chain) {
    return {
      ok: false,
      reason:
        'Entity placement is not a simple IfcLocalPlacement → IfcAxis2Placement3D → IfcCartesianPoint chain',
    };
  }
  if (!position.every(Number.isFinite)) return { ok: false, reason: 'Placement coordinates must be finite' };
  return translateProduct(dataStore, view, editor, expressId, [position[0] - chain.coordinates[0], position[1] - chain.coordinates[1], position[2] - chain.coordinates[2]]);
}
