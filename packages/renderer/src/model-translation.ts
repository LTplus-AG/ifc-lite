/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { renderableCoordinates } from './renderable-coordinates.js';
import type { EntityMove } from './entity-move.js';
import type { Mesh } from './types.js';
import type { MeshData } from '@ifc-lite/geometry';
import { copyMeshShell } from '@ifc-lite/geometry/compact';
import type { BoundingBox } from './scene-raycaster.js';
import { InstancePlacements, yawEqual, type ModelYaw } from './instance-placement.js';
import type { InstanceFrame, InstanceSource, LocalBox } from './instance-frame.js';
import { followSourceGeometry, MeshPlacementCache } from './mesh-placement-cache.js';
import { worldAabbFromPieces } from './scene-geometry.js';
import {
  forEachMeshEntityWorldAabb, placedReleasedBoxes, placedReleasedUnion, recordReleasedSourceBox,
  type ReleasedEntityBoundsMap, type ReleasedEntityPiecesMap,
} from './released-entity-bounds.js';

type Offset = readonly [number, number, number];
type Bounds = { min: [number, number, number]; max: [number, number, number] };
type Drawable = { origin?: [number, number, number]; bounds?: Bounds; lodParts?: readonly { bounds: Bounds }[] };
const ZERO: Offset = [0, 0, 0];
export { yawEqual, type ModelYaw } from './instance-placement.js';

/** Validate before storing an offset, including when no drawables exist yet. */
export function assertModelTranslation(modelIndex: number, offset: Offset): void {
  if (!Number.isSafeInteger(modelIndex) || modelIndex < 0 || !renderableCoordinates(offset)) {
    throw new Error('Model translation requires a model index and three finite coordinates.');
  }
}

/** Validate a heading before storing it (see `ModelTranslations.setYaw`). */
export function assertModelYaw(yaw: ModelYaw | null): void {
  const f32Finite = (v: number) => Number.isFinite(Math.fround(v)); // also rejects NaN/Infinity before rounding
  if (yaw && !(Number.isFinite(yaw.angle) && f32Finite(yaw.px) && f32Finite(yaw.pz))) throw new Error('Model rotation requires a finite angle and pivot.');
}

const sum = (a: Offset, b: Offset): [number, number, number] => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const difference = (a: Offset, b: Offset): [number, number, number] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

function moveBounds(bounds: Bounds, delta: Offset): Bounds {
  return { min: sum(bounds.min, delta), max: sum(bounds.max, delta) };
}

/** The next place of a shape or a drawable, made but not yet taken. */
export interface StagedMesh { target: MeshData; origin: [number, number, number]; localToWorld: MeshData['localToWorld']; geometryAabb: MeshData['geometryAabb'] }
export interface StagedDrawable { target: Drawable; origin: [number, number, number]; bounds: Bounds | undefined; lodParts: Drawable['lodParts'] }
/** Take a place made before. Allocates nothing; what the place does not name stays. */
export function takeMeshPlace(place: StagedMesh): MeshData {
  const { target } = place;
  target.origin = place.origin;
  if (place.localToWorld) target.localToWorld = place.localToWorld;
  if (place.geometryAabb) target.geometryAabb = place.geometryAabb;
  return target;
}
export function takeDrawablePlace(place: StagedDrawable): void {
  const { target } = place;
  target.origin = place.origin;
  if (place.bounds) target.bounds = place.bounds;
  if (place.lodParts) target.lodParts = place.lodParts;
}

interface BatchPlacement { modelIndex: number; origin: Offset; bounds: Bounds | undefined; partBounds?: Bounds[] }

/** Scene-owned translations in renderer Y-up metres. Mesh vertices remain shared
 * and immutable: only double-precision local origins and batch draw origins move.
 * Every preview is evaluated against the baseline, never the previous preview. */
export class ModelTranslations {
  edit?: EntityMove;
  private authored = new WeakMap<Mesh, { base: number[]; written: number[]; offset: Offset; bounds?: Bounds; writtenBounds?: Bounds }>();
  private offsets = new Map<number, Offset>();
  private unfinished = new Set<number>();
  private pendingInstances = new Set<number>();
  instancesPending(index: number): boolean { return this.pendingInstances.has(index); }
  beginInstances(index: number): void { this.pendingInstances.add(index); }
  endInstances(index: number): void { this.pendingInstances.delete(index); }
  private yaws = new Map<number, ModelYaw>();
  private meshes = new MeshPlacementCache();
  private batches = new WeakMap<Drawable, BatchPlacement>();
  private instances = new InstancePlacements();
  private frames = new Map<number, InstanceFrame>();
  private releasedBounds = new WeakMap<BoundingBox, Bounds>();
  private releasedEntities: ReleasedEntityBoundsMap = new Map();
  private releasedPieceBoxes = new WeakMap<ReleasedEntityBoundsMap, ReleasedEntityPiecesMap>();

  get(modelIndex = 0): Offset { return this.offsets.get(modelIndex) ?? ZERO; }
  isPlaced(modelIndex = 0): boolean { return this.yaws.has(modelIndex) || this.get(modelIndex).some((value) => value !== 0); } // moved or turned from its source frame

  /**
   * A move of a whole model rewrites many parts, and memory can run out in between. Until {@link endMove} the next move,
   * also one to the same place, goes over all parts again. Each part must therefore be placed from its baseline.
   */
  isUnfinished(modelIndex: number): boolean { return this.unfinished.has(modelIndex); }
  beginMove(modelIndex: number): void { this.unfinished.add(modelIndex); }
  endMove(modelIndex: number): void { this.unfinished.delete(modelIndex); }

  set(modelIndex: number, offset: Offset): boolean {
    assertModelTranslation(modelIndex, offset);
    if (this.get(modelIndex).every((value, i) => value === offset[i])) return false;
    this.offsets.set(modelIndex, [...offset]);
    return true;
  }

  /** A copy, never the stored object: `placeInstances` compares this against
   * its own retained `entry.yaw` by value, so a caller mutating a borrowed
   * yaw in place would make a later placement wrongly see "unchanged" and
   * skip rewriting the instance buffer, leaving the render stale. */
  getYaw(modelIndex = 0): ModelYaw | null {
    const yaw = this.yaws.get(modelIndex);
    return yaw ? { ...yaw } : null;
  }

  /** `null` clears the model's rotation; an explicit zero angle is stored the
   * same way, so both restore the pristine instance transform bit-exactly.
   * The pivot is validated the same way `assertModelTranslation` validates an
   * offset: `Math.fround`-representable, not merely finite — `placeInstances`
   * writes it through `DataView.setFloat32`, so a pivot like `1e100` would
   * otherwise round to `Infinity` and poison every occurrence's bounds. */
  setYaw(modelIndex: number, yaw: ModelYaw | null): boolean {
    assertModelYaw(yaw);
    const next = yaw && yaw.angle !== 0 ? { angle: yaw.angle, px: yaw.px, pz: yaw.pz } : null;
    if (yawEqual(this.getYaw(modelIndex), next)) return false;
    if (next) this.yaws.set(modelIndex, next); else this.yaws.delete(modelIndex);
    return true;
  }

  /** Drop the source-keyed placed copies on a CPU release (why: `MeshPlacementCache`). */
  forgetPlacements(): void { this.meshes.forgetSources(); }

  /** Preserve source identity and source coordinates for export and re-alignment. */
  placeMesh(source: MeshData): MeshData { return takeMeshPlace(this.stageMesh(source)); }

  /** Where `source` stands at the model's offset, for {@link takeMeshPlace}. */
  stageMesh(source: MeshData): StagedMesh {
    let entry = this.meshes.get(source);
    if (!entry) {
      entry = { source, placed: copyMeshShell(source) }; // a spread would decode a compact shell
      this.meshes.set(entry);
    } else if (entry.source === source) followSourceGeometry(entry.placed, source); // a held copy passed back keeps its arrays (#11368)
    const delta = this.get(entry.source.modelIndex);
    const next: StagedMesh = { target: entry.placed, origin: sum(entry.source.origin ?? ZERO, delta), localToWorld: undefined, geometryAabb: undefined };
    if (entry.source.localToWorld) {
      next.localToWorld = entry.source.localToWorld.map((value, index) =>
        index === 3 ? value + delta[0] : index === 7 ? value + delta[1] : index === 11 ? value + delta[2] : value);
    }
    const box = entry.source.geometryAabb;
    if (box) next.geometryAabb = { ...box,
      min: sum(box.min, delta), max: sum(box.max, delta) };
    return next;
  }

  /** Public non-batched meshes carry placement in their draw/pick matrix.
   * Hydrated highlights already contain placed vertices and are rebuilt instead. */
  placeAuthoredMesh(mesh: Mesh): void {
    if (mesh.hydrated) return;
    const delta = this.get(mesh.modelIndex), matrix = mesh.transform.m;
    let entry = this.authored.get(mesh);
    if (!entry) {
      const base = [matrix[12], matrix[13], matrix[14]];
      entry = { base, written: [...base], offset: ZERO, bounds: mesh.bounds ? moveBounds(mesh.bounds, ZERO) : undefined, writtenBounds: mesh.bounds ? moveBounds(mesh.bounds, ZERO) : undefined };
      this.authored.set(mesh, entry);
    }
    if (entry.offset.every((value, index) => value === delta[index])) return;
    for (let axis = 0; axis < 3; axis++) {
      entry.base[axis] += matrix[12 + axis] - entry.written[axis];
      matrix[12 + axis] = entry.base[axis] + delta[axis];
      entry.written[axis] = matrix[12 + axis];
    }
    if (!mesh.bounds) entry.bounds = undefined;
    else if (!entry.bounds || !entry.writtenBounds) entry.bounds = moveBounds(mesh.bounds, entry.offset.map((v) => -v) as [number, number, number]);
    else for (const edge of ['min', 'max'] as const) for (let axis = 0; axis < 3; axis++) {
      entry.bounds[edge][axis] += mesh.bounds[edge][axis] - entry.writtenBounds[edge][axis];
    }
    if (entry.bounds) mesh.bounds = moveBounds(entry.bounds, delta);
    entry.writtenBounds = mesh.bounds ? moveBounds(mesh.bounds, ZERO) : undefined;
    entry.offset = delta;
  }

  /** Adopt detached appearance geometry already expressed in the placed frame. */
  sourceFromPlaced(mesh: MeshData): MeshData {
    const existing = this.meshes.get(mesh);
    if (existing) return existing.source;
    const delta = this.get(mesh.modelIndex);
    const source: MeshData = { ...mesh, origin: difference(mesh.origin ?? ZERO, delta) };
    if (mesh.localToWorld) source.localToWorld = mesh.localToWorld.map((value, index) =>
      index === 3 ? value - delta[0] : index === 7 ? value - delta[1] : index === 11 ? value - delta[2] : value);
    if (mesh.geometryAabb) source.geometryAabb = { ...mesh.geometryAabb,
      min: difference(mesh.geometryAabb.min, delta), max: difference(mesh.geometryAabb.max, delta) };
    const entry = { source, placed: mesh };
    this.meshes.set(entry);
    return source;
  }

  sourceMesh(mesh: MeshData): MeshData { return this.meshes.get(mesh)?.source ?? mesh; }

  forgetEntityBounds(id: number): void {
    this.releasedEntities.delete(id);
    this.releasedPieceBoxes.get(this.releasedEntities)?.delete(id);
  }

  clearFlatBounds(): void {
    this.releasedEntities.clear();
    this.releasedPieceBoxes = new WeakMap();
    this.releasedBounds = new WeakMap();
  }

  retainEntityBounds(pieces: ReadonlyMap<number, MeshData[]>): void {
    for (const [id, meshes] of pieces) {
      for (const mesh of meshes) {
        const source = this.sourceMesh(mesh);
        const box = worldAabbFromPieces([source], id);
        if (box) recordReleasedSourceBox(this.releasedEntities, this.releasedPieceBoxes, id, source.modelIndex ?? 0, box);
      }
    }
  }

  /** Merge pre-translation source bounds per model into retained released bounds (e.g. cold buckets at CPU release). */
  unionReleasedSourceBounds(
    id: number,
    byModel: ReadonlyMap<number, BoundingBox>,
    piecesByModel?: ReadonlyMap<number, readonly BoundingBox[]>,
  ): void {
    for (const [index, box] of byModel) {
      const pieces = piecesByModel?.get(index);
      if (pieces && pieces.length > 0) {
        for (const piece of pieces) recordReleasedSourceBox(this.releasedEntities, this.releasedPieceBoxes, id, index, piece);
      } else {
        recordReleasedSourceBox(this.releasedEntities, this.releasedPieceBoxes, id, index, box);
      }
    }
  }

  /** `retainEntityBounds`, grown batch by batch for ephemeral replay (#10264). */
  unionReleasedEntityBounds(meshes: readonly MeshData[]): void {
    for (const mesh of meshes) {
      const source = this.sourceMesh(mesh), index = source.modelIndex ?? 0;
      forEachMeshEntityWorldAabb(source, (eid, box) => {
        recordReleasedSourceBox(this.releasedEntities, this.releasedPieceBoxes, eid, index, box);
      });
    }
  }

  releasedEntityIds(modelIndex: number): number[] {
    return [...this.releasedEntities].filter(([, groups]) => groups.has(modelIndex)).map(([id]) => id);
  }

  hasReleasedEntity(id: number): boolean {
    return this.releasedEntities.has(id);
  }

  /** True when any released entity spans multiple pieces/models or shares an id with instanced/warm geometry. */
  hasReleasedPieceBoxes(
    instancedEntityMap?: ReadonlyMap<number, unknown>,
    meshDataMap?: ReadonlyMap<number, unknown>,
  ): boolean {
    if (this.releasedEntities.size === 0) return false;
    if ((this.releasedPieceBoxes.get(this.releasedEntities)?.size ?? 0) > 0) return true;
    const instanced = instancedEntityMap && instancedEntityMap.size > 0 ? instancedEntityMap : undefined;
    const warm = meshDataMap && meshDataMap.size > 0 ? meshDataMap : undefined;
    for (const [id, groups] of this.releasedEntities) {
      if (groups.size > 1) return true;
      if (instanced?.has(id) || warm?.has(id)) return true;
    }
    return false;
  }

  releasedEntityBounds(id: number, hiddenModels?: ReadonlySet<number>): BoundingBox | undefined {
    return placedReleasedUnion(this.releasedEntities, id, (m) => this.get(m), hiddenModels);
  }

  /** Per-piece/per-model placed released flat bounds for `id`, or `undefined` when none are retained. */
  releasedEntityBoxes(id: number, hiddenModels?: ReadonlySet<number>): BoundingBox[] | undefined {
    return placedReleasedBoxes(this.releasedEntities, this.releasedPieceBoxes.get(this.releasedEntities), id, (m) => this.get(m), hiddenModels);
  }

  sourceDrawableBounds(batch: Drawable): Bounds | undefined { return this.batches.get(batch)?.bounds ?? batch.bounds; }

  /** Released geometry retains only entity bounds. Keep their unrounded baseline
   * too, so repeated coarse previews do not accumulate coordinate cancellation. */
  placeReleasedBounds(box: BoundingBox, previous: Offset, modelIndex: number): BoundingBox {
    const base = this.releasedBounds.get(box) ?? {
      min: difference([box.min.x, box.min.y, box.min.z], previous),
      max: difference([box.max.x, box.max.y, box.max.z], previous),
    };
    const moved = moveBounds(base, this.get(modelIndex));
    const result = { min: { x: moved.min[0], y: moved.min[1], z: moved.min[2] },
      max: { x: moved.max[0], y: moved.max[1], z: moved.max[2] } };
    this.releasedBounds.set(result, base);
    return result;
  }

  /** Used when (re)building batches so a coarse translation cancels in f64 before
   * the residual vertex coordinates narrow to f32. All colours in a model share
   * the same frame, retaining bit-coincident highlights and overlay surfaces. */
  frameOrigin(base: Offset | null, modelIndex = 0): [number, number, number] | undefined {
    return base ? sum(base, this.get(modelIndex)) : undefined;
  }

  registerDrawable<T extends Drawable>(batch: T, modelIndex: number, alreadyPlaced = true): T {
    const delta = alreadyPlaced ? this.get(modelIndex) : ZERO, neg: Offset = [-delta[0], -delta[1], -delta[2]];
    if (this.edit) {
      const prior = this.batches.get(batch);
      // A new batch built while demoting a page survives a failed edit.
      if (prior) this.edit.onFailure(() => { this.batches.set(batch, prior); });
    }
    this.batches.set(batch, { modelIndex, origin: difference(batch.origin ?? ZERO, delta), bounds: batch.bounds ? moveBounds(batch.bounds, neg) : undefined, partBounds: batch.lodParts?.map((p) => moveBounds(p.bounds, neg)) });
    if (!alreadyPlaced) this.moveDrawable(batch);
    return batch;
  }

  reassignDrawable(batch: Drawable, modelIndex: number): void {
    const base = this.batches.get(batch);
    if (!base) { this.registerDrawable(batch, modelIndex, false); return; }
    base.modelIndex = modelIndex;
    this.moveDrawable(batch);
  }

  moveDrawable(batch: Drawable): void {
    const staged = this.stageDrawable(batch);
    if (staged) takeDrawablePlace(staged);
  }

  /** Where `batch` draws at its model's offset, for {@link takeDrawablePlace}; null if it was never registered. */
  stageDrawable(batch: Drawable): StagedDrawable | null {
    const base = this.batches.get(batch);
    if (!base) return null;
    const delta = this.get(base.modelIndex);
    const next: StagedDrawable = { target: batch, origin: sum(base.origin, delta), bounds: base.bounds && moveBounds(base.bounds, delta), lodParts: undefined };
    if (base.partBounds && batch.lodParts?.length === base.partBounds.length) {
      next.lodParts = batch.lodParts.map((p, i) => ({ ...p, bounds: moveBounds(base.partBounds![i]!, delta) }));
    }
    return next;
  }

  /** Place one occurrence buffer; the frame, the records and their baseline live in `InstancePlacements`. */
  placeInstances(
    data: ArrayBuffer, modelIndex: number, stride: number,
    canonicalAnchors?: Float64Array, canonicalMatrixTranslations?: Float32Array, box?: LocalBox,
  ): boolean {
    return this.instances.place(data, { delta: this.get(modelIndex), yaw: this.getYaw(modelIndex), frame: this.getInstanceFrame(modelIndex) },
      stride, canonicalAnchors, canonicalMatrixTranslations, box);
  }

  getInstanceFrame(modelIndex = 0): InstanceFrame | null { return this.frames.get(modelIndex) ?? null; }

  /** The frame federation alignment put this model in (#14862); null is the model's own. */
  setInstanceFrame(modelIndex: number, frame: InstanceFrame | null): boolean {
    if (this.getInstanceFrame(modelIndex) === frame) return false;
    if (frame) this.frames.set(modelIndex, frame); else this.frames.delete(modelIndex);
    return true;
  }

  /** What a move as drawn is in the source records of occurrence `i`. */
  instanceSourceMove(data: ArrayBuffer, i: number, delta: Offset): [number, number, number] { return this.instances.sourceMove(data, i, delta); }
  /** Where the model's own file places occurrence `i`, entity edits included. */
  instanceSourceAnchor(data: ArrayBuffer, i: number, canonicalAnchors?: Float64Array): [number, number, number] { return this.instances.sourceAnchor(data, i, canonicalAnchors); }
  /** The same for all occurrences. */
  instanceSource(data: ArrayBuffer, canonicalAnchors?: Float64Array): InstanceSource { return this.instances.source(data, canonicalAnchors); }

  clear(): void {
    this.offsets.clear();
    this.unfinished.clear();
    this.pendingInstances.clear();
    this.yaws.clear();
    this.authored = new WeakMap();
    this.meshes = new MeshPlacementCache();
    this.batches = new WeakMap();
    this.instances = new InstancePlacements();
    this.frames.clear();
    this.releasedBounds = new WeakMap();
    this.releasedEntities.clear();
    this.releasedPieceBoxes = new WeakMap();
  }
}
