/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { GeometryResult } from '@ifc-lite/geometry';
import type { ContextBudgetReservation } from '@ifc-lite/renderer/core';
import { objectIdentity } from '@/utils/objectIdentity';
import { useViewerStore } from '@/store';
import { getGlobalRenderer, subscribeGlobalRenderer } from '@/lib/renderer-ref';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { contextBudgetLedger, observeContextSceneCleanup, measuredContextGeometry } from './context-budget-session';
import { subtractTerrain, terrainTriangles } from './terrain-replacement-geometry';
import { findReferenceSpatialModel } from '@/hooks/ingest/federationAlign';
import { uploadTerrainReplacement } from './terrain-replacement-upload';
import { residentTerrainModels } from './terrain-replacement-residency';

interface Replacement { scene: object; original: GeometryResult; displayed: GeometryResult; reservation: ContextBudgetReservation; signature: string }
const retired: { scene: object; reservation: ContextBudgetReservation }[] = [];
const refused = new Map<string, string>();
const replacements = new Map<string, Replacement>();
const cleanedScenes = new WeakSet<object>();
let revision = 0;
let running = false;
let subscribed = false;
const placed = new Set(['anchor', 'identity', 'same-crs', 'reprojected']);

/** Called on canonical admission and every removal/visibility change. A
 * superseded asynchronous clip never publishes into a different scene. */
export async function reconcileTerrainReplacement(): Promise<void> {
  revision++;
  if (running) return;
  running = true;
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
        refused.delete(id); replacements.delete(id);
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
        if (old?.signature === signature || refused.get(id) === signature || (!old && !overlays.length)) continue;
        const modelIndex = indices.get(id) ?? 0;
        const translation = translationOf(modelIndex);
        // Restore first: a failed new clip must never preserve an obsolete
        // hole after one of the previously received sources was removed.
        if (old) {
          const restored = uploadTerrainReplacement(renderer, modelIndex, original, old.displayed, original);
          if (!restored.ok) {
            refused.set(id, signature);
            terrainUploadIssue(id, restored.message);
            if (restored.queued) {
              replacements.delete(id); retired.push({ scene: old.scene, reservation: old.reservation });
              useViewerStore.getState().updateModel(id, { geometryResult: original });
            }
            continue;
          }
          replacements.delete(id);
          old.reservation.release();
          useViewerStore.getState().updateModel(id, { geometryResult: original });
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
            if (!decision.ok) throw new Error(`Terrain replacement budget refused: ${decision.reason}`);
            reservation = decision.reservation;
            const maskTriangles = overlays.reduce((count, [otherId]) => count +
              (replacements.get(otherId)?.original.meshes ?? state.models.get(otherId)!.geometryResult!.meshes)
                .reduce((sum, mesh) => sum + mesh.indices.length / 3, 0), 0);
            if (maskTriangles > 2048) throw new Error('Terrain replacement aggregate triangle budget exceeded');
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
            if (!adjusted.ok) throw new Error(`Terrain retained-buffer admission refused: ${adjusted.reason}`);
          }
          const scene = renderer.getScene();
          const uploaded = uploadTerrainReplacement(renderer, modelIndex, next, original, original);
          if (!uploaded.ok) {
            terrainUploadIssue(id, uploaded.message);
            throw new Error(uploaded.message);
          }
          refused.delete(id);
          if (reservation) replacements.set(id, { scene, original, displayed: next, reservation, signature });
          else replacements.delete(id);

          useViewerStore.getState().updateModel(id, { geometryResult: next });
          renderer.requestRender();
        } catch (error) {
          reservation?.release();
          refused.set(id, signature);
          console.warn('[site-context] retaining baseline terrain:', error);
          const live = useViewerStore.getState().siteContextModels.get(id);
          if (live && !live.issues.some(issue => issue.code === 'terrain-replacement-retained-baseline')) {
            useViewerStore.getState().updateSiteContextModel(id, { issues: [...live.issues, {
              code: 'terrain-replacement-retained-baseline', severity: 'warning',
              message: `Baseline terrain retained: ${error instanceof Error ? error.message : String(error)}`,
            }] });
          }
        }
      }
    }
  } finally { running = false; }
}
function terrainUploadIssue(id: string, message: string): void {
  const live = useViewerStore.getState().siteContextModels.get(id);
  if (live && !live.issues.some(issue => issue.code === 'terrain-replacement-upload-refused' && issue.message === message)) {
    useViewerStore.getState().updateSiteContextModel(id, { issues: [...live.issues, {
      code: 'terrain-replacement-upload-refused', severity: 'warning', message,
    }] });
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
      saved.reservation.release(); replacements.delete(id);
    }
  });
