/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Draws the roads and tree symbols of the 2D site plan on the terrain loaded with it. They are lines of the viewport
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
import { isSkirtMesh } from '@/lib/site-context/terrain-style';
import { currentPlanOwner } from '@/lib/site-context/worldwide-context-lifetime';
import { useViewerStore } from '@/store';

type Channel = 'roads' | 'trees';
type Overlay = { terrainId: string; lines: AnchoredRendererLineVertices };

interface RoadsUploadTarget {
  setLineOverlay(channel: Channel, vertices: RendererLineVertices | null, options?: { sectionClipped?: boolean }): void;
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

async function snapshot({ meshes, frame }: Job, signal: AbortSignal) {
  if (meshes.some(isReleased)) throw new Error('The terrain’s geometry has been released from memory.');
  // Copies, as the model's own rotation is baked into its vertices, at any time.
  const terrain = meshes.map(mesh => modelRotationBaker.inModelFrame(mesh));
  const { layRoadsOnTerrain, terrainProjection } = await import('@/lib/site-context/terrain-roads');
  return { terrain, layRoadsOnTerrain, projection: await terrainProjection(frame, signal) };
}

/** The lines where the user has moved the terrain to. */
function placedLines({ origin, localVertices }: AnchoredRendererLineVertices, rotation: ModelRotation, translation: Translation): AnchoredRendererLineVertices {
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
  private roads: Overlay | null = null;
  private trees: Overlay | null = null;
  /** What the renderer was last given, and where. */
  private uploaded: Record<Channel, readonly unknown[]> = { roads: [null], trees: [null] };

  /** Draws on `target` until the returned function is called. */
  readonly connect = (target: RoadsUploadTarget, hidden: Entities, isolated: Entities | null): (() => void) => {
    this.target = target;
    this.hidden = hidden;
    this.isolated = isolated;
    this.uploaded = { roads: [null], trees: [null] };
    this.lay();
    this.draw();
    const unsubscribe = useViewerStore.subscribe((state, before) => {
      if (state.siteStreetscapePlan !== before.siteStreetscapePlan || state.siteContextCategories !== before.siteContextCategories
        || state.siteContextModels !== before.siteContextModels || state.models !== before.models
        || state.georefMutations !== before.georefMutations || state.anchorModelIdOverride !== before.anchorModelIdOverride) this.lay();
      if (state.models !== before.models || state.modelPlacement !== before.modelPlacement
        || state.siteRoadsVisible !== before.siteRoadsVisible || state.siteTreesVisible !== before.siteTreesVisible) this.draw();
    });
    return () => {
      unsubscribe();
      target.setLineOverlay('roads', null);
      target.setLineOverlay('trees', null);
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
    this.trees = null;
    this.draw();
    const { siteTerrainRoads, setSiteTerrainRoads, siteTerrainTrees, setSiteTerrainTrees } = useViewerStore.getState();
    if (siteTerrainRoads) setSiteTerrainRoads(null);
    if (siteTerrainTrees) setSiteTerrainTrees(null);
    if (!job) return;
    const abort = new AbortController();
    this.running = { job, abort };
    void this.build(job, abort.signal);
  }

  /** Use one snapshot. Publish the roads first so point sampling cannot hold up their display. */
  private async build(job: Job, signal: AbortSignal): Promise<void> {
    const { plan, terrainId, frame } = job;
    const { setSiteTerrainRoads, setSiteTerrainTrees } = useViewerStore.getState();
    const prepared = snapshot(job, signal);
    const layer = groundRoadLayer(plan);
    const record = {
      modelId: plan.modelId, terrainId, attribution: layer?.attribution ?? [], reasons: layer?.reasons ?? [],
      ...(layer?.limitedRadius === undefined ? {} : { limitedRadius: layer.limitedRadius }),
    };
    try {
      const { terrain, layRoadsOnTerrain, projection } = await prepared;
      const lines = await layRoadsOnTerrain(plan, terrain, frame, signal, { projection });
      if (signal.aborted) return;
      this.roads = { terrainId, lines };
      this.draw();
      const { limitMetres, gapMetres, offGround, unstated } = lines;
      setSiteTerrainRoads({ ...record, drawn: lines.localVertices.length > 0, limitMetres, gapMetres, offGround, unstated });
    } catch (error) {
      if (signal.aborted) return;
      console.warn('[site-context] The roads could not be laid on the terrain:', error);
      setSiteTerrainRoads({ ...record, drawn: false, limitMetres: null, gapMetres: 0, offGround: 0, unstated: 0,
        failed: error instanceof Error ? error.message : String(error) });
    }

    const trees = plan.layers.find(item => item.kind === 'tree');
    if (!trees || signal.aborted) return;
    const { attribution, reasons, limitedRadius, status } = trees;
    const source = { modelId: plan.modelId, terrainId, attribution, reasons, limitedRadius, status, records: trees.features.length };
    if (!source.records || status === 'unknown') {
      setSiteTerrainTrees({ ...source, counts: null });
      return;
    }
    try {
      if (!attribution.length) throw new Error('No source for the tree layer.');
      const { terrain, projection } = await prepared;
      const { layTreesOnTerrain } = await import('@/lib/site-context/terrain-trees');
      const { counts, ...lines } = await layTreesOnTerrain(trees, plan.bounds, terrain, projection);
      if (signal.aborted) return;
      this.trees = { terrainId, lines };
      this.draw();
      setSiteTerrainTrees({ ...source, counts });
    } catch (error) {
      if (signal.aborted) return;
      console.warn('[site-context] The tree points could not be placed:', error);
      setSiteTerrainTrees({ ...source, counts: null });
    }
  }

  private draw(): void {
    const { siteRoadsVisible, siteTreesVisible } = useViewerStore.getState();
    this.upload('roads', siteRoadsVisible ? this.roads : null);
    this.upload('trees', siteTreesVisible ? this.trees : null);
  }

  private upload(channel: Channel, overlay: Overlay | null): void {
    const { target } = this;
    if (!target) return;
    const { models, modelPlacement: placement } = useViewerStore.getState();
    const lines = overlay?.lines.localVertices.length && models.get(overlay.terrainId)?.visible ? overlay.lines : null;
    const rotation = lines && overlay ? placementFor(placement, overlay.terrainId).rotation : ZERO_ROTATION;
    const translation = lines && overlay ? displayedTranslation(placement, overlay.terrainId) : ZERO_TRANSLATION;
    const next = lines ? [lines, rotation, ...translation] : [null];
    const previous = this.uploaded[channel];
    if (next.length === previous.length && next.every((value, i) => value === previous[i])) return;
    this.uploaded[channel] = next;
    const drawn = lines && runGpuUpload(`setLineOverlay:${channel}`, () => {
      target.setLineOverlay(channel, placedLines(lines, rotation, translation), { sectionClipped: true });
      return true;
    });
    if (!drawn) target.setLineOverlay(channel, null);
  }
}

export function useTerrainRoads(rendererRef: RefObject<RoadsUploadTarget | null>, isInitialized: boolean, gpuRecoveryEpoch: number,
  hidden: Entities, isolated: Entities | null): void {
  const [overlay] = useState(() => new TerrainRoadsOverlay());
  useEffect(() => {
    if (rendererRef.current && isInitialized) return overlay.connect(rendererRef.current, hidden, isolated);
  }, [overlay, rendererRef, isInitialized, gpuRecoveryEpoch, hidden, isolated]);
}
