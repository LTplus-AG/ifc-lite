/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Draws the roads of the 2D site plan on the terrain loaded with it. They are lines of the viewport
 * only: no model holds them, so nothing can select, measure or export them.
 */

import { useEffect, useState, type RefObject } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import { runGpuUpload } from '@/components/viewer/gpu-upload-guard';
import { canonicalRendererPlacement } from '@/hooks/ingest/federationCanonicalReference';
import type { ModelSpatialPlacement } from '@/hooks/ingest/federationAlign';
import { isFeatureEnabled } from '@/lib/features';
import { totalYupOffset } from '@/lib/geo/coordinate-frame';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { modelPointToWorkspacePoint, ZERO_ROTATION, type ModelRotation } from '@/lib/model-placement/rotation';
import { displayedTranslation, placementFor } from '@/lib/model-placement/state';
import { fromRenderTranslation, toRenderTranslation, ZERO_TRANSLATION, type Translation } from '@/lib/model-placement/translation';
import type { AnchoredRendererLineVertices, RendererLineVertices } from '@/lib/renderer/line-overlay-rte';
import { isReleasedMesh } from '@/lib/released-mesh-provenance';
import { modelPlacement } from '@/lib/site-context/site-context-anchor';
import { groundRoadLayer, type OwnedStreetscapePlan } from '@/lib/site-context/streetscape-plan';
import type { TerrainRoads } from '@/lib/site-context/terrain-roads';
import { isSkirtMesh } from '@/lib/site-context/terrain-style';
import { currentPlanOwner } from '@/lib/site-context/worldwide-context-lifetime';
import { useViewerStore } from '@/store';

interface RoadsUploadTarget {
  setLineOverlay(channel: 'roads', vertices: RendererLineVertices | null, options?: { sectionClipped?: boolean }): void;
}

/** What the lines are made from. Two equal ones give the same lines. */
interface Job {
  plan: OwnedStreetscapePlan;
  terrainId: string;
  meshes: MeshData[];
  frame: ModelSpatialPlacement;
  /** Everything the lines depend on; compared one by one. */
  inputs: unknown[];
}

const sameInputs = (a: Job | null, b: Job | null) => a === b
  || (a !== null && b !== null && a.inputs.length === b.inputs.length && a.inputs.every((input, i) => input === b.inputs[i]));

type Entities = ReadonlySet<number>;

/** A release empties the positions, and the indices too unless something else still uses them. */
const isReleased = (mesh: MeshData) => isReleasedMesh(mesh) || (mesh.positions.length === 0 && mesh.indices.length > 0);

/** The plan and the terrain, if both belong to the same project where it stands now. `running` is what the present lines are made from. */
function currentJob(running: Job | null, hidden: Entities, isolated: Entities | null): Job | null {
  // Drawing requests nothing from the plan's services, but the projection may need its definition.
  if (!isFeatureEnabled('privacy.third-party')) return null;
  const { siteStreetscapePlan: plan, siteContextCategories, siteContextModels, models } = useViewerStore.getState();
  const terrainId = siteContextCategories.terrain?.modelId;
  const terrainModel = terrainId ? models.get(terrainId) : undefined;
  const terrain = terrainModel?.geometryResult;
  const record = terrainId ? siteContextModels.get(terrainId) : undefined;
  const owner = plan ? models.get(plan.modelId) : undefined;
  if (!plan || !terrainId || !terrainModel || !terrain || !record || !owner
    || !currentPlanOwner(plan)) return null;
  if (plan.swissArea) {
    // Dropped GLBs and terrain left over from a different site cannot own this plan.
    if (record.fetchedArea !== plan.swissArea || siteContextCategories.terrain?.anchorModelId !== plan.modelId) return null;
  } else if (record.worldwideAnchor?.modelId !== plan.modelId || record.worldwideAnchor.declaration !== plan.declaration) return null;
  // Swiss tiles retain their own LV95 origin unless federation baked them into another renderer frame.
  const { frame } = modelPlacement(plan.swissArea ? terrainModel : owner);
  if (!frame) return null;
  const anyHasUvs = terrain.meshes.some(mesh => mesh.uvs);
  const meshes = terrain.meshes.filter(mesh => !isSkirtMesh(mesh, anyHasUvs)
    && !hidden.has(mesh.expressId) && (!isolated || isolated.has(mesh.expressId)));
  if (!meshes.length) return null;
  // Once its geometry is released from memory the terrain cannot change either: its lines stay.
  if (meshes.some(isReleased) && running?.plan === plan && running.terrainId === terrainId) return running;
  const { spatialReference, coordinateInfo } = canonicalRendererPlacement(frame);
  return {
    plan, terrainId, meshes, frame,
    inputs: [plan, terrainId, JSON.stringify([spatialReference, totalYupOffset(coordinateInfo)]),
      ...meshes.flatMap(mesh => [mesh.positions, mesh.indices, ...mesh.origin ?? []])],
  };
}

async function drape({ plan, meshes, frame }: Job, signal: AbortSignal): Promise<TerrainRoads> {
  if (meshes.some(isReleased)) throw new Error('The terrain’s geometry has been released from memory.');
  // Copies, as the model's own rotation is baked into its vertices, at any time.
  const terrain = meshes.map(mesh => modelRotationBaker.inModelFrame(mesh));
  const { layRoadsOnTerrain } = await import('@/lib/site-context/terrain-roads');
  return layRoadsOnTerrain(plan, terrain, frame, signal);
}

/** The lines where the user has moved the terrain to. */
function placedLines({ origin, localVertices }: TerrainRoads, rotation: ModelRotation, translation: Translation): AnchoredRendererLineVertices {
  const place = (x: number, y: number, z: number) =>
    toRenderTranslation(modelPointToWorkspacePoint(fromRenderTranslation({ x, y, z }), { rotation, translation }));
  const placed = place(...origin);
  if (rotation.angle === 0) return { origin: placed, localVertices };
  const turned = new Float32Array(localVertices.length);
  for (let i = 0; i < turned.length; i += 3) {
    const [x, y, z] = place(origin[0] + localVertices[i], origin[1] + localVertices[i + 1], origin[2] + localVertices[i + 2]);
    turned[i] = x - placed[0]; turned[i + 1] = y - placed[1]; turned[i + 2] = z - placed[2];
  }
  return { origin: placed, localVertices: turned };
}

const NO_ENTITIES: Entities = new Set();

/**
 * Keeps the renderer's lines in step with the store. It outlives a change of what is hidden or a
 * recovered GPU device, so that neither lays the roads anew.
 */
class TerrainRoadsOverlay {
  private target: RoadsUploadTarget | null = null;
  private hidden = NO_ENTITIES;
  private isolated: Entities | null = null;
  private running: { job: Job; abort: AbortController } | null = null;
  private roads: { terrainId: string; lines: TerrainRoads } | null = null;
  /** What the renderer was last given, and where. */
  private uploaded: readonly unknown[] = [null];

  /** Draws on `target` until the returned function is called. */
  readonly connect = (target: RoadsUploadTarget, hidden: Entities, isolated: Entities | null): (() => void) => {
    this.target = target;
    this.hidden = hidden;
    this.isolated = isolated;
    this.uploaded = [null];
    this.lay();
    this.draw();
    const unsubscribe = useViewerStore.subscribe((state, before) => {
      if (state.siteStreetscapePlan !== before.siteStreetscapePlan || state.siteContextCategories !== before.siteContextCategories
        || state.siteContextModels !== before.siteContextModels || state.models !== before.models
        || state.georefMutations !== before.georefMutations || state.anchorModelIdOverride !== before.anchorModelIdOverride) this.lay();
      if (state.models !== before.models || state.modelPlacement !== before.modelPlacement || state.siteRoadsVisible !== before.siteRoadsVisible) this.draw();
    });
    return () => {
      unsubscribe();
      target.setLineOverlay('roads', null);
      this.target = null;
      // React connects again at once if only an input changed; the lines are kept for that.
      queueMicrotask(() => { if (!this.target) this.start(null); });
    };
  };

  /** Lays the roads anew if something they are made from has changed. */
  private lay(): void {
    const present = this.running?.job ?? null;
    const job = currentJob(present, this.hidden, this.isolated);
    if (!sameInputs(job, present)) this.start(job);
  }

  private start(job: Job | null): void {
    this.running?.abort.abort();
    this.running = null;
    this.roads = null;
    this.draw();
    const { siteTerrainRoads, setSiteTerrainRoads } = useViewerStore.getState();
    if (siteTerrainRoads) setSiteTerrainRoads(null);
    if (!job) return;
    const abort = new AbortController(), { plan, terrainId } = job;
    this.running = { job, abort };
    const layer = groundRoadLayer(plan);
    const record = {
      modelId: plan.modelId, terrainId, attribution: layer?.attribution ?? [], reasons: layer?.reasons ?? [],
      ...(layer?.limitedRadius === undefined ? {} : { limitedRadius: layer.limitedRadius }),
    };
    drape(job, abort.signal).then(lines => {
      if (abort.signal.aborted) return;
      this.roads = { terrainId, lines };
      this.draw();
      const { limitMetres, gapMetres, offGround, unstated } = lines;
      setSiteTerrainRoads({ ...record, drawn: lines.localVertices.length > 0, limitMetres, gapMetres, offGround, unstated });
    }, (error: unknown) => {
      if (abort.signal.aborted) return;
      console.warn('[site-context] The roads could not be laid on the terrain:', error);
      setSiteTerrainRoads({ ...record, drawn: false, limitMetres: null, gapMetres: 0, offGround: 0, unstated: 0,
        failed: error instanceof Error ? error.message : String(error) });
    });
  }

  /** Gives the renderer the lines where the terrain stands now, or none while they are not to be seen. */
  private draw(): void {
    const { target, roads } = this;
    if (!target) return;
    const { models, modelPlacement: placement, siteRoadsVisible } = useViewerStore.getState();
    const lines = siteRoadsVisible && roads?.lines.localVertices.length && models.get(roads.terrainId)?.visible ? roads.lines : null;
    const rotation = lines && roads ? placementFor(placement, roads.terrainId).rotation : ZERO_ROTATION;
    const translation = lines && roads ? displayedTranslation(placement, roads.terrainId) : ZERO_TRANSLATION;
    const next = lines ? [lines, rotation, ...translation] : [null];
    if (next.length === this.uploaded.length && next.every((value, i) => value === this.uploaded[i])) return;
    this.uploaded = next;
    const drawn = lines && runGpuUpload('setLineOverlay:roads', () => {
      target.setLineOverlay('roads', placedLines(lines, rotation, translation), { sectionClipped: true });
      return true;
    });
    if (!drawn) target.setLineOverlay('roads', null);
  }
}

export function useTerrainRoads(rendererRef: RefObject<RoadsUploadTarget | null>, isInitialized: boolean, gpuRecoveryEpoch: number,
  hidden: Entities, isolated: Entities | null): void {
  const [overlay] = useState(() => new TerrainRoadsOverlay());
  useEffect(() => {
    if (rendererRef.current && isInitialized) return overlay.connect(rendererRef.current, hidden, isolated);
  }, [overlay, rendererRef, isInitialized, gpuRecoveryEpoch, hidden, isolated]);
}
