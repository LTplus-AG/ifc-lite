/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { SceneContents } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { releaseContextBudgetsAfterSceneCleanup } from '@/lib/site-context/context-budget-session';
import { supersedeReleasedReplays } from '@/lib/geometry-backing/released-scene-replay';
import { noteSceneGeometry } from '@/lib/released-mesh-provenance';
import { hasActiveDirectSnapshotOwner } from './sceneSnapshotOwnership.js';

// Non-federated default: only the primary model (modelIndex 0, what
// `addInstancedShard` has always defaulted new templates to) survives a
// reshape when the caller has no per-model presence info.
const DEFAULT_PRESENT_INSTANCED_MODEL_INDICES: ReadonlySet<number> = new Set([0]);

/**
 * Reshape the scene for a non-streaming geometry change WITHOUT destroying
 * instanced templates that belong to a model still present (#2073). Clears
 * flat/batched geometry unconditionally (that always needs a full rebuild on
 * a reshape), then reconciles instanced ownership: any modelIndex the scene
 * still holds templates for but that is missing from
 * `presentInstancedModelIndices` gets torn down via
 * `removeInstancedTemplatesForModel` so a genuinely removed model's
 * repeated geometry does not linger on screen. See the
 * `presentInstancedModelIndices` param doc for the full rationale.
 */
export function reshapeSceneKeepingPresentInstanced(
  scene: SceneContents,
  presentInstancedModelIndices: ReadonlySet<number> | undefined,
  geometry: readonly MeshData[],
  appearanceSourceGeometry?: readonly MeshData[],
): void {
  const basePresent = presentInstancedModelIndices ?? DEFAULT_PRESENT_INSTANCED_MODEL_INDICES;
  const present = hasActiveDirectSnapshotOwner() && !basePresent.has(0) ? new Set([...basePresent, 0]) : basePresent;
  supersedeReleasedReplays(); // a replay in flight must not upload into the reshaped scene (#10264)
  noteSceneGeometry(geometry); // and a released device recovery rebuilds what the scene draws
  if (scene.clearFlatGeometryForRebuild) scene.clearFlatGeometryForRebuild(geometry, present, appearanceSourceGeometry);
  else scene.clearFlatGeometry();
  pruneRemovedInstancedModels(scene, present);
}

/** Tear down instanced templates for models no longer present while preserving an active direct snapshot's model 0. */
export function pruneRemovedInstancedModels(
  scene: Pick<SceneContents, 'getInstancedModelIndices' | 'removeInstancedTemplatesForModel'> & {
    getGpuTessellatedBatches?: () => readonly { modelIndices?: (number | undefined)[] }[];
    removeGpuTessellatedModel?: (modelIndex: number) => boolean;
  },
  presentInstancedModelIndices: ReadonlySet<number> | undefined,
): void {
  const basePresent = presentInstancedModelIndices ?? DEFAULT_PRESENT_INSTANCED_MODEL_INDICES;
  const present = hasActiveDirectSnapshotOwner() && !basePresent.has(0) ? new Set([...basePresent, 0]) : basePresent;
  for (const modelIndex of scene.getInstancedModelIndices()) {
    if (!present.has(modelIndex)) scene.removeInstancedTemplatesForModel(modelIndex);
  }
  if (scene.getGpuTessellatedBatches && scene.removeGpuTessellatedModel) {
    const gpuModels = new Set<number>();
    for (const b of scene.getGpuTessellatedBatches()) gpuModels.add(b.modelIndices?.[0] ?? 0);
    for (const idx of gpuModels) if (!present.has(idx)) scene.removeGpuTessellatedModel(idx);
  }
  // Scene has synchronously destroyed old flat/partial buffers. Store removal
  // alone is too early: React's geometry effect runs after that store write.
  releaseContextBudgetsAfterSceneCleanup(scene, new Set(useViewerStore.getState().models.keys()));
}

/**
 * A full scene clear (geometry unloaded or a session reset). Like every flat reshape it starts
 * a new released-replay epoch first: a replay awaiting the backing must not upload a removed
 * model into the cleared scene (#10264). Every viewer scene clear goes through here or the reshape.
 */
export function clearSceneSupersedingReplays(scene: Pick<SceneContents, 'clear'>): void {
  supersedeReleasedReplays();
  noteSceneGeometry([]); // the cleared scene draws nothing: a released device recovery must not draw an unloaded model back
  scene.clear();
  releaseContextBudgetsAfterSceneCleanup(scene, new Set(useViewerStore.getState().models.keys()));
}
