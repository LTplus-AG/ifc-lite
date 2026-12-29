/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import { firstProjAxis, type IfcAttributeValue, type IfcEntity } from '@ifc-lite/data';
// Import only the reference reader. The placement editor also pulls attachment writes into startup.
import { asExpressIdRef } from '../../../../../packages/create/src/in-store/edit/placement-reference.js';

/** One extractor per store, reused across every node read: the extractor is a
 *  stateless reader over `store.source`, and a placement pass touches thousands
 *  of chain nodes — allocating one per read multiplied garbage for nothing.
 *  Keyed weakly by the store so an unloaded model releases its extractor. */
const extractorByStore = new WeakMap<IfcDataStore, EntityExtractor>();

/** Minimal overlay surface for reading live placement mutations without pulling mutation/store slices. */
export interface PlacementMutationOverlay {
  isDeleted?(expressId: number): boolean;
  getNewEntity?(expressId: number): { expressId: number; type: string; attributes: IfcAttributeValue[] } | null;
  getEntityTypeMutation?(expressId: number): { readonly newType: string } | null | undefined;
  getPositionalMutationsForEntity?(expressId: number): ReadonlyMap<number, IfcAttributeValue> | null;
}

/** One decoded entity — its STEP type name and attribute list — or `null`
 *  when it is not in this store. The type comes off the SOURCE (the extractor
 *  re-reads the STEP record), not `store.entities.getTypeName`: the entity
 *  table only carries rooted/relevant entities and answers 'Unknown' for the
 *  resource-level placement chain this module spends its whole life in. */
export function entityOf(
  store: IfcDataStore,
  expressId: number,
  view?: PlacementMutationOverlay | null,
): IfcEntity | null {
  if (view?.isDeleted?.(expressId)) return null;
  // @raw-entity-enumeration-ok Compare passes an effectiveCompareStore snapshot; live placement callers pass `view` to overlay edits/creations/tombstones.
  const ref = store.entityIndex?.byId?.get(expressId) ?? store.deferredEntityIndex?.get(expressId);
  let entity: IfcEntity | null = null;
  if (ref && ref.byteLength > 0 && ref.byteOffset >= 0) {
    let extractor = extractorByStore.get(store);
    if (!extractor) {
      extractor = new EntityExtractor(store.source);
      extractorByStore.set(store, extractor);
    }
    entity = extractor.extractEntity(ref);
  }
  if (!entity && view?.getNewEntity) {
    const created = view.getNewEntity(expressId);
    if (created) entity = { expressId: created.expressId, type: created.type, attributes: created.attributes };
  }
  if (!entity) return null;
  const retype = view?.getEntityTypeMutation?.(expressId)?.newType;
  const edits = view?.getPositionalMutationsForEntity?.(expressId);
  if (!retype && !edits?.size) return entity;
  const attributes = edits?.size ? [...entity.attributes] : entity.attributes;
  if (edits?.size) for (const [index, value] of edits) attributes[index] = value;
  return { expressId: entity.expressId, type: retype ?? entity.type, attributes };
}

/** Attribute list of one entity, or `null` when it is not in this store. */
export function attributesOf(
  store: IfcDataStore,
  expressId: number,
  view?: PlacementMutationOverlay | null,
): IfcAttributeValue[] | null {
  return entityOf(store, expressId, view)?.attributes ?? null;
}

/** An entity reference as an express id — the shared placement rule
 *  (`asExpressIdRef`: bare number from the parser, `'#123'` string from the
 *  overlay editor), imported rather than restated, with its `null` mapped to
 *  this module's `undefined`-means-abstain convention. A STEP `$` arrives as
 *  `null` and answers `undefined`. */
export function asRef(value: IfcAttributeValue | undefined): number | undefined {
  return asExpressIdRef(value ?? null) ?? undefined;
}

/** One numeric attribute member, unwrapping the parser's `{ real }` box. */
function asNumber(value: IfcAttributeValue | undefined): number | undefined {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object' && !Array.isArray(value) && 'real' in value) {
    const real = (value as { real: number }).real;
    return typeof real === 'number' ? real : undefined;
  }
  return undefined;
}

/**
 * The `Coordinates` of an `IfcCartesianPoint` or the `DirectionRatios` of an
 * `IfcDirection`, padded to three components. IFC permits the 2D forms, and a
 * 2D point in a 3D placement means z = 0 rather than "unusable".
 *
 * Not `placement-core.ts`'s `asCoordinateTriple`: that one reads bare numbers
 * from an in-memory attribute graph, where this reads the extractor's decoded
 * form (which boxes reals as `{ real }`) and must ABSTAIN on a non-finite
 * member rather than coerce it — the two differ in exactly the ways this
 * module's failure policy demands.
 */
function triple(
  store: IfcDataStore,
  expressId: number | undefined,
  view?: PlacementMutationOverlay | null,
): [number, number, number] | undefined {
  if (expressId === undefined) return undefined;
  const raw = attributesOf(store, expressId, view)?.[0];
  // An empty coordinate list is not a 0D point at the origin, it is a
  // malformed entity — abstain like any other unreadable value.
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const out: [number, number, number] = [0, 0, 0];
  for (let axis = 0; axis < 3; axis++) {
    if (axis >= raw.length) break;
    const value = asNumber(raw[axis]);
    // A non-finite or non-numeric coordinate is not a placement we can compose
    // from; abstaining is the only answer that cannot fabricate a move.
    if (value === undefined || !Number.isFinite(value)) return undefined;
    out[axis] = value;
  }
  return out;
}

/** Unit vector, or `undefined` for a degenerate one. */
function normalize(v: readonly [number, number, number]): [number, number, number] | undefined {
  const length = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(length) || length === 0) return undefined;
  return [v[0] / length, v[1] / length, v[2] / length];
}

/**
 * Build the row-major 4x4 an `IfcAxis2Placement` denotes — `RelativePlacement`
 * is that SELECT, so both concrete forms must be read, each by its OWN
 * attribute layout:
 *
 * - `IfcAxis2Placement3D` — `[Location, Axis, RefDirection]`. The EXPRESS
 *   derivation: `Axis` is the local +Z (defaulting to global +Z),
 *   `RefDirection` seeds the local +X and is Gram-Schmidt-orthogonalised
 *   against Z, and +Y closes the right-handed frame as Z x X.
 * - `IfcAxis2Placement2D` — `[Location, RefDirection]`, only TWO attributes.
 *   The plane normal IS global +Z and `RefDirection` turns the frame about it.
 *   Reading this layout positionally as the 3D one takes the 2D RefDirection
 *   for the local +Z — a wrong-but-plausible frame, and a phantom geometry
 *   change the moment one revision migrates the placement to the 3D spelling.
 *
 * Anything else — a dangling reference, a non-placement entity, whatever a
 * future schema adds — ABSTAINS, the same whitelist rule
 * `composeWorldPlacement` applies one level up.
 */
export function axisPlacementMatrix(
  store: IfcDataStore,
  expressId: number | undefined,
  view?: PlacementMutationOverlay | null,
): number[] | undefined {
  if (expressId === undefined) return undefined;
  const entity = entityOf(store, expressId, view);
  if (!entity) return undefined;
  const type = entity.type.toUpperCase();
  if (type !== 'IFCAXIS2PLACEMENT3D' && type !== 'IFCAXIS2PLACEMENT2D') return undefined;
  const attrs = entity.attributes;
  // `Location` is a MANDATORY attribute, so an unreadable one — `$`, a
  // dangling reference, a non-numeric coordinate — is a malformed placement,
  // not a placement at the origin. Reading it as (0,0,0) would FABRICATE a
  // move the moment the other revision's location is real; abstaining is the
  // only answer that cannot. (`Axis`/`RefDirection` below genuinely are
  // optional, so those fall back per the EXPRESS derivation instead.)
  const location = triple(store, asRef(attrs[0]), view);
  if (!location) return undefined;
  // 2D: no Axis attribute exists; attrs[1] is the (2D) RefDirection.
  const axis = type === 'IFCAXIS2PLACEMENT3D' ? triple(store, asRef(attrs[1]), view) : undefined;
  const refDirection = triple(store, asRef(type === 'IFCAXIS2PLACEMENT3D' ? attrs[2] : attrs[1]), view);

  const z = (axis && normalize(axis)) ?? [0, 0, 1];
  // An absent RefDirection takes the renderer's fill, `firstProjAxis`: world
  // X projected onto the plane normal to Axis, as EXPRESS `IfcFirstProjAxis`
  // does. Next to the X axis, where that projection vanishes, it matches
  // `build_axis2_matrix` rather than a local choice, so an Axis of exactly -X
  // gets (0,-1,0), not world Y (#5922). A fill that differed from the
  // renderer's would turn this frame 180 degrees about the Axis relative to
  // the one the viewer draws.
  const seed = (refDirection && normalize(refDirection)) ?? firstProjAxis(z);
  const dot = seed[0] * z[0] + seed[1] * z[1] + seed[2] * z[2];
  const x = normalize([seed[0] - z[0] * dot, seed[1] - z[1] * dot, seed[2] - z[2] * dot]);
  // A RefDirection parallel to Axis leaves nothing to orthogonalise. The file
  // is malformed; abstaining beats inventing an X axis of our own choosing,
  // because the two revisions might invent different ones.
  if (!x) return undefined;
  const y: [number, number, number] = [
    z[1] * x[2] - z[2] * x[1],
    z[2] * x[0] - z[0] * x[2],
    z[0] * x[1] - z[1] * x[0],
  ];
  return [
    x[0], y[0], z[0], location[0],
    x[1], y[1], z[1], location[1],
    x[2], y[2], z[2], location[2],
    0, 0, 0, 1,
  ];
}

/** Row-major 4x4 product, `a` applied after `b` (i.e. parent x child). */
export function multiply(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let row = 0; row < 4; row++) {
    for (let column = 0; column < 4; column++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[row * 4 + k]! * b[k * 4 + column]!;
      out[row * 4 + column] = sum;
    }
  }
  return out;
}
