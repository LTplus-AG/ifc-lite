/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Keeping each model's geometry in the state its placement's rotation declares.
 *
 * The placement state is the single source of truth for a heading; this is the
 * one place that makes the vertices agree with it. Committing, undoing,
 * redoing, importing and resetting all move the same declared value, so all
 * five arrive here and none needs its own geometry path.
 *
 * THREE ORDERING CONTRACTS, all load-bearing:
 *
 *  1. **Nothing else may rewrite a rotated model's vertices IN PLACE without
 *     bumping the content version.** A federation re-align must call
 *     {@link ModelRotationBaker.unbake} BEFORE it snapshots or restores
 *     anything, so a rotation can never end up baked inside a `preAlignment`
 *     snapshot — a snapshot that contained one would restore *to* a rotated
 *     state and the next bake would compound it.
 *
 *  2. **A baseline is invalidated per model, by that model's own meshes, and
 *     never by the store-wide `geometryContentVersion`.** That counter is
 *     shared: a collab update to ONE model bumps it for all of them, and
 *     reading every bump as a rewrite of every model would re-capture an
 *     untouched model's already-rotated vertices as "pristine" and turn it a
 *     second time. The only in-place rewrite of existing meshes is a re-align,
 *     which (1) already brackets.
 *
 *  3. **An operation that moves a model's RENDER FRAME rather than its geometry
 *     must move the baseline with it**, by calling {@link
 *     ModelRotationBaker.rebaseFrame} before it republishes the model. The
 *     federation RTC convergence (`hooks/ingest/federationRtcRebase.ts`, #4897)
 *     is that operation: it shifts each mesh's f64 `origin` and the
 *     `CoordinateInfo` anchor and leaves `positions` untouched, so contract (1)
 *     does not catch it — the vertices never change and un-baking around it
 *     would be wrong anyway, because a yaw and a pure translation commute and
 *     the already-baked heading rides along correctly. What does NOT ride along
 *     is the pristine copy: a baseline taken in the pre-convergence frame would
 *     restore pre-convergence origins, dropping the model back out of the
 *     shared frame on the next heading edit. The stored PIVOT is frame-relative
 *     for the same reason and is rebased beside it
 *     (`modelPlacementSlice.rebasePlacementFrame`).
 *
 * Nothing here relies on the identity of the geometry OBJECT. Streaming
 * (`appendGeometryBatch`) pushes meshes onto the live array and republishes it
 * under a new object without bumping the version, so a new object can carry
 * already-baked meshes; a collab replacement carries none of them. Baselines
 * are therefore keyed by MESH identity: a replacement is the case where no mesh
 * is known, an append the case where some are, and a mesh that is not in the
 * baseline has never been baked. That is what keeps rotating from compounding
 * on geometry that streams in after the user has set an angle.
 *
 * THE COROLLARY FOR AUTHORING: a mesh appended to a rotated model must be in
 * the model's own UNROTATED frame, exactly like a streamed batch, because it
 * will be turned once on arrival. A mesh built from IFC parameters already is
 * (a new authored element, and the wall / slab split, which rebuild their halves through
 * `addWall` / `addSlab`). A mesh DERIVED from live vertices is not: those are
 * baked. Such a path reads its source through {@link ModelRotationBaker.inModelFrame}
 * rather than the live mesh — a copy of the live bytes would be turned twice.
 *
 * Baselines cost a copy of a model's position and normal buffers, so one is
 * captured only when a model is actually rotated and released the moment its
 * rotation returns to zero.
 */

import { copyLiftedPositions } from '../held-lift.js';
import type { EntityWorldAabb, GeometryResult, MeshData, Vec3 } from '@ifc-lite/geometry';
import { applyModelRotation, standing, type ModelHeading } from './rotation-geometry.js';
import {
  baselineIsForeign, captureAppendedMeshBaselines, captureRotationBaseline, dropReleasedVertexBaselines,
  pruneMeshBaselines, rebaseBaselineByRtcDelta, remeasureLiveBounds,
  type MeshPrune, type RotationBaseline,
} from './rotation-baseline.js';
import { equalRotation, isZeroRotation, ZERO_ROTATION, type ModelRotation } from './rotation.js';
import { fromRenderTranslation, subtractTranslation, toRenderTranslation } from './translation.js';

type Geometry = Pick<GeometryResult, 'meshes' | 'displayOnlyMeshes' | 'coordinateInfo' | 'instancedGeometryAabbs'>;

export interface RotationTarget {
  geometry: Geometry | null | undefined;
  rotation: ModelRotation;
}

/** Where a mesh stands: the heading of its model (null: not turned), and the origin the mesh has without it. */
export interface MeshPlace { heading: ModelHeading | null; origin: MeshData['origin'] }
export interface ModelTurn { heading: ModelHeading; origins: ReadonlyMap<MeshData, MeshData['origin']> }

interface Entry {
  geometry: Geometry;
  baseline: RotationBaseline;
  applied: ModelRotation;
  /** Meshes came in that still stand unturned, whatever `applied` says. */
  owed?: boolean;
}

export class ModelRotationBaker {
  private entries = new Map<string, Entry>();
  /** What the turns of the {@link atomically} under way take to be undone. */
  private undo: Array<() => void> | null = null;

  /**
   * Run `run`; if it throws, every model turned in it stands again as before, in the same arrays. Memory can run out
   * between two models or two meshes of one (#14787), and then there is none for turning back.
   */
  atomically<T>(run: () => T): T {
    const outer = this.undo, undo = outer ?? (this.undo = []);
    const from = undo.length, entries = new Map(this.entries);
    try { return run(); } catch (error) {
      while (undo.length > from) undo.pop()?.();
      this.entries = entries;
      throw error;
    } finally { this.undo = outer; }
  }

  /**
   * Bring every target's geometry to its declared rotation.
   *
   * @returns the ids whose vertices this call actually moved — what the caller
   *   must bump the content version for and re-index.
   * `beforeRebuild` runs for a model just before its vertices are captured or
   *   rewritten, for what still has to go into them (`settle-moves.ts`).
   * All or nothing: when it throws, no model has moved.
   */
  reconcile(targets: ReadonlyMap<string, RotationTarget>, beforeRebuild?: (modelId: string) => void): string[] {
    return this.atomically(() => this.turn(targets, beforeRebuild));
  }

  private turn(targets: ReadonlyMap<string, RotationTarget>, beforeRebuild?: (modelId: string) => void): string[] {
    const moved: string[] = [];
    for (const [modelId, target] of targets) {
      const geometry = target.geometry;
      // An instanced-only model has no meshes but can still carry a declared
      // heading — its instanced boxes are what a bake turns (#4890).
      if (!geometry || (geometry.meshes.length === 0 && !geometry.displayOnlyMeshes?.length && !geometry.instancedGeometryAabbs?.size)) continue;
      let entry = this.entries.get(modelId);
      if (entry && baselineIsForeign(geometry, entry.baseline)) {
        // The meshes this baseline described are gone — the model was
        // replaced. It can no longer restore anything, so it must not be used to.
        this.entries.delete(modelId);
        entry = undefined;
      }
      if (!entry) {
        // No baseline is captured for an unrotated model: that is the common
        // case and a baseline is a copy of the whole geometry.
        if (isZeroRotation(target.rotation)) continue;
        beforeRebuild?.(modelId);
        entry = { geometry, baseline: captureRotationBaseline(geometry), applied: ZERO_ROTATION };
        this.entries.set(modelId, entry);
      } else {
        // A streamed batch appends to the SAME mesh array and republishes it as
        // a new object, so the object identity says nothing; the meshes do.
        // Baseline the pristine newcomers and re-bake, or they would stay
        // un-rotated while their neighbours are rotated.
        const { owed } = entry;
        entry.owed = true; // also if the capture stops half way
        entry.owed = captureAppendedMeshBaselines(geometry, entry.baseline) || owed;
        entry.geometry = geometry;
      }
      // A bounded-mode release can free a mesh's live buffers between bakes;
      // trim this baseline's own copy of the same memory whenever it is
      // visited, whether or not the angle changed this pass.
      dropReleasedVertexBaselines(geometry, entry.baseline);
      if (!entry.owed && equalRotation(entry.applied, target.rotation)) continue;
      beforeRebuild?.(modelId);
      const turned = entry, { applied, owed } = entry, back = standing(geometry, entry.baseline);
      this.undo?.push(() => { back(); turned.applied = applied; turned.owed = owed; });
      applyModelRotation(geometry, entry.baseline, target.rotation);
      moved.push(modelId);
      // Back at zero the geometry is the baseline, so holding the copy buys
      // nothing and costs a model's worth of buffers.
      if (isZeroRotation(target.rotation)) this.entries.delete(modelId);
      else entry.owed = false;
      entry.applied = { angle: target.rotation.angle, pivot: [...target.rotation.pivot] };
    }
    return moved;
  }

  /** Whether copies of the unturned meshes of this model are held. */
  holdsCopies(modelId: string): boolean { return this.entries.has(modelId); }

  /** The heading currently baked into `geometry` (or one `mesh` of it), or ZERO_ROTATION when unturned/unreconciled. */
  appliedRotation(modelId: string, geometry?: Geometry | null, mesh?: MeshData): ModelRotation {
    const entry = this.entries.get(modelId);
    if (!entry || (geometry && baselineIsForeign(geometry, entry.baseline))) return ZERO_ROTATION;
    if (mesh && !entry.baseline.meshes.has(mesh)) return ZERO_ROTATION;
    return entry.applied;
  }

  /** Where `mesh` stands now. */
  placeOf(modelId: string, mesh: MeshData): MeshPlace {
    const entry = this.entries.get(modelId);
    return { heading: this.headingOf(entry), origin: (entry?.baseline.meshes.get(mesh) ?? mesh).origin };
  }

  /** Where all meshes of a turned model stand now, to be kept: a change of anchor replaces the origins. Null: not turned. */
  turnOf(modelId: string): ModelTurn | null {
    const entry = this.entries.get(modelId), heading = this.headingOf(entry);
    if (!entry || !heading) return null;
    return { heading, origins: new Map([...entry.baseline.meshes].map(([mesh, { origin }]) => [mesh, origin])) };
  }

  private headingOf(entry: Entry | undefined): ModelHeading | null {
    if (!entry || isZeroRotation(entry.applied)) return null;
    const [px, , pz] = toRenderTranslation(entry.applied.pivot);
    return { angle: entry.applied.angle, px, pz };
  }

  /**
   * `mesh` as it stands in its model's own unrotated frame — what an authoring
   * path that derives new geometry from an existing element (duplicate) must
   * read, so the new mesh arrives pristine and is turned exactly once.
   *
   * The pristine bytes are read from the baseline, not recovered by rotating the
   * live vertices back: that is exact, and it is the same copy a zero angle
   * restores. A mesh no baseline describes has never been baked, so it is
   * returned as it is. Buffers are copies either way — the bake rewrites a
   * mesh's arrays in place, and a clone sharing them would be turned with it.
   */
  inModelFrame(mesh: MeshData): MeshData {
    for (const entry of this.entries.values()) {
      const pristine = entry.baseline.meshes.get(mesh);
      if (!pristine) continue;
      // A bounded-mode release emptied the live buffers, and
      // `dropReleasedVertexBaselines` trims the pristine copy to match — there
      // is nothing left to clone on either side, so fall through to the raw
      // (equally empty) copy below rather than hand back the placement fields
      // as if they were a vertex baseline.
      if (mesh.positions.length !== pristine.positions.length || pristine.positions.length === 0) break;
      const out: MeshData = { ...mesh, positions: copyLiftedPositions(pristine.positions),
        normals: pristine.normals ? new Float32Array(pristine.normals) : mesh.normals };
      if (pristine.origin) out.origin = [...pristine.origin]; else delete out.origin;
      if (pristine.localToWorld) out.localToWorld = [...pristine.localToWorld]; else delete out.localToWorld;
      if (pristine.geometryAabb) out.geometryAabb = pristine.geometryAabb; else delete out.geometryAabb;
      return out;
    }
    return { ...mesh, positions: copyLiftedPositions(mesh.positions),
      normals: mesh.normals ? new Float32Array(mesh.normals) : mesh.normals };
  }

  /** The unturned copy itself, for an edit that moves one element and must survive the next heading (#14907). */
  storedCopy(mesh: MeshData) {
    for (const { baseline } of this.entries.values()) {
      const pristine = baseline.meshes.get(mesh);
      if (pristine) return pristine;
    }
    return undefined;
  }

  /** Instanced-only authoring bounds in the same pristine frame as inModelFrame.
   * A replacement map installed by streaming is still pristine until reconciled;
   * only the exact map produced by a bake may read that bake's baseline. */
  instancedBoundsInModelFrame(geometry: Geometry, globalId: number): EntityWorldAabb | undefined {
    const live = geometry.instancedGeometryAabbs;
    if (!live) return undefined;
    for (const entry of this.entries.values()) {
      if (entry.baseline.bakedInstanced === live) return entry.baseline.instancedGeometryAabbs?.get(globalId);
    }
    return live.get(globalId);
  }

  /**
   * Put every rotated model back to its pristine geometry and forget the
   * baselines. Called before anything else re-bakes a model's vertices (see
   * contract 1); the declared rotations are untouched, so the next reconcile
   * re-applies them on top of whatever that operation produced.
   *
   * @returns the ids whose vertices this call moved.
   */
  unbake(geometryFor: (modelId: string) => Geometry | null | undefined): string[] {
    const moved: string[] = [];
    for (const [modelId, entry] of this.entries) {
      if (geometryFor(modelId) === entry.geometry && !isZeroRotation(entry.applied)) {
        entry.owed = true; // if memory runs out here, this model is turned again whatever `applied` says
        applyModelRotation(entry.geometry, entry.baseline, ZERO_ROTATION);
        moved.push(modelId);
      }
    }
    this.entries.clear();
    return moved;
  }

  /**
   * Follow one model's live geometry onto a new RTC anchor (contract 3): the
   * federation convergence moved its meshes by `delta` without a bake, so the
   * pristine copy a later restore writes back has to move by the same delta.
   *
   * `applied` — the heading already standing in the vertices — is re-expressed
   * too. Its pivot is a render-frame point like the declared one the store
   * rebases alongside this, and leaving it in the old frame would make the two
   * disagree: `reconcile` would read that as a changed rotation and re-bake a
   * model that has not turned, costing a vertex pass and a GPU re-upload on
   * every convergence. The re-bake would land in the same place — a bake is
   * absolute — so this is about work, not correctness.
   *
   * A no-op for a model with no baseline, which is every un-rotated model.
   */
  rebaseFrame(modelId: string, delta: Readonly<Vec3>): void {
    const entry = this.entries.get(modelId);
    if (!entry) return;
    rebaseBaselineByRtcDelta(entry.baseline, delta);
    // Render frame to engineering workspace axes; a point moves by `-delta`,
    // like the origins the convergence shifts.
    const workspace = fromRenderTranslation(delta);
    entry.applied = { angle: entry.applied.angle,
      pivot: subtractTranslation(entry.applied.pivot, workspace) };
  }

  /**
   * Follow the store's mesh-removal drain: forget the meshes it just pruned out
   * of the live geometry (#4935).
   *
   * A wall or slab split removes its source mesh from `geometryResult.meshes`
   * (`pruneGeometryMeshes`), and the baseline is the one place that still holds
   * a pristine COPY of it plus its share of the pristine extent. Left alone, it
   * pins that memory, hands fit-to-view and the section calculations an extent
   * that still covers geometry that is gone, and puts those bounds back on the next
   * zero-angle bake.
   *
   * Applied to EVERY baseline, like the prune itself: the drain carries
   * renderer global ids with no model id, and federated id ranges are disjoint,
   * so a model that owns none of them loses nothing.
   *
   * A no-op for an un-rotated model, which has no baseline at all.
   *
   * A SURVIVING baseline's LIVE extent is also re-measured here (#4947): the
   * angle has not changed, so `reconcile`'s `equalRotation` fast path never
   * runs {@link applyModelRotation} for this model, and the live
   * `coordinateInfo.shiftedBounds` — what fit-to-view and the section
   * calculations read — would otherwise keep covering the pruned mesh until
   * the next angle change. The remaining meshes are already rotated, so this
   * only re-measures; it does not re-bake.
   */
  pruneMeshes(prune: MeshPrune): void {
    for (const [modelId, entry] of this.entries) {
      const pruned = pruneMeshBaselines(entry.geometry, entry.baseline, prune);
      // The prune republishes the geometry as a NEW object. Following it keeps
      // `unbake`'s identity check true across a prune, and keeps
      // `bakedInstanced` pointing at the map the geometry now carries — that
      // map holds the boxes this baker already baked, and read as pristine
      // (`captureAppendedMeshBaselines`) they would be turned a second time.
      //
      // Only when the object actually CHANGED. The store's cache maps a
      // geometry nothing matched in to itself, and `bakedInstanced` is the only
      // record that a map on the geometry came from outside this baker
      // (`captureAppendedMeshBaselines`); overwriting it for an untouched model
      // would erase a pristine map installed by a streaming completion.
      const replacement = prune.replacements.get(entry.geometry);
      if (replacement && replacement !== entry.geometry) {
        entry.geometry = replacement;
        entry.baseline.bakedInstanced = replacement.instancedGeometryAabbs;
      }
      // Nothing left to restore: every mesh this baseline described is gone, so
      // holding it pins an extent that describes an empty model. The next
      // reconcile captures a fresh one from whatever the model still has.
      //
      // The INSTANCED boxes keep the baseline alive on their own. They are
      // drawn entities with no mesh of their own, their pristine copy lives
      // nowhere else, and `unbake` is what a federation re-align relies on to
      // un-turn them before it snapshots (contract 1). A model that is all
      // instanced-only geometry — one wall plus a few hundred columns, the wall
      // split away — would otherwise be left baked with nothing able to undo
      // it, and the re-align would snapshot the ROTATED boxes.
      if (entry.baseline.meshes.size === 0 && !entry.baseline.instancedGeometryAabbs?.size) {
        this.entries.delete(modelId);
        continue;
      }
      // The baseline survived: this model is still rotated (an entry with no
      // baseline left was just deleted above, and `reconcile` never creates
      // one for a zero angle), so its LIVE vertices are already at
      // `entry.applied` and only need re-measuring, not re-baking.
      if (pruned) remeasureLiveBounds(entry.geometry);
    }
  }

  /** Drop one model's baseline without restoring anything — the model and its
   * geometry are going away together. */
  forget(modelId: string): void {
    this.entries.delete(modelId);
  }

  /** Drop every baseline without restoring anything — for a teardown where the
   * geometry is going away with them. */
  clear(): void {
    this.entries.clear();
  }
}

/** One baker per session: the baselines it holds are the only record of what a
 * rotated model's pristine vertices were. */
export const modelRotationBaker = new ModelRotationBaker();
