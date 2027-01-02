/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The one plan-cut path (charter #6232, M2 §1.5): `Drawing2DGenerator` over
 * the model meshes, cut horizontally 1.2 m above a storey floor, mapped into
 * whatever 2D frame the caller draws in. The Model workspace's plan pane
 * (`usePlanCut`, workplane-local metres) runs on it.
 *
 * A cut is keyed by the caller (storey, geometry and mutation versions),
 * debounced 150 ms so a burst of edits costs one generation, and superseded
 * results are dropped. Above `meshLimit` meshes nothing is generated and the
 * result says `simplified`: the plan then draws wall axes only, because the
 * CPU cut runs on the main thread and grows with the whole model's triangles.
 *
 * Frames. For a 'y' (plan) cut `projectTo2D` yields (vertex x, vertex z) of
 * the live drawn meshes. `ModelRotationBaker` already bakes the model's heading
 * into those vertices while the renderer applies only `translation` on top, so
 * a plan point goes drawn-mesh frame → workspace
 * (`drawnMeshPointToWorkspacePoint`, bridging any in-flight heading not yet
 * baked) → workplane-local (`Workplane.renderToLocal`).
 */

import { withCutGeometry } from '@/lib/geometry-backing/cut-readback';
import { meshIsResident } from '@/lib/geometry-backing/geometry-readback';
import { releasedGeometryMetadataVersion } from '@/lib/geometry-backing/released-geometry-metadata';
import { keepsFlatMeshesStored, ModelShapesUnreadableError } from '@/lib/geometry-backing/stored-flat-meshes';
import { storedSceneReadFor, subscribeStoredSceneRead } from '@/lib/geometry-backing/stored-scene-read';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { resolvePlanCutMeshes, verifyPlanCutStored } from './plan-cut-stored';
import { useReleasedGeometryRevision } from '@/lib/geometry-backing/use-released-geometry-revision';
import { createSectionConfig, type Drawing2D, type Drawing2DGenerator, type DrawingMeshSource } from '@ifc-lite/drawing-2d';
import { loadDrawing2DHeavy } from '@/lib/drawing/load-drawing-2d-heavy';
import { singleMaterialCutKey } from '@/lib/drawing/single-material-cut-key';
import { yieldForPaint } from '@ifc-lite/data';
import type { MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { selectModelMeshes } from '@/lib/type-view-visibility';
import type { Vec2 } from '@/lib/snap/types';
import type { Workplane } from '@/lib/commands/modeling/types';
import { displayedTranslation, placementFor, type PlacementState } from '@/lib/model-placement/state';
import { drawnMeshPointToWorkspacePoint, workspacePointToDrawnMeshFrame, type ModelRotation, type PointPlacement } from '@/lib/model-placement/rotation';
import { modelRotationBaker } from '@/lib/model-placement/rotation-bake';
import { fromRenderTranslation, toRenderTranslation } from '@/lib/model-placement/translation';

/** Cut height above the storey floor, metres (the architectural plan convention). */
export const PLAN_CUT_HEIGHT = 1.2;
export const PLAN_CUT_DEBOUNCE_MS = 150;
/**
 * Above this many model meshes the plan draws wall axes only. Measured on the
 * CPU cutter in the browser (#6232 M2.4 PR notes): AC20-FZK-Haus (317 meshes)
 * cuts in 26 ms, dental_clinic (4.9k meshes) in 134 ms; the cut grows with
 * the whole model's triangles and runs again after every edit, so the limit
 * sits well below the tens of thousands of meshes of the heavy fixtures.
 */
export const PLAN_CUT_MESH_LIMIT = 8000;

const SECTION_DEPTHS = { projectionDepth: 1.5, projectionBelowDepth: 1.4, projectionAboveDepth: 0.8 } as const;
const PLAN_CUT_BATCH_MESHES = 32;
const PLAN_CUT_YIELD_BUDGET_MS = 12;
const PLAN_CUT_YIELD_MESHES = 256;
const MAX_RELEASE_RETRIES = 2;

class ReleasedDuringPlanCutError extends Error {
  constructor() {
    super('Plan cut source buffers changed during cooperative yield');
    this.name = 'ReleasedDuringPlanCutError';
  }
}

/** Yield slices of `meshes` between event-loop turns so large plan cuts do not starve input or rendering. */
function cooperativePlanCutSource(meshes: readonly MeshData[], signal: AbortSignal, assertStable: () => void): DrawingMeshSource {
  const modelMeshes = selectModelMeshes(meshes as MeshData[]);
  return {
    async *pass() {
      let lastYield = performance.now();
      let sinceYield = 0;
      for (let i = 0; i < modelMeshes.length; i += PLAN_CUT_BATCH_MESHES) {
        signal.throwIfAborted();
        assertStable();
        const slice = modelMeshes.slice(i, i + PLAN_CUT_BATCH_MESHES);
        yield slice;
        sinceYield += slice.length;
        if (
          i + PLAN_CUT_BATCH_MESHES < modelMeshes.length
          && (sinceYield >= PLAN_CUT_YIELD_MESHES || performance.now() - lastYield >= PLAN_CUT_YIELD_BUDGET_MS)
        ) {
          await yieldForPaint();
          signal.throwIfAborted();
          assertStable();
          lastYield = performance.now();
          sinceYield = 0;
        }
      }
    },
  };
}

export interface PlanCutPolygon {
  /** The mesh's express id: the renderer's (global) id. */
  readonly entityId: number;
  readonly ifcType: string;
  readonly outer: readonly Vec2[];
  readonly holes: readonly (readonly Vec2[])[];
  /**
   * Joined with a like cut (`DrawingPolygon.outline`, #13061): the runs to stroke instead of the rings, so two walls
   * of one material show no mitre. Absent when the rings are the outline.
   */
  readonly outline?: readonly PlanCutRun[];
}

/** A run of a cut outline, open or closed. */
export interface PlanCutRun {
  readonly points: readonly Vec2[];
  readonly closed: boolean;
}

export interface PlanCutLine {
  readonly a: Vec2;
  readonly b: Vec2;
  readonly entityId: number;
  readonly category: string;
  /** Occluded (drawn dashed), vs visible. */
  readonly hidden: boolean;
}

export interface PlanCutResult {
  readonly polygons: readonly PlanCutPolygon[];
  readonly lines: readonly PlanCutLine[];
  readonly loading: boolean;
  /** The model was over the mesh limit; nothing was cut. */
  readonly simplified: boolean;
  /** Generation time of the last cut, ms (null before the first). */
  readonly ms: number | null;
  /** The result answers the current request (false while a newer one is pending). */
  readonly settled: boolean;
  /**
   * The cutter threw. Distinct from an empty result on purpose: an empty cut
   * reads exactly like a storey with nothing at the cut height.
   */
  readonly failed: boolean;
  /** User-facing reason when stored shapes could not be read or were displaced (#14770). */
  readonly failureReason?: string;
  /** Run the current request again (after a failure). */
  readonly retry: () => void;
}

export interface PlanCutRequest {
  /** Changes whenever the cut must be regenerated. */
  readonly key: string;
  /**
   * What the cut is OF (model and storey). While a newer cut of the same
   * scope is pending the previous one stays on screen (an edit must not
   * blank the plan); a result of another scope is never shown or picked.
   */
  readonly scope?: string;
  readonly modelId?: string;
  readonly hasStoredMeshes?: boolean;
  readonly meshes: readonly MeshData[];
  /** The cut plane height in the vertices' render frame (Y-up). */
  readonly cutY: number;
  /** Drawing 2D (vertex x, vertex z) → the caller's frame. */
  readonly map: (x: number, z: number) => Vec2;
  readonly meshLimit?: number;
}

const EMPTY: PlanCutResult = { polygons: [], lines: [], loading: false, simplified: false, ms: null, settled: true, failed: false, retry: () => {} };

/** A result plus the request key it answers. */
type KeyedResult = Omit<PlanCutResult, 'settled' | 'retry'> & { key: string | null; scope?: string; failedAt?: string };
const EMPTY_KEYED: KeyedResult = { polygons: [], lines: [], loading: false, simplified: false, ms: null, failed: false, key: null };

const identities = new WeakMap<object, number>();
let nextIdentity = 0;
/**
 * A stable number per object, for cut keys: a geometry result is replaced
 * (streamed batches, a re-mesh swapping one element's mesh) without every
 * version counter moving, and the cut must follow it.
 */
export function identityKey(value: object): number {
  let id = identities.get(value);
  if (id === undefined) {
    id = ++nextIdentity;
    identities.set(value, id);
  }
  return id;
}

/** Map a drawing into the caller's frame (pure; exported for tests). */
export function mapPlanDrawing(drawing: Pick<Drawing2D, 'cutPolygons' | 'lines'>, map: PlanCutRequest['map']): Pick<PlanCutResult, 'polygons' | 'lines'> {
  const ring = (pts: readonly { x: number; y: number }[]) => pts.map((p) => map(p.x, p.y));
  return {
    polygons: drawing.cutPolygons.map((p) => ({
      entityId: p.entityId, ifcType: p.ifcType, outer: ring(p.polygon.outer), holes: p.polygon.holes.map(ring),
      ...(p.outline ? { outline: p.outline.map((run) => ({ points: ring(run.points), closed: run.closed })) } : {}),
    })),
    lines: drawing.lines.map((l) => ({
      a: map(l.line.start.x, l.line.start.y),
      b: map(l.line.end.x, l.line.end.y),
      entityId: l.entityId,
      category: l.category,
      hidden: l.visibility === 'hidden',
    })),
  };
}

/** Run the plan cut for `request` (null = nothing to cut). */
export function usePlanCutDrawing(request: PlanCutRequest | null): PlanCutResult {
  const [result, setResult] = useState<KeyedResult>(EMPTY_KEYED);
  const genRef = useRef<Drawing2DGenerator | null>(null);
  const requestRef = useRef(request);
  requestRef.current = request;
  const key = request?.key ?? null;
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  // Released geometry (#10264): a cut that failed because its backing could not answer yet (released before
  // the seal) runs again once the backing state moves, as the section caps and the PDF source do. Only a
  // failed cut re-runs, and only for a revision newer than the one it failed under.
  const revision = useReleasedGeometryRevision();
  const revisionRef = useRef(revision);
  revisionRef.current = revision;
  const recheck = result.failed && result.key === key && result.failedAt !== revision ? revision : null;

  useEffect(() => {
    const req = requestRef.current;
    if (!req || (req.meshes.length === 0 && !req.hasStoredMeshes)) {
      setResult({ ...EMPTY_KEYED, key: req?.key ?? null, scope: req?.scope });
      return;
    }
    if (req.meshLimit !== undefined && req.meshes.length > req.meshLimit) {
      setResult({ ...EMPTY_KEYED, simplified: true, key: req.key, scope: req.scope });
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setResult((prev) => ({ ...prev, loading: true, simplified: false, failed: false }));
    const timer = setTimeout(() => {
      void (async () => {
        const started = performance.now();
        try {
          const { Drawing2DGenerator } = await loadDrawing2DHeavy();
          if (cancelled) return;
          const gen = genRef.current ?? new Drawing2DGenerator();
          genRef.current = gen;
          await gen.initialize();
          if (cancelled) return;
          const config = createSectionConfig('y', req.cutY, SECTION_DEPTHS);
          const resolved = await resolvePlanCutMeshes(req.modelId, req.meshes, controller.signal);
          if (cancelled || controller.signal.aborted) return;
          if (req.meshLimit !== undefined && resolved.meshes.length > req.meshLimit) {
            setResult({ ...EMPTY_KEYED, simplified: true, key: req.key, scope: req.scope });
            return;
          }
          if (resolved.meshes.length === 0) {
            setResult({ ...EMPTY_KEYED, key: req.key, scope: req.scope });
            return;
          }
          // Released geometry (#10264): read back the chunks meeting the cut and its projection bands.
          const depth = Math.max(SECTION_DEPTHS.projectionDepth, SECTION_DEPTHS.projectionBelowDepth, SECTION_DEPTHS.projectionAboveDepth);
          let drawing: Drawing2D | undefined;
          for (let releaseAttempt = 0; ; releaseAttempt++) {
            const releaseVersionBefore = releasedGeometryMetadataVersion();
            const startedResident = resolved.meshes.every(meshIsResident);
            const assertStable = () => {
              if (releasedGeometryMetadataVersion() !== releaseVersionBefore || (startedResident && !resolved.meshes.every(meshIsResident))) {
                throw new ReleasedDuringPlanCutError();
              }
            };
            try {
              drawing = await withCutGeometry(resolved.meshes as MeshData[], config.plane, depth, async (meshes) => {
                const liveState = useViewerStore.getState();
                const next = await gen.generateFromSource(
                  cooperativePlanCutSource(meshes, controller.signal, assertStable),
                  config,
                  // This caller supplies meshes, not extracted profiles. The existing
                  // silhouette path draws floors and their shafts below the cut (#9296).
                  {
                    includeProjection: true,
                    includeEdges: true,
                    includeHiddenLines: false,
                    mergeLines: true,
                    likeCuts: singleMaterialCutKey(liveState, liveState.ifcDataStore ?? null),
                    useGPU: false,
                    signal: controller.signal,
                  },
                );
                assertStable();
                return next;
              });
              if (resolved.stored && req.modelId) verifyPlanCutStored(resolved.stored, req.modelId);
              break;
            } catch (err) {
              if (err instanceof ReleasedDuringPlanCutError && !cancelled && !controller.signal.aborted && releaseAttempt < MAX_RELEASE_RETRIES) {
                continue;
              }
              throw err;
            }
          }
          if (cancelled) return;
          setResult({ ...mapPlanDrawing(drawing, req.map), loading: false, simplified: false, failed: false, ms: performance.now() - started, key: req.key, scope: req.scope });
        } catch (err) {
          if (cancelled || controller.signal.aborted) return;
          // An empty cut reads exactly like a storey with nothing at the cut,
          // so a failure is its own state (the plan says "Cut failed").
          console.warn('[plan-cut] generation failed', err);
          const failedAt = `${releasedGeometryMetadataVersion()}:${useViewerStore.getState().geometryContentVersion}`;
          const failureReason = err instanceof ModelShapesUnreadableError ? err.message : undefined;
          setResult({ ...EMPTY_KEYED, failed: true, failureReason, key: req.key, scope: req.scope, failedAt });
        }
      })();
    }, PLAN_CUT_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [key, attempt, recheck]);

  if (!request) return EMPTY;
  const { key: answered, scope, failedAt: _failedAt, ...rest } = result;
  const settled = answered === request.key;
  // Another storey's (or model's) cut is never drawn or picked in this frame.
  if (!settled && scope !== request.scope) return { ...rest, polygons: EMPTY.polygons, lines: EMPTY.lines, failed: false, settled, retry };
  return { ...rest, settled, retry };
}

/** The model placement a plan maps through (the renderer applies it on top of the vertices). */
export function modelPlacementOf(placements: PlacementState, modelId: string): PointPlacement {
  return { translation: displayedTranslation(placements, modelId), rotation: placementFor(placements, modelId).rotation };
}

/**
 * The cut height and the 2D → local map for a storey plan on `plane`. The
 * cut sits `PLAN_CUT_HEIGHT` above the storey floor, whatever the
 * workplane's own offset (`offset` is subtracted back out).
 */
export function planCutFrame(
  plane: Workplane,
  placement: PointPlacement,
  offset: number,
  baked: ModelRotation = placement.rotation,
): { cutY: number; map: PlanCutRequest['map'] } {
  const cut = plane.localToRender([0, 0, PLAN_CUT_HEIGHT - offset]);
  const vertex = toRenderTranslation(workspacePointToDrawnMeshFrame(fromRenderTranslation({ x: cut[0], y: cut[1], z: cut[2] }), placement, baked));
  const cutY = vertex[1];
  return {
    cutY,
    map: (x, z) => {
      const r = toRenderTranslation(drawnMeshPointToWorkspacePoint(fromRenderTranslation({ x, y: cutY, z }), placement, baked));
      const l = plane.renderToLocal(r);
      return [l[0], l[1]];
    },
  };
}

/** The session storey's plan cut, in workplane-local metres. */
export function usePlanCut(modelId: string | null, storeyId: number | null, plane: Workplane | null): PlanCutResult {
  const model = useViewerStore((s) => (modelId ? s.models.get(modelId) ?? null : null));
  const geometry = model?.geometryResult ?? null;
  const contentVersion = useViewerStore((s) => s.geometryContentVersion);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const placements = useViewerStore((s) => s.modelPlacement);
  const modelSceneReadPending = useSyncExternalStore(
    subscribeStoredSceneRead,
    () => Boolean(modelId && storedSceneReadFor(modelId)),
  );
  const offset = plane?.spec.kind === 'storey' ? plane.spec.offset : 0;
  const waitingSceneRead = Boolean(modelId && storeyId !== null && plane && !geometry?.meshes && modelSceneReadPending);

  const request = useMemo<PlanCutRequest | null>(() => {
    if (!modelId || storeyId === null || !plane || !geometry?.meshes) return null;
    const placement = modelPlacementOf(placements, modelId);
    const baked = modelRotationBaker.appliedRotation(modelId, geometry);
    const { cutY, map } = planCutFrame(plane, placement, offset, baked);
    const { angle, pivot } = placement.rotation;
    const rotKey = `${angle.toFixed(6)}:${pivot[0].toFixed(4)},${pivot[1].toFixed(4)}:${baked.angle.toFixed(6)}:${baked.pivot[0].toFixed(4)},${baked.pivot[1].toFixed(4)}`;
    // Building elements only — the type library never belongs in a plan (#2058).
    const meshes = selectModelMeshes(geometry.meshes);
    const hasStoredMeshes = Boolean(model && keepsFlatMeshesStored(model));
    return {
      scope: `${modelId}:${storeyId}`,
      modelId,
      hasStoredMeshes,
      key: `${modelId}:${storeyId}:${identityKey(geometry)}:${contentVersion}:${mutationVersion}:${placements.revision}:${modelSceneReadPending ? 1 : 0}:${meshes.length}:${hasStoredMeshes ? 1 : 0}:${cutY.toFixed(4)}:${rotKey}`,
      meshes,
      cutY,
      map,
      meshLimit: PLAN_CUT_MESH_LIMIT,
    };
  }, [modelId, storeyId, plane, model, geometry, contentVersion, mutationVersion, placements, modelSceneReadPending, offset]);

  const result = usePlanCutDrawing(request);
  return waitingSceneRead ? { ...EMPTY, loading: true, settled: false } : result;
}
