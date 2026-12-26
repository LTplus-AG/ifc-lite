/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useViewerStore, type ViewerState } from '@/store';
import { assertModelShapesComplete, mergeStoredFlatMeshes, readStoredFlatMeshes } from '@/lib/geometry-backing/stored-flat-meshes';
import { storedModelChangesSettled } from '@/lib/geometry-backing/stored-model-residency';
import { elementsFromStep } from '@ifc-lite/clash/step';
import type { ClashElement, ExclusionSet } from '@ifc-lite/clash';
import { withInstancedMeshes, type ReleasedExportContext } from '@/utils/instancedExport';
import { recordGatheredModel } from '@/lib/federation/federation-identity';
import { rememberPlacementSnapshot } from '@/lib/model-placement/placement-snapshot';
import { assertNoShapeHidden } from './clash-previewed-shapes';
import type { ClashFederationIdentity } from './federation-identity';
import { rememberDetectedLift } from './level-shift';
import { assertUnchanged, ClashRunInterruptedError } from './one-storey-height';
import { withAppliedLift, withPendingInstanceMoves, withPendingMoves } from './pending-moves';

/**
 * Canonical live geometry collection shared by panel orchestration and agent analysis. `begun`: the state before
 * `prepared` was read back. Its instanced shapes stand where the models were then and the flat ones are placed here, so
 * a move in between would put the two kinds at different places in one run (#14850).
 */
export async function gatherClashElements(modelIds?: ReadonlySet<string>, prepared?: ReleasedExportContext, begun?: ViewerState, signal?: AbortSignal): Promise<{
  elements: ClashElement[]; exclusions: ExclusionSet; federationIdentity: ClashFederationIdentity;
}> {
    const settling = storedModelChangesSettled(modelIds, signal); // a turn or shift that waits for a reopened model's shapes comes first (#14787)
    if (settling) (await settling)();
    const state = useViewerStore.getState(), context = withAppliedLift(prepared, state);
    if (begun) assertUnchanged(begun, state);
    const elements: ClashElement[] = [];
    const exclusions: ExclusionSet = new Set<string>();
    const federationIdentity = new Map<string, unknown>();
    const federation = { toGlobalId: (modelId: string, expressId: number) => state.toGlobalId(modelId, expressId) };

    for (const [modelId, model] of state.models) {
      if (modelIds && !modelIds.has(modelId)) continue;
      const store = model.ifcDataStore;
      const geometryResult = model.geometryResult;
      if (!store || !geometryResult) continue;
      const flat = await readStoredFlatMeshes(model, { signal });
      const current = useViewerStore.getState();
      const live = current.models.get(modelId);
      if (live?.geometryResult !== geometryResult || live.ifcDataStore !== store || live.maxExpressId !== model.maxExpressId
        || current.modelPlacement.revision !== state.modelPlacement.revision || current.mutationVersion !== state.mutationVersion) {
        throw new ClashRunInterruptedError('modelsChanged');
      }
      const resident = withPendingMoves(geometryResult.meshes, current.pendingMeshTranslations);
      const flatMeshes = flat ? mergeStoredFlatMeshes(state, modelId, flat, resident) : resident;
      // Every entity whose geometry went fully GPU-instanced (8+ repeats,
      // `INSTANCE_MIN_OCCURRENCES` in the wasm mesher) is ABSENT from
      // `geometryResult.meshes` — doors, windows, columns, sprinklers, the
      // exact repeated components a clash run exists to catch (#2865).
      // `withInstancedMeshes` is the SAME helper the glTF/IFC5 export path
      // (#2558/#2576) uses to restore them: it materializes every occurrence
      // from the live renderer scene's GPU instance buffers
      // (`Scene.getAllInstancedMeshData`) and appends real triangles, not an
      // approximation — no separate AABB-only code path, so a clash reported
      // off an instanced entity is exactly as exact as one reported off a flat
      // one. GPU instancing stopped being primary-only on 2026-08-06 (#2255) —
      // federated models get instanced shards too, re-homed onto their own
      // global id space at drain — so every model in this loop can have
      // instanced entities, not just the one at idOffset 0 (#2865/#2878
      // follow-up). `{ idOffset, maxExpressId }` scopes the (unfiltered,
      // all-models) scene data down to THIS model's global-id bracket, so a
      // federation of N models does not count each instanced entity N times
      // over as this loop visits every model. Returns the SAME object back
      // when there is nothing to add (no renderer mounted, or nothing
      // instanced for this model), so this is a no-op for every case this bug
      // did not touch.
      const geometry = flatMeshes === geometryResult.meshes ? geometryResult : { ...geometryResult, meshes: flatMeshes };
      const meshes = withPendingInstanceMoves(withInstancedMeshes(geometry, {
        modelId: model.id, idOffset: model.idOffset ?? 0,
        maxExpressId: model.maxExpressId ?? 0,
      }, context).meshes, flatMeshes.length, current.pendingMeshTranslations);
      assertModelShapesComplete(state, model, meshes, flatMeshes.length);
      assertNoShapeHidden(state, model);
      if (meshes.length === 0) continue;
      // `useIfcLoader` shifts every `mesh.expressId` into the GLOBAL id space by
      // this model's `idOffset` while `ifcDataStore` stays LOCAL, so the adapter
      // has to be told the offset or it addresses the store with ids that are
      // not in it.
      //
      // `model.idOffset` is the right number to hand over, and it agrees with
      // `federation.toGlobalId` (which resolves through the `federationRegistry`
      // singleton, not through this map) because both come from the SAME
      // `registerModelOffset` call: `useIfcLoader` stores that return value as
      // `idOffset` on the model record at the same moment it shifts the meshes
      // by it. A PRIMARY load cannot skew them either — it runs
      // `clearAllModels()` first, which calls `federationRegistry.clear()`, so
      // the primary always registers at offset 0 and its meshes are left
      // unshifted. Federated IFCX layers (`useIfcFederation`) likewise keep
      // `idOffset: 0` and unshifted meshes.
      //
      // Only the secondary (federated add) path assigns a non-zero offset, and
      // it is the one path that shifts the meshes.
      const built = elementsFromStep({
        store,
        meshes,
        modelId,
        federation,
        meshIdOffset: model.idOffset ?? 0,
      });
      for (const element of built.elements) elements.push(element); // #6575: avoid JS argument limits.
      for (const key of built.exclusions) exclusions.add(key);
      // Only models that actually CONTRIBUTED elements — the condition the
      // module doc's correctness argument is stated on, so it is checked here
      // rather than assumed. Having a store and meshes is not the same thing:
      // `elementsFromStep` can build nothing from them (every mesh filtered
      // out), and such a model can hold no row, so recording it would let its
      // removal discard a result it contributed nothing to.
      if (built.elements.length === 0) continue;
      recordGatheredModel(federationIdentity, modelId, model);
    }
    rememberPlacementSnapshot(federationIdentity, state, federationIdentity.keys());
    rememberDetectedLift(federationIdentity, state);
    return { elements, exclusions, federationIdentity };
}
