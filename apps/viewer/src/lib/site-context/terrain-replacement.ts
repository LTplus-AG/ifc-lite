/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import type { ContextBudgetReservation } from '@ifc-lite/renderer/core';
import { objectIdentity } from '@/utils/objectIdentity';
import { useViewerStore, type FederatedModel } from '@/store';
import { getGlobalRenderer, subscribeGlobalRenderer } from '@/lib/renderer-ref';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { contextBudgetLedger, observeContextSceneCleanup, measuredContextGeometry } from './context-budget-session';
import { missingFileRefusal } from '../missing-file';
import { subtractTerrain, terrainTriangles } from './terrain-replacement-geometry';
import { findReferenceSpatialModel } from '@/hooks/ingest/federationAlign';
import { featureRefusal } from '../feature-refusals';
import { budgetLedgerRefusal, terrainRefusalError } from '../terrain-refusals';
import { RefusalError, refusalFrom, type Refusal } from '../refusal';
import { viewerIssue } from './shown-issue';
import { uploadTerrainReplacement } from './terrain-replacement-upload';
import { residentTerrainModels } from './terrain-replacement-residency';

type PreAlignment = FederatedModel['preAlignment'];
interface Replacement {
  scene: object;
  original: GeometryResult;
  originalPreAlignment: PreAlignment;
  displayed: GeometryResult;
  reservation: ContextBudgetReservation;
  signature: string;
}
const retired: { scene: object; reservation: ContextBudgetReservation }[] = [];
const refused = new Map<string, string>();
const pendingRestore = new Set<string>();
const replacements = new Map<string, Replacement>();
const cleanedScenes = new WeakSet<object>();
let revision = 0;
let running = false;
let issuingWarning = false;
let subscribed = false;
const placed = new Set(['anchor', 'identity', 'same-crs', 'reprojected']);

/** True baseline geometry + pre-alignment for a terrain model, even while a regional overlay replaces it. */
export function baselineTerrainForCut(
  modelId: string,
  model: Pick<FederatedModel, 'geometryResult' | 'preAlignment'>,
): { geometry: GeometryResult | undefined; preAlignment: PreAlignment; hadReplacement: boolean } {
  const saved = replacements.get(modelId);
  if (saved && model.geometryResult === saved.displayed) {
    return { geometry: saved.original, preAlignment: saved.originalPreAlignment, hadReplacement: true };
  }
  return { geometry: model.geometryResult ?? undefined, preAlignment: model.preAlignment, hadReplacement: false };
}

/** Release or retire an active replacement record when the baseline itself is updated or rolled back. */
export function releaseTerrainReplacementForCut(modelId: string, retireGpu: boolean): void {
  const saved = replacements.get(modelId);
  refused.delete(modelId);
  pendingRestore.delete(modelId);
  if (!saved) return;
  replacements.delete(modelId);
  if (!retireGpu || cleanedScenes.has(saved.scene)) saved.reservation.release();
  else retired.push({ scene: saved.scene, reservation: saved.reservation });
}

/** Keep `preAlignment` vertex-aligned for rigid translations; drop it for non-rigid reprojections so drapes never mix counts. */
function replacementPreAlignment(original: GeometryResult, nextMeshes: readonly MeshData[], prevPre: PreAlignment): PreAlignment {
  if (!prevPre || prevPre.positions.length !== original.meshes.length || nextMeshes.length !== original.meshes.length) {
    return undefined;
  }
  const positions: Float32Array[] = [];
  const normals: Float32Array[] = [];
  const origins: Array<[number, number, number] | undefined> = [];
  const geometryAabbs: NonNullable<PreAlignment>['geometryAabbs'] = [];
  for (let i = 0; i < original.meshes.length; i += 1) {
    const origMesh = original.meshes[i]!;
    const nextMesh = nextMeshes[i]!;
    const prePos = prevPre.positions[i];
    const preOrig = prevPre.origins[i];
    if (!prePos || prePos.length !== origMesh.positions.length) return undefined;
    let dx = 0, dy = 0, dz = 0;
    if (origMesh.positions.length >= 3) {
      dx = ((origMesh.origin?.[0] ?? 0) + origMesh.positions[0]!) - ((preOrig?.[0] ?? 0) + prePos[0]!);
      dy = ((origMesh.origin?.[1] ?? 0) + origMesh.positions[1]!) - ((preOrig?.[1] ?? 0) + prePos[1]!);
      dz = ((origMesh.origin?.[2] ?? 0) + origMesh.positions[2]!) - ((preOrig?.[2] ?? 0) + prePos[2]!);
      for (let v = 3; v < origMesh.positions.length; v += 3) {
        const vx = ((origMesh.origin?.[0] ?? 0) + origMesh.positions[v]!) - ((preOrig?.[0] ?? 0) + prePos[v]!);
        const vy = ((origMesh.origin?.[1] ?? 0) + origMesh.positions[v + 1]!) - ((preOrig?.[1] ?? 0) + prePos[v + 1]!);
        const vz = ((origMesh.origin?.[2] ?? 0) + origMesh.positions[v + 2]!) - ((preOrig?.[2] ?? 0) + prePos[v + 2]!);
        if (Math.abs(vx - dx) > 1e-3 || Math.abs(vy - dy) > 1e-3 || Math.abs(vz - dz) > 1e-3) {
          return undefined;
        }
      }
    }
    positions.push(nextMesh.positions);
    normals.push(nextMesh.normals);
    origins.push([
      (nextMesh.origin?.[0] ?? 0) - dx,
      (nextMesh.origin?.[1] ?? 0) - dy,
      (nextMesh.origin?.[2] ?? 0) - dz,
    ]);
    if (prevPre.geometryAabbs[i]) geometryAabbs.push(prevPre.geometryAabbs[i]!);
  }
  return { ...prevPre, positions, normals, origins, geometryAabbs };
}

/** Called on canonical admission and every removal/visibility change. A
 * superseded asynchronous clip never publishes into a different scene. */
export async function reconcileTerrainReplacement(): Promise<void> {
  revision++;
  if (running) return;
  running = true;
  const attemptedRestoreThisPass = new Set<string>();
  try {
    let seen = -1;
    while (seen !== revision) {
      seen = revision;
      const state = useViewerStore.getState();
      const renderer = getGlobalRenderer();
      if (renderer?.isReady() && renderer.getScene().getBatchedMeshes().length) cleanedScenes.delete(renderer.getScene());
      // Removal can happen while the viewport is unmounted. A preceding real
      // cleanup permits the refund even when no renderer exists to reconcile.
      for (const [id, saved] of replacements) if (!state.models.has(id)) {
        refused.delete(id); pendingRestore.delete(id); replacements.delete(id);
        if (cleanedScenes.has(saved.scene)) saved.reservation.release();
        else retired.push({ scene: saved.scene, reservation: saved.reservation });
      }
      if (!renderer?.isReady()) return;
      const translationOf = renderer.getScene().getModelTranslation?.bind(renderer.getScene());
      const rotationOf = renderer.getScene().getModelRotation?.bind(renderer.getScene());
      if (!translationOf || !rotationOf) return; // Unreported host placement cannot authorize clipping.
      const indices = modelIndices(state.models);
      // Primary context loads already define the canonical reference frame,
      // but have no federated alignment status. Reuse the loader's reference
      // resolution rather than treating every declared frame as placed.
      const referenceId = findReferenceSpatialModel()?.modelId;
      const isPlaced = (id: string) => {
        const status = state.models.get(id)?.federationAlignmentStatus;
        return placed.has(status ?? '') || (status === undefined && id === referenceId);
      };
      const candidates = [...state.siteContextModels].filter(([id, info]) => info.kind === 'terrain' && info.terrainReplacement && state.models.has(id));
      const resident = residentTerrainModels(renderer.getScene(), state.models, candidates.map(([id]) => id), indices);
      for (let i = 0; i < candidates.length; i++) {
        const [id, info] = candidates[i];
        const model = state.models.get(id)!;
        const old = replacements.get(id);
        const original = old && model.geometryResult === old.displayed ? old.original : model.geometryResult;
        const originalPreAlignment = old && model.geometryResult === old.displayed ? old.originalPreAlignment : model.preAlignment;
        if (!original) continue;
        const overlays = candidates.slice(i + 1).filter(([otherId, otherInfo]) => {
          const other = state.models.get(otherId)!;
          return !rotationOf(indices.get(id) ?? 0)
            && !rotationOf(indices.get(otherId) ?? 0)
            && resident.has(otherId)
            && model.visible && other.visible && otherInfo.complete
            && otherInfo.snapshot?.coverage.status === 'complete'
            && otherInfo.terrainReplacement!.compatibilityKey === info.terrainReplacement!.compatibilityKey
            && isPlaced(id) && isPlaced(otherId)
            && !!other.geometryResult && state.isolatedEntities === null
            && !other.geometryResult.meshes.some(mesh => state.hiddenEntities.has(mesh.expressId));
        });
        const signature = `${objectIdentity(renderer.getScene())}:${model.visible}:` + overlays.map(([otherId]) => `${otherId}:${objectIdentity(state.models.get(otherId)!)}:${translationOf(indices.get(otherId) ?? 0)}`).join('/');
        const retryingRestore = pendingRestore.has(id) && !attemptedRestoreThisPass.has(id);
        if (!retryingRestore && (old?.signature === signature || refused.get(id) === signature || (!old && !overlays.length))) continue;
        if (old && attemptedRestoreThisPass.has(id)) continue;
        const modelIndex = indices.get(id) ?? 0;
        const translation = translationOf(modelIndex);
        // Restore first: a failed new clip must never preserve an obsolete
        // hole after one of the previously received sources was removed.
        if (old) {
          const restored = uploadTerrainReplacement(renderer, modelIndex, original, old.displayed, original);
          const prePatch = old.originalPreAlignment !== undefined || model.preAlignment !== undefined
            ? { preAlignment: old.originalPreAlignment } : {};
          if (!restored.ok) {
            terrainUploadIssue(id, restored.refusal);
            if (restored.queued) {
              pendingRestore.delete(id);
              refused.delete(id);
              replacements.delete(id); retired.push({ scene: old.scene, reservation: old.reservation });
              useViewerStore.getState().updateModel(id, { geometryResult: original, ...prePatch });
            } else {
              // Keep restoration retryable on GPU recovery or overlay removal instead of
              // caching the empty-overlay signature in `refused`.
              pendingRestore.add(id);
              attemptedRestoreThisPass.add(id);
            }
            continue;
          }
          pendingRestore.delete(id);
          refused.delete(id);
          replacements.delete(id);
          old.reservation.release();
          useViewerStore.getState().updateModel(id, { geometryResult: original, ...prePatch });
          renderer.requestRender();
          revision++;
          continue;
        }
        let reservation: ContextBudgetReservation | undefined;
        try {
          let next = original;
          if (overlays.length) {
            const decision = contextBudgetLedger.tryReserve(contextBudgetLedger.generation, {
              inFlightBytes: 0, decodedBytes: 64 * 1024 * 1024, gpuBytes: 32 * 1024 * 1024, textureBytes: 0, entityIds: 0,
            });
            if (!decision.ok) throw terrainRefusalError('terrain.budgetRefused', { reason: budgetLedgerRefusal(decision) });
            reservation = decision.reservation;
            const maskTriangles = overlays.reduce((count, [otherId]) => count +
              (replacements.get(otherId)?.original.meshes ?? state.models.get(otherId)!.geometryResult!.meshes)
                .reduce((sum, mesh) => sum + mesh.indices.length / 3, 0), 0);
            if (maskTriangles > 2048) throw terrainRefusalError('terrain.aggregateLimit');
            const masks = overlays.flatMap(([otherId]) => {
              const other = state.models.get(otherId)!;
              return terrainTriangles(replacements.get(otherId)?.original.meshes ?? other.geometryResult!.meshes,
                translationOf(indices.get(otherId) ?? 0));
            });
            const meshes = await subtractTerrain(original.meshes, masks, translation);
            next = { ...original, meshes, totalVertices: meshes.reduce((n, mesh) => n + mesh.positions.length / 3, 0),
              totalTriangles: meshes.reduce((n, mesh) => n + mesh.indices.length / 3, 0) };
            if (getGlobalRenderer() !== renderer || seen !== revision || useViewerStore.getState().models.get(id)?.geometryResult !== model.geometryResult) { reservation.release(); continue; }
            const costs = measuredContextGeometry(meshes);
            const adjusted = reservation.adjust({ ...reservation.amounts, ...costs });
            if (!adjusted.ok) throw terrainRefusalError('terrain.retainedRefused', { reason: budgetLedgerRefusal(adjusted) });
          }
          const scene = renderer.getScene();
          const uploaded = uploadTerrainReplacement(renderer, modelIndex, next, original, original);
          if (!uploaded.ok) {
            terrainUploadIssue(id, uploaded.refusal);
            throw new RefusalError(uploaded.refusal);
          }
          refused.delete(id);
          pendingRestore.delete(id);
          if (reservation) replacements.set(id, { scene, original, originalPreAlignment, displayed: next, reservation, signature });
          else replacements.delete(id);

          const nextPreAlignment = originalPreAlignment ? replacementPreAlignment(original, next.meshes, originalPreAlignment) : undefined;
          useViewerStore.getState().updateModel(id, {
            geometryResult: next,
            ...(originalPreAlignment !== undefined ? { preAlignment: nextPreAlignment } : {}),
          });
          renderer.requestRender();
        } catch (error) {
          reservation?.release();
          refused.set(id, signature);
          console.warn('[site-context] retaining baseline terrain:', error);
          const live = useViewerStore.getState().siteContextModels.get(id);
          if (live && !live.issues.some(issue => issue.code === 'terrain-replacement-retained-baseline')) {
            issuingWarning = true;
            try {
              useViewerStore.getState().updateSiteContextModel(id, { issues: [...live.issues,
                viewerIssue('terrain-replacement-retained-baseline', 'warning', featureRefusal('site.terrainKept', { reason: missingFileRefusal(error) ?? refusalFrom(error) }))] });
            } finally { issuingWarning = false; }
          }
        }
      }
    }
  } finally { running = false; }
}
function terrainUploadIssue(id: string, refusal: Refusal): void {
  const live = useViewerStore.getState().siteContextModels.get(id);
  if (live && !live.issues.some(issue => issue.code === 'terrain-replacement-upload-refused' && issue.message === refusal.reason)) {
    issuingWarning = true;
    try {
      useViewerStore.getState().updateSiteContextModel(id, { issues: [...live.issues, viewerIssue('terrain-replacement-upload-refused', 'warning', refusal)] });
    } finally { issuingWarning = false; }
  }
}
export function watchTerrainReplacement(): void {
  if (subscribed) return;
  subscribed = true;
  let stopGeometry: (() => void) | undefined;
  const connect = () => {
    stopGeometry?.();
    const renderer = getGlobalRenderer();
    if (renderer) for (const saved of replacements.values()) saved.scene = renderer.getScene();
    stopGeometry = undefined;
    if (renderer) {
      const scene = renderer.getScene();
      stopGeometry = scene.onGeometryChange?.(() => {
        cleanedScenes.delete(scene);
        void reconcileTerrainReplacement();
      });
    }
    void reconcileTerrainReplacement();
  };
  subscribeGlobalRenderer(connect);
  connect();
  useViewerStore.subscribe((state, before) => {
    if (issuingWarning) return;
    if (state.models !== before.models || state.siteContextModels !== before.siteContextModels
      || state.hiddenEntities !== before.hiddenEntities || state.isolatedEntities !== before.isolatedEntities) void reconcileTerrainReplacement();
  });
}

// Ownership cleanup also applies when reconciliation is invoked without UI watchers.
observeContextSceneCleanup((scene) => {
    cleanedScenes.add(scene);
    for (let i = retired.length - 1; i >= 0; i--) if (retired[i].scene === scene) {
      retired[i].reservation.release(); retired.splice(i, 1);
    }
    for (const [id, saved] of replacements) if (saved.scene === scene && !useViewerStore.getState().models.has(id)) {
      saved.reservation.release(); replacements.delete(id); pendingRestore.delete(id);
    }
  });
