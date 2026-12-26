/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The storey's own plan frame, expressed in the MODEL'S WORLD FRAME — the whole
 * `IfcLocalPlacement` chain the storey hangs from (storey axis ∘ building ∘
 * site ∘ …), composed, in metres — plus the two folds between that frame and
 * the storey-local one.
 *
 * Why this exists. `addSpaceToStore` authors the outer curve under a placement
 * whose `PlacementRelTo` is the storey's own placement, so every coordinate it
 * is handed is read back through that chain. A producer that already works in
 * world coordinates — anything derived from rendered geometry, which has the
 * chain baked in — must therefore divide the chain out first, or the reader
 * applies it a second time and the room lands a whole site offset and rotation
 * away from the walls it was drawn between. The headless producers
 * (`extractWallSegmentsForStorey`, `existingSpaceFootprintsByStorey`) are
 * storey-local for exactly this reason; these two functions let a world-frame
 * producer join them.
 *
 * Refusing rather than guessing is deliberate in both failure modes below. A
 * subtly turned room is not visible in the tool that drew it: it shows up when
 * somebody else opens the exported file, or when the area is quoted in a
 * schedule.
 */

import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import type { IfcAttributeValue } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { AnchorEntityReader } from './resolve-anchor.js';
import type { OverlayWallReader } from './placement-frame.js';
import type { Vec2 } from './auto-space-detect.js';
import { safeLengthUnitScale } from './length-unit-scale.js';
import {
  numericAttr,
  readEntity,
  readVec3,
  storeyFrameAboveBy,
  storeyPlacementChain,
} from './placement-frame.js';

/**
 * A storey's placement chain reduced to a planar rigid motion in the model's
 * world frame, in metres: `world = R · storeyLocal + origin`, with `R` the
 * rotation whose first column is `axisX`.
 */
export interface StoreyPlanFrame {
  /** The storey origin in world-frame metres. */
  origin: Vec2;
  /** The storey's local X axis in the world frame, unit length. */
  axisX: Vec2;
  /** The storey placement chain's composed IFC Z height in world-frame metres (absent when unplaced). */
  elevation?: number;
}

/** A placement `Axis` is treated as vertical within this of unit +Z. */
const VERTICAL_EPS = 1e-6;

/** The frame of a storey that carries no placement at all: no transform. */
const IDENTITY_FRAME: StoreyPlanFrame = { origin: [0, 0], axisX: [1, 0] };

/**
 * Compose the storey's whole placement chain into a world-frame plan frame, in
 * metres.
 *
 * A storey with NO `ObjectPlacement` — it is OPTIONAL on `IfcProduct`, and real
 * files leave it out — gets the identity, which is the answer rather than a
 * guess: a product with no placement carries no transform, and the authoring
 * side materialises exactly that (an `IfcLocalPlacement` at the origin with no
 * `PlacementRelTo`) before it writes.
 *
 * Returns `null` — refusing, never approximating — when:
 *  - the storey itself will not read, so there is nothing to say;
 *  - any link in the chain will not read (a missing `RelativePlacement`,
 *    `Location`, or a dangling reference), so only part of the chain could be
 *    composed and a partial chain moves the geometry by the wrong amount;
 *  - any link tips out of plan — an `IfcAxis2Placement3D.Axis` that is not
 *    +Z — because a tilted chain has no planar inverse, and projecting it
 *    yields a room that is turned rather than one that is obviously wrong;
 *  - the chain closes on itself, so composing every link of it reaches no
 *    world frame to express the result in.
 */
export function storeyPlanFrame(
  store: IfcDataStore,
  storeyExpressId: number,
  view?: MutablePropertyView | null,
): StoreyPlanFrame | null {
  if (!store.source) return null;
  const extractor = new EntityExtractor(store.source);
  const reader = view ? new AnchorEntityReader(store, view) : null;
  const overlay = reader ? overlayFromReader(reader) : undefined;
  let scale: number | null | undefined;
  return readStoreyPlanFrame(
    store,
    extractor,
    overlay,
    Boolean(view),
    storeyExpressId,
    new Map(),
    () => (scale === undefined ? (scale = safeLengthUnitScale(store.source, store.entityIndex, 'storeyPlanFrame')) : scale),
  );
}

/**
 * Batch variant of {@link storeyPlanFrame} that shares one extractor, overlay
 * reader, entity cache, in-plan cache and length-unit scale across storeys.
 */
export function storeyPlanFrames(
  store: IfcDataStore,
  storeyExpressIds: readonly number[],
  view?: MutablePropertyView | null,
  existingReader?: AnchorEntityReader,
): Map<number, StoreyPlanFrame | null> {
  const result = new Map<number, StoreyPlanFrame | null>();
  if (!store.source || storeyExpressIds.length === 0) {
    for (const id of storeyExpressIds) result.set(id, null);
    return result;
  }
  const extractor = new EntityExtractor(store.source);
  const reader = view ? (existingReader ?? new AnchorEntityReader(store, view)) : null;
  const overlay = reader ? overlayFromReader(reader, new Map()) : undefined;
  const inPlanCache = new Map<number, boolean>();
  let scale: number | null | undefined;
  const getScale = () => (scale === undefined ? (scale = safeLengthUnitScale(store.source, store.entityIndex, 'storeyPlanFrame')) : scale);
  for (const id of storeyExpressIds) {
    result.set(id, readStoreyPlanFrame(store, extractor, overlay, Boolean(view), id, inPlanCache, getScale));
  }
  return result;
}

function overlayFromReader(
  reader: AnchorEntityReader,
  cache?: Map<number, { type: string; attributes: IfcAttributeValue[] } | null>,
): OverlayWallReader {
  return {
    getNewEntities: () => [],
    readEntity: (id) => {
      if (cache?.has(id)) return cache.get(id)!;
      const record = reader.entity(id);
      // Native StoreEditor fields are strings/IfcAttributeValue positional values.
      const value = record ? { type: record.type, attributes: record.attributes as IfcAttributeValue[] } : null;
      cache?.set(id, value);
      return value;
    },
  };
}

function readStoreyPlanFrame(
  store: IfcDataStore,
  extractor: EntityExtractor,
  overlay: OverlayWallReader | undefined,
  hasView: boolean,
  storeyExpressId: number,
  inPlanCache: Map<number, boolean>,
  getScale: () => number | null,
): StoreyPlanFrame | null {
  const storey = readEntity(store, extractor, overlay, storeyExpressId);
  if (!storey || (hasView && storey.type?.toUpperCase() !== 'IFCBUILDINGSTOREY')) return null;
  if (numericAttr(storey.attributes[5]) === null) return IDENTITY_FRAME; // ObjectPlacement
  const chain = storeyPlacementChain(store, extractor, overlay, storeyExpressId);
  if (!chain || chain.size === 0) return null;
  for (const placementId of chain.keys()) {
    let ok = inPlanCache.get(placementId);
    if (ok === undefined) {
      ok = placementIsInPlan(store, extractor, placementId, overlay);
      inPlanCache.set(placementId, ok);
    }
    if (!ok) return null;
  }
  // `hops === chain.size` composes every link, so the result is expressed in
  // the frame the topmost link's parent would be in — the world frame, PROVIDED
  // the topmost link has no `PlacementRelTo`. `storeyPlacementChain` also stops
  // on a `PlacementRelTo` it has already visited, so a self-referential chain in
  // malformed IFC ends with a link that still has a parent, and composing every
  // link then lands in no frame at all rather than the world. Refuse.
  const last = [...chain.keys()][chain.size - 1];
  const lastPlacement = readEntity(store, extractor, overlay, last);
  if (lastPlacement && numericAttr(lastPlacement.attributes[0]) !== null) return null;
  const frame = storeyFrameAboveBy(store, extractor, overlay, chain, chain.size);
  if (!frame) return null;
  // A thrown or degenerate unit lookup is not a reason to author a space a
  // thousand times too far out: the origin below is a translation in file
  // units, so a millimetre model read as metres moves the room by
  // kilometres. Refuse.
  const scale = getScale();
  if (scale === null) return null;
  return { origin: [frame.origin[0] * scale, frame.origin[1] * scale], axisX: frame.axisX, elevation: (frame.z ?? 0) * scale };
}

/**
 * World-frame point → the storey-local frame `addSpaceToStore` writes into:
 * `Rᵀ · (p − origin)`.
 */
export function toStoreyLocal(frame: StoreyPlanFrame, p: Vec2): Vec2 {
  const [c, s] = frame.axisX;
  const dx = p[0] - frame.origin[0];
  const dy = p[1] - frame.origin[1];
  return [c * dx + s * dy, -s * dx + c * dy];
}

/**
 * Storey-local point → the world frame: `R · p + origin`. The inverse of
 * {@link toStoreyLocal}, for reading storey-local geometry (an authored space
 * footprint) back into a world-frame comparison.
 */
export function fromStoreyLocal(frame: StoreyPlanFrame, p: Vec2): Vec2 {
  const [c, s] = frame.axisX;
  return [
    frame.origin[0] + c * p[0] - s * p[1],
    frame.origin[1] + s * p[0] + c * p[1],
  ];
}

/**
 * Whether one `IfcLocalPlacement`'s own axis keeps the chain in plan: its
 * `IfcAxis2Placement3D.Axis` is ABSENT — the +Z default the schema gives it —
 * or is present and reads as +Z.
 *
 * The split at `axisId` is the whole point. Everything above it (the placement,
 * its `RelativePlacement`, that axis placement) is read again by
 * `readOwnPlacementFrame`, which returns null for each, so reporting those as
 * in-plan here does not let them through — the composition refuses instead, and
 * the two checks do not disagree about which failure the caller is told about.
 * `Axis` is the exception: NOTHING else reads it. `readOwnPlacementFrame` takes
 * `Location` and `RefDirection` and never looks at it. So a present `Axis` that
 * dangles, will not parse, or is the zero vector has to be refused HERE or it
 * is silently taken for +Z — which is the guess this function exists to
 * prevent, on the one input where the guess cannot be checked.
 */
function placementIsInPlan(
  store: IfcDataStore,
  extractor: EntityExtractor,
  placementId: number,
  overlay?: OverlayWallReader,
): boolean {
  const placement = readEntity(store, extractor, overlay, placementId);
  if (!placement) return true;
  const axisPlacementId = numericAttr(placement.attributes[1]); // RelativePlacement
  if (axisPlacementId === null) return true;
  const axisPlacement = readEntity(store, extractor, overlay, axisPlacementId);
  if (!axisPlacement) return true;
  const axisId = numericAttr(axisPlacement.attributes[1]); // Axis
  if (axisId === null) return true; // absent: +Z by default, per IFC
  // Present from here on — any failure to read it is a refusal, not a default.
  const axisDir = readEntity(store, extractor, overlay, axisId);
  if (!axisDir) return false;
  const v = readVec3(axisDir.attributes[0]);
  if (!v) return false;
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!(len > 0) || !Number.isFinite(len)) return false;
  return Math.abs(v[0] / len) < VERTICAL_EPS
    && Math.abs(v[1] / len) < VERTICAL_EPS
    && v[2] / len > 0;
}
