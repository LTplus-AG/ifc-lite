/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The geometry actions of `MutationSlice`: placement moves and rotation,
 * wall resize, the Split tool, the in-store element builders and duplicate,
 * plus the direction-to-offset step `duplicateEntity` sizes a copy with.
 */

import type {
  BeamInStoreParams,
  ColumnInStoreParams,
  DoorInStoreParams,
  DuplicateInStoreOptions,
  GenerateSpacesOptions,
  GenerateSpacesResult,
  MemberInStoreParams,
  PlateInStoreParams,
  ProfiledBeamInStoreParams,
  ProfiledColumnInStoreParams,
  ProfiledMemberInStoreParams,
  RoofInStoreParams,
  SlabInStoreParams,
  SpaceInStoreParams,
  WallInStoreParams,
  WindowInStoreParams,
} from '@ifc-lite/create';
import type { LinearElementType } from '@/lib/linear-element-edit.js';
import type { SlabLikeType } from '@/lib/slab-edit.js';
import type { TranslationKey } from '@/i18n';
import type { Point2D } from '@/lib/polygon-clip.js';
import type { HostedFillOutcome, HostedFillSpec } from './mutation-hosted-fill.js';

/**
 * IFC-space directions for {@link MutationSlice.duplicateEntity}.
 *
 * Axes match the IFC storey-local frame, which the user already sees
 * in the Raw STEP tab:
 * - +X / -X — east / west
 * - +Y / -Y — north / south
 * - +Z / -Z — up / down
 *
 * The slice converts these to a viewer-space delta when cloning the
 * source's meshes for immediate render.
 */
export type DuplicateDirection = '+X' | '-X' | '+Y' | '-Y' | '+Z' | '-Z';

/** Default direction used when neither the menu nor `⌘D` provides one. */
export const DUPLICATE_DEFAULT_DIRECTION: DuplicateDirection = '+X';

/** Fallback step in metres when the source has no mesh in geometry. */
export const DUPLICATE_FALLBACK_STEP = 1;

export interface ViewerBox {
  /** Per-axis sizes in viewer scene coordinates. */
  size: { x: number; y: number; z: number };
}

/**
 * Compute the IFC-space offset for a directional duplicate, sized to
 * the source's bounding box so the duplicate sits next to the source
 * (edge-to-edge) rather than overlapping it.
 *
 * Mapping (renderer is Y-up, IFC is Z-up):
 *   viewer X  = IFC X     (matching axis)
 *   viewer Y  = IFC Z     (up)
 *   viewer Z  = -IFC Y    (forward)
 */
export function ifcOffsetForDirection(dir: DuplicateDirection, bbox: ViewerBox): [number, number, number] {
  const sx = bbox.size.x || DUPLICATE_FALLBACK_STEP;
  const sy = bbox.size.z || DUPLICATE_FALLBACK_STEP; // viewer Z → IFC Y
  const sz = bbox.size.y || DUPLICATE_FALLBACK_STEP; // viewer Y → IFC Z
  switch (dir) {
    case '+X': return [sx, 0, 0];
    case '-X': return [-sx, 0, 0];
    case '+Y': return [0, sy, 0];
    case '-Y': return [0, -sy, 0];
    case '+Z': return [0, 0, sz];
    case '-Z': return [0, 0, -sz];
  }
}

/** Convert an IFC-space delta to the viewer's Y-up scene frame. */
export function viewerDeltaFromIfc(ifc: [number, number, number]): { x: number; y: number; z: number } {
  return { x: ifc[0], y: ifc[2], z: -ifc[1] };
}

export interface MutationGeometryActions {
  /**
   * Translate an IfcProduct by a storey-local delta (IFC Z-up) in METRES,
   * whatever the file's length unit (#6233). Walks
   * the placement chain to the terminal `IfcCartesianPoint` and writes
   * the new coordinates via `setPositionalAttribute` so the edit
   * stacks with other overlay mutations and undoes cleanly.
   *
   * Returns `{ ok: false }` for entities whose placement isn't a
   * simple `IfcLocalPlacement → IfcAxis2Placement3D → IfcCartesianPoint`
   * chain (mapped representations, 2D placements, non-product
   * entities). The viewer surfaces the reason as a toast.
   *
   * `batchId` (optional) tags the mutation so a drag that emits
   * many per-frame `translateEntity` calls collapses to one undo
   * step. The gizmo passes one id per drag; omit it for a
   * standalone move (e.g. a single numeric-input commit).
   */
  translateEntity: (
    modelId: string,
    expressId: number,
    deltaIfc: [number, number, number],
    batchId?: string,
  ) => { ok: true; newCoordinates: [number, number, number] } | { ok: false; reason: string };
  /**
   * Absolute version of `translateEntity` — replaces the entity's
   * storey-local position instead of adding a delta. Same chain
   * requirements apply.
   */
  setEntityPosition: (
    modelId: string,
    expressId: number,
    position: [number, number, number],
  ) => { ok: true; newCoordinates: [number, number, number] } | { ok: false; reason: string };
  /**
   * Rotate an IfcProduct about the storey-up Z axis by `deltaYaw`
   * radians. Updates RefDirection on the placement's
   * IfcAxis2Placement3D when one already exists.
   *
   * Refuses with `{ ok: false }` when the entity's placement has
   * no explicit RefDirection (the implicit `[1, 0, 0]` STEP
   * default). Materialising a fresh IfcDirection there would
   * require a multi-mutation atomic undo entry to avoid orphans
   * on undo, which the store doesn't have yet. Every entity
   * emitted by `@ifc-lite/create`'s in-store builders carries an
   * explicit RefDirection, so the refusal only trips on
   * hand-rolled source-buffer entities.
   */
  rotateEntity: (
    modelId: string,
    expressId: number,
    deltaYaw: number,
  ) => { ok: true; newYawZ: number } | { ok: false; reason: string };
  /**
   * Snapshot of the placement's current yaw about Z (radians) plus
   * the metadata the UI needs to render a rotation gizmo. Returns
   * null when the placement chain isn't translatable.
   */
  readEntityRotation: (
    modelId: string,
    expressId: number,
  ) => { yawZ: number; refDirection: [number, number, number] } | null;
  /**
   * Read the entity's storey-local placement coordinates in metres. Returns
   * null when the placement chain isn't a simple
   * `IfcLocalPlacement → IfcAxis2Placement3D → IfcCartesianPoint`
   * (i.e. when `translateEntity` / `setEntityPosition` wouldn't work
   * either). The action lazily creates the `StoreEditor` on first
   * call so it works on a freshly-loaded model that hasn't seen any
   * mutations yet — `MutablePropertyView` is the only thing
   * `PropertiesPanel` registers up front, and the editor is a thin
   * facade we can build on demand. Pairing the gate condition with
   * the existing read-actions keeps "is this entity movable?" and
   * "what are its coords?" answered by the same code path.
   */
  readEntityPosition: (
    modelId: string,
    expressId: number,
  ) => [number, number, number] | null;
  /**
   * Resize a rectangular-profile wall by setting new start AND end
   * points (storey-local metres). Updates the placement origin,
   * RefDirection, profile length, and profile origin as ONE undo step;
   * refuses walls that don't follow the `addWallToStore` shape.
   *
   * `batchId` joins an ongoing step: an endpoint drag passes one id for
   * all its frames (as the move gizmo does with `translateEntity`), and
   * then calls `refreshWallMesh` on release. Without it the local mesh
   * is rebuilt straight away (see `mutation-wall-resize.ts`).
   */
  resizeWall: (
    modelId: string,
    expressId: number,
    newStart: [number, number, number],
    newEnd: [number, number, number],
    batchId?: string,
  ) => { ok: true; newLength: number } | { ok: false; reason: string };
  /** Rebuild a resized wall's mesh locally and for collaborators. */
  refreshWallMesh: (modelId: string, expressId: number) => void;
  /**
   * Whether the Split tool can cut this element, and which commit action
   * does it — the one predicate the Split button and every commit path
   * share (`lib/split-target.ts`, #6233). A refusal carries the catalogue
   * key of its reason for the disabled button's tooltip / error notice.
   */
  readSplitTarget: (
    modelId: string,
    expressId: number,
  ) => { ok: true; kind: 'wall' | 'linear' | 'slab' } | { ok: false; reasonKey: TranslationKey };
  /**
   * Read a wall's current start/end (storey-local metres) so the UI can
   * render endpoint handles. Returns null for non-rectangle walls.
   */
  readWallEndpoints: (
    modelId: string,
    expressId: number,
  ) => { start: [number, number, number]; end: [number, number, number]; thickness: number; height: number } | null;
  /**
   * Split a rectangle-profile wall at `distance` metres along its
   * axis (from the wall's start). Split identity policy
   * (`lib/split-guid.ts`, #6233): the longer piece stays the source
   * wall, shortened in place, keeping its express id, GlobalId, rels
   * and the openings inside it; one new wall with a derived GlobalId
   * takes the other piece, and only the openings inside it move.
   * `left` / `right` are the pieces in axis order; one of them is the
   * source. One Ctrl+Z undoes the whole split
   * (`store/slices/mutation-split.ts`).
   */
  splitWallAtDistance: (
    modelId: string,
    expressId: number,
    distanceFromStart: number,
  ) => { ok: true; left: { expressId: number; globalId: number }; right: { expressId: number; globalId: number }; openings: { toLeft: number; toRight: number; skipped: number } } | { ok: false; reason: string };
  /**
   * Read-only helper for the Split-tool live preview: projects an
   * arbitrary storey-local 3D cursor onto the wall axis and returns
   * how far along the wall (in metres from start) it lands, plus
   * the wall's total length so the UI can show "1.42 m / 3.50 m".
   *
   * Returns null when the entity isn't a resizable wall.
   */
  readWallSplitProjection: (
    modelId: string,
    expressId: number,
    cursorStoreyLocal: [number, number, number],
  ) => { distance: number; length: number; cutPoint: [number, number, number]; axis: [number, number, number] } | null;
  /**
   * Split a linear element (`IfcBeam` / `IfcColumn` / `IfcMember`)
   * at `distance` metres from start, under the same identity policy
   * as `splitWallAtDistance`: the longer piece is the source with its
   * extrusion shortened (and its start moved to the cut when the far
   * piece is the longer one); one new element takes the other piece.
   */
  splitLinearElementAtDistance: (
    modelId: string,
    expressId: number,
    distanceFromStart: number,
  ) => { ok: true; left: { expressId: number; globalId: number }; right: { expressId: number; globalId: number } } | { ok: false; reason: string };
  /**
   * Linear-element analogue of `readWallSplitProjection`. Returns
   * null when the entity isn't an `addBeam` / `addColumn` /
   * `addMember` -shaped element.
   */
  readLinearElementSplitProjection: (
    modelId: string,
    expressId: number,
    cursorStoreyLocal: [number, number, number],
  ) => { distance: number; length: number; cutPoint: [number, number, number]; axis: [number, number, number]; elementType: LinearElementType } | null;
  /**
   * Read a slab-like element's storey-local footprint polygon so
   * the Split overlay can render the live cut-line preview. The
   * footprint comes back in storey-local 2D (XY) with the
   * placement origin already added. Returns null for non-slab
   * selections or representations the chain resolver doesn't
   * support (mapped shapes, tessellated faces, etc).
   */
  readSlabFootprint: (
    modelId: string,
    expressId: number,
  ) => { footprint: Point2D[]; elementType: SlabLikeType; storeyElevation: number; thickness: number } | null;
  /**
   * Split a slab-like element (IfcSlab / IfcRoof / IfcPlate /
   * IfcSpace) along a cut line defined by two storey-local 2D
   * points. The larger-area piece stays the source, its profile
   * rewritten to the clipped polygon (`IfcArbitraryClosedProfileDef`);
   * one new element with a derived GlobalId takes the other piece
   * (`store/slices/mutation-split-slab.ts`, #6233).
   *
   * Selection moves to whichever half contains the second click,
   * so the user can keep editing the new piece immediately.
   */
  splitSlabByLine: (
    modelId: string,
    expressId: number,
    cutA: [number, number],
    cutB: [number, number],
  ) => { ok: true; left: { expressId: number; globalId: number }; right: { expressId: number; globalId: number } } | { ok: false; reason: string };
  /**
   * Add a fully-anchored IfcColumn (and its sub-graph) to a parsed model.
   * Returns the new column's expressId, or null if the model can't be
   * resolved or the storey anchor lookup fails.
   */
  addColumn: (
    modelId: string,
    storeyExpressId: number,
    params: ColumnInStoreParams | ProfiledColumnInStoreParams
  ) => { expressId: number } | { error: string };
  /** Add an IfcWall anchored to a storey. */
  addWall: (
    modelId: string,
    storeyExpressId: number,
    params: WallInStoreParams
  ) => { expressId: number } | { error: string };
  /** Add an IfcSlab anchored to a storey. */
  addSlab: (
    modelId: string,
    storeyExpressId: number,
    params: SlabInStoreParams
  ) => { expressId: number } | { error: string };
  /** Add an IfcBeam anchored to a storey: a rectangle (`Width` x `Height`) or a parametric `Profile`. */
  addBeam: (
    modelId: string,
    storeyExpressId: number,
    params: BeamInStoreParams | ProfiledBeamInStoreParams
  ) => { expressId: number } | { error: string };
  /** Add a free-standing IfcDoor anchored to a storey. */
  addDoor: (
    modelId: string,
    storeyExpressId: number,
    params: DoorInStoreParams
  ) => { expressId: number } | { error: string };
  /** Add a free-standing IfcWindow anchored to a storey. */
  addWindow: (
    modelId: string,
    storeyExpressId: number,
    params: WindowInStoreParams
  ) => { expressId: number } | { error: string };
  /**
   * Cut an opening into a host wall (or slab), or place a door or window in
   * one: the whole graph as one undo batch, the host re-meshed with its void
   * (`mutation-hosted-fill.ts`). The one write path of the placing commands
   * and of `bim.store.addOpening` / `addHostedDoor` / `addHostedWindow`.
   * `batchId`: the running modeling transaction, which then re-meshes.
   */
  addHostedFill: (
    modelId: string,
    hostExpressId: number,
    spec: HostedFillSpec,
    batchId?: string,
  ) => HostedFillOutcome;
  /** Add an IfcSpace (room) — rectangle or polygon footprint. */
  addSpace: (
    modelId: string,
    storeyExpressId: number,
    params: SpaceInStoreParams,
  ) => { expressId: number } | { error: string };
  /** Add an IfcRoof: a flat slab-like rectangle or polygon, or a roof by footprint with EdgeSlopes. */
  addRoof: (
    modelId: string,
    storeyExpressId: number,
    params: RoofInStoreParams
  ) => { expressId: number } | { error: string };
  /** Add an IfcPlate (thin flat element) — slab-like rectangle or polygon. */
  addPlate: (
    modelId: string,
    storeyExpressId: number,
    params: PlateInStoreParams
  ) => { expressId: number } | { error: string };
  /** Add an IfcMember (generic structural — brace, post, strut). */
  addMember: (
    modelId: string,
    storeyExpressId: number,
    params: MemberInStoreParams | ProfiledMemberInStoreParams
  ) => { expressId: number } | { error: string };
  /** Auto-generate IfcSpace volumes for every enclosed area formed by the storey's walls
   *  (existing + overlay). `dryRun: true` detects without emitting — for live UI previews. */
  generateSpacesFromWalls: (
    modelId: string,
    storeyExpressId: number,
    options?: GenerateSpacesOptions,
  ) => GenerateSpacesResult | { error: string };
  /**
   * Duplicate an existing IfcRoot product in a chosen direction.
   * Offset magnitude is one source-bbox dimension along the picked
   * IFC axis (so a 3m wall steps 3m, a 0.4m column steps 0.4m).
   * Uses the same complete copy write as Paste and Array: assembly parts,
   * hosted openings and fillings travel with their host. Source meshes are
   * mirrored immediately and rebuilt through wasm. The complete copied
   * graph is one undo step; disconnected parent frames are refused.
   * Returns the new entity's express id, or an error message.
   */
  duplicateEntity: (
    modelId: string,
    sourceExpressId: number,
    direction?: DuplicateDirection,
    options?: DuplicateInStoreOptions
  ) => { expressId: number; globalId: number } | { error: string };
}
