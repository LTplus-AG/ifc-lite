/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Canonical native selection/summary lifetime retained from MeasureQuantities (#7184).
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { resolve as resolveI18n } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { useIfc } from '@/hooks/useIfc';
import { stringToEntityRef, type EntityRef } from '@/store/types';
import { toGlobalIdFromModels } from '@/store/globalId';
import { extractMaterialPropertiesOnDemand, type ProjectUnits, type IfcDataStore, type extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { geometryVolumesSurviveAlignment } from '@/lib/compare/alignmentTrust';
import { entityProjectUnits, type EntityUnits } from '@/lib/units/entity-project-units';
import { pickElementQuantities, rollupQuantities, rollupGeometryVolumes, rollupMeshArea, MEASURABLE_QUANTITY_TYPES, type PickedQuantity } from './quantities';
import { collectMeshAreas, type MeshAreaEntry } from './mesh-area';
import {
  createStoredMeshAreaPlan,
  resolveSelectionMeshAreas,
  storedMeshAreasRevision,
  subscribeStoredMeshAreaPlan,
  type StoredAreaModel,
} from './stored-mesh-areas';
import { opfsAnalysisBackingVersion } from '@/services/opfs-cache/opfs-analysis-backing';
import type { MeshData } from '@ifc-lite/geometry';
import { isReleasedMesh } from '@/lib/released-mesh-provenance';
import { releasedGeometryMetadata } from '@/lib/geometry-backing/released-geometry-metadata';
import { storedFlatElements } from '@/lib/geometry-backing/stored-flat-evidence';
import { useReleasedGeometryRevision } from '@/lib/geometry-backing/use-released-geometry-revision';
import { pickIfcDensity, resolveElementWeight, rollupWeights, classifyWeightUnitKind, type WeightOutcome } from './weight';
import { siConverterFor, densitySiConverterFor, quantitySetsFor } from './quantity-source';

export function useSelectionQuantitySummary() {
  const selectedEntity = useViewerStore((s) => s.selectedEntity);
  const selectedEntitiesSet = useViewerStore((s) => s.selectedEntitiesSet);
  const mutationViews = useViewerStore((s) => s.mutationViews);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const { models, ifcDataStore, geometryResult, activeModelId } = useIfc();

  /** The selection, as model-aware refs. Multi-selection first, primary as fallback. */
  const refs: EntityRef[] = useMemo(() => {
    if (selectedEntitiesSet.size > 0) {
      return [...selectedEntitiesSet].map(stringToEntityRef);
    }
    return selectedEntity ? [selectedEntity] : [];
  }, [selectedEntitiesSet, selectedEntity]);

  // Mesh-derived surface area (issue #2199, "mesh analysis reachable from
  // TypeScript"): summed live from each submesh's `positions`/`indices`
  // (`measure-modes/mesh-area.ts`'s `collectMeshAreas`), unlike
  // `geometryVolume` which is a scalar the wasm hashing pass computed once.
  // Because it re-reads `positions` every time, it is NOT invalidated by
  // federation re-baking the way `geometryVolume` is — a
  // `'same-crs'`/`'reprojected'` alignment mutates `positions` in place
  // (`geometryVolumesSurviveAlignment`'s own contract), so summing
  // triangles from the CURRENT positions already reflects the geometry on
  // screen. `rescaledModelIds` therefore does not gate this collection —
  // and neither, by construction, does `store`: `collectMeshAreas` takes
  // mesh data alone, so there is no `store`-shaped parameter for a future
  // early return to gate it on (see the resolution below, and the
  // adversarial review of 85ebf7d1's confirmed defect: the lookup used to
  // sit after `if (!store) continue` and silently drop an already-computed
  // area for any ref whose model lacked an `IfcDataStore`).
  //
  // Its OWN memo, keyed on mesh data and release/metadata lifetime: per-entity total mesh area
  // is selection-independent (it iterates every loaded model's triangles,
  // never `refs`), so recomputing it inside the selection-keyed `summary`
  // memo below would re-sum the whole federation's triangles on the main
  // thread on every selection click.
  const residentAreasByModel = useMemo(() => {
    const sources = models.size > 0 ? models : new Map([['__legacy__', { geometryResult }]]);
    return new Map([...sources].map(([id, model]) => {
      const meshes = model.geometryResult?.meshes ?? [];
      const residentIds = new Set<number>();
      for (const mesh of meshes) {
        residentIds.add(mesh.expressId);
        if (mesh.entityIds) {
          for (let i = 0; i < mesh.entityIds.length; i++) residentIds.add(mesh.entityIds[i]);
        }
      }
      return [id, {
        meshes,
        residentIds,
        areas: collectMeshAreas([meshes]),
      }];
    }));
  }, [models, geometryResult]);
  // Moves on metadata notifications AND content-only bumps, which supersede the sealed backing in place.
  const releasedRevision = useReleasedGeometryRevision();
  const meshAreasByModel = useMemo(() => new Map([...residentAreasByModel].map(([id, source]) => [id, {
    residentIds: source.residentIds,
    areas: withReleasedMeshAreas(new Map(source.areas), id, source.meshes),
  // eslint-disable-next-line react-hooks/exhaustive-deps -- withReleasedMeshAreas reads the released-geometry backing, which is superseded in place; releasedRevision is its only change signal.
  }])), [residentAreasByModel, releasedRevision]);

  const legacyModel = useMemo<StoredAreaModel | undefined>(() => (
    models.size === 0 && geometryResult
      ? {
          id: '__legacy__',
          name: resolveI18n('measure.quantities.singleModelSource'),
          ifcDataStore: (ifcDataStore as IfcDataStore | null) ?? null,
          geometryResult,
          federationAlignmentStatus: undefined,
        }
      : undefined
  ), [models.size, ifcDataStore, geometryResult]);

  // Identify reopened models whose OPFS flat meshes are needed for the current
  // selection. Keyed by `backingVersion` so replacing any backing re-plans
  // selected owners (even when previous targets were empty) and mints a fresh
  // monotonic run id. Reads start only on commit, keeping render pure.
  const backingVersion = opfsAnalysisBackingVersion();
  const storedAreaPlan = useMemo(() => createStoredMeshAreaPlan({
    refs,
    models,
    legacyModel,
    residentByModel: residentAreasByModel,
    mutationViews,
  }, backingVersion),
  // eslint-disable-next-line react-hooks/exhaustive-deps -- mutationViews is edited in place; mutationVersion signals deletions/restores.
  [refs, models, legacyModel, residentAreasByModel, mutationViews, mutationVersion, backingVersion]);

  const subscribeStoredAreas = useCallback(
    (onStoreChange: () => void) => subscribeStoredMeshAreaPlan(storedAreaPlan, onStoreChange),
    [storedAreaPlan],
  );
  const storedAreasRev = useSyncExternalStore(subscribeStoredAreas, storedMeshAreasRevision);

  const summary = useMemo(() => {
    if (refs.length === 0) return null;

    // One entry per element. `MeshData.geometryVolume` is a WHOLE-ENTITY value
    // repeated on every submesh, so it is looked up per element rather than
    // accumulated per mesh — summing submeshes would multiply an element's
    // volume by its part count. `instancedGeometryVolumes` holds the same
    // whole-entity value for entities the pipeline kept ONLY as GPU instances
    // (no flat mesh exists to carry it), already keyed by global id.
    const volumeByGlobalId = new Map<number, number>();
    const collectVolumes = (
      meshes: ReadonlyArray<{ expressId: number; geometryVolume?: number }> | undefined,
      instanced?: ReadonlyMap<number, number>,
    ) => {
      if (meshes) {
        for (const mesh of meshes) {
          if (mesh.geometryVolume === undefined) continue;
          if (!volumeByGlobalId.has(mesh.expressId)) {
            volumeByGlobalId.set(mesh.expressId, mesh.geometryVolume);
          }
        }
      }
      if (instanced) {
        for (const [id, volume] of instanced) {
          if (!volumeByGlobalId.has(id)) volumeByGlobalId.set(id, volume);
        }
      }
    };
    // Models whose vertices federation alignment re-baked. Their volumes are
    // not merely suspect, they describe a different size — so no total ever
    // includes them, and the gate is at every READ site below rather than at
    // collection: the derived-mass path (#2736) has to be able to tell "this
    // element's volume was invalidated" from "the kernel proved no volume for
    // this element", and it can only do that if the invalidated volume is
    // still visible to say so about. Nothing downstream may read this map
    // without first consulting `rescaledModelIds`.
    const rescaledModelIds = new Set<string>();
    if (models.size > 0) {
      for (const [id, m] of models) {
        if (!geometryVolumesSurviveAlignment(m.federationAlignmentStatus)) {
          rescaledModelIds.add(id);
        }
        collectVolumes(m.geometryResult?.meshes, m.geometryResult?.instancedGeometryVolumes);
        // Reopened from a stored copy (#14770): the volumes are in the copy's table, not on meshes.
        for (const { globalId, volume } of storedFlatElements(useViewerStore.getState(), m)) {
          if (volume !== undefined && !volumeByGlobalId.has(globalId)) volumeByGlobalId.set(globalId, volume);
        }
      }
    } else {
      collectVolumes(geometryResult?.meshes, geometryResult?.instancedGeometryVolumes);
    }

    // Resolved directly from `refs`, BEFORE the store-dependent loop below —
    // not inside it — so no store-related branch in that loop can ever skip
    // it again. `meshAreasByModel` needs no store to build or to read; reopened
    // models whose flat meshes stay in OPFS resolve from their per-store area
    // cache once loaded on demand (#14770).
    const {
      meshAreas,
      meshAreaIncomplete,
      meshAreaLoading,
      meshAreaUnreadable,
      meshAreaUnreadableReasons,
      meshAreaRescaled,
      meshAreaRescaledReasons,
    } = resolveSelectionMeshAreas({
      refs,
      models,
      legacyModel,
      residentByModel: residentAreasByModel,
      meshAreasByModel,
      mutationViews,
      plan: storedAreaPlan,
    });

    const unitsCache = new Map<string, EntityUnits<ProjectUnits>>();
    // Per project, not per element: resolving MASSDENSITYUNIT walks the unit
    // assignment, and a 5000-element selection would otherwise redo it 5000
    // times for the one answer its project can give.
    const densityConverters = new Map<ProjectUnits, (value: number) => number>();
    const typeCaches = new Map<string, Map<number, ReturnType<typeof extractQuantitiesOnDemand>>>();
    const perElement: PickedQuantity[][] = [];
    const geometryVolumes: Array<number | undefined> = [];
    const weightOutcomes: WeightOutcome[] = [];
    let withoutStore = 0;
    let rescaled = 0;
    let unknownUnits = 0;

    for (const ref of refs) {
      // A federated ref resolves ONLY through its own model. Falling back to
      // the legacy store for an id that is not in `models` would read some
      // other file's quantities for that express id and present them as this
      // element's — a wrong answer where `withoutStore` should have said "could
      // not be resolved". The legacy store answers for the legacy ref, and for
      // the single-model case where `models` is empty.
      const federated = ref.modelId !== 'legacy' ? models.get(ref.modelId) : undefined;
      const store = ref.modelId === 'legacy' || models.size === 0
        ? ((ifcDataStore as IfcDataStore | null) ?? undefined)
        : (federated?.ifcDataStore as IfcDataStore | undefined);
      if (!store) {
        withoutStore += 1;
        continue;
      }

      const view = mutationViews.get(ref.modelId === 'legacy' ? '__legacy__' : ref.modelId);
      let entityUnits = unitsCache.get(ref.modelId);
      if (!entityUnits) {
        entityUnits = entityProjectUnits(store, view);
        unitsCache.set(ref.modelId, entityUnits);
      }
      const units = entityUnits.of(ref.expressId);
      let densityToSi = densityConverters.get(units);
      if (!densityToSi) {
        densityToSi = densitySiConverterFor(units);
        densityConverters.set(units, densityToSi);
      }
      let typeCache = typeCaches.get(ref.modelId);
      if (!typeCache) {
        typeCache = new Map();
        typeCaches.set(ref.modelId, typeCache);
      }

      const { picked, unreadable } = pickElementQuantities(
        quantitySetsFor(store, ref.expressId, typeCache, view),
        siConverterFor(units),
      );
      if (unreadable > 0) unknownUnits += 1;
      perElement.push(picked);

      const volumeTrusted = !rescaledModelIds.has(ref.modelId);
      const volume = volumeByGlobalId.get(
        toGlobalIdFromModels(models, ref.modelId, ref.expressId),
      );

      // A re-baked model contributes no volume AND is not counted as unproved:
      // the kernel proved one, alignment invalidated it, and the note below
      // says exactly that.
      if (volumeTrusted) {
        geometryVolumes.push(volume);
      } else {
        rescaled += 1;
      }

      // Weight, with its provenance (#2736). The file's own `Qto` weight is
      // taken FIRST and, when present, is the whole answer — `pickElementQuantities`
      // already returns it net-before-gross-before-unqualified, so `find` takes
      // the most representative one. Only when there is none does the density
      // lookup run at all, which is both the correct precedence (never derive
      // over what the file declared) and the reason a large selection of
      // properly-quantified elements pays nothing for this feature.
      const declaredWeight = picked.find(
        (q) => q.quantityType === MEASURABLE_QUANTITY_TYPES.Weight,
      );
      // Exactly the complement of `resolveElementWeight`'s `no-volume` and
      // `volume-untrusted` guards — `Number.isFinite(undefined)` is `false`,
      // so this is one expression for both.
      const densityCouldMatter = volumeTrusted && Number.isFinite(volume);
      weightOutcomes.push(
        resolveElementWeight(
          declaredWeight
            ? {
                declared: { value: declaredWeight.value, provenance: declaredWeight.provenance },
                volumeTrusted,
              }
            : {
                volume,
                volumeTrusted,
                unitKind: classifyWeightUnitKind(units.resolvedForUnitType('MASSUNIT')?.symbol),
                // Only the file's own density is wired today; there is no
                // project density library to fall back to (see the module's
                // `derived-library-density`, which no call site can reach yet).
                //
                // Gated on the SAME condition as `entityProjectUnits` above,
                // and for the same reason: material properties live in
                // `IfcMaterialProperties` entities that are only reachable by
                // reading attributes out of the STEP source through
                // `entityIndex`. A server-parsed store has neither — its
                // prebuilt tables carry properties and quantities, not
                // material psets — so there is genuinely no density to read,
                // and asking anyway walks an index that is not there.
                //
                // Gated a SECOND time on the volume, because
                // `extractMaterialPropertiesOnDemand` re-parses the source
                // buffer per element and `resolveElementWeight` returns
                // `no-volume` / `volume-untrusted` BEFORE it ever reads a
                // density. Without this the panel paid that per-element parse
                // for every element it was already going to withhold — the one
                // place the per-model caching above was not applied. It is a
                // cost guard only: it mirrors the resolver's two volume
                // refusals, so every element it skips is one whose outcome the
                // density could not have changed.
                density: densityCouldMatter && store.source?.length && store.entityIndex
                  ? pickIfcDensity(
                      extractMaterialPropertiesOnDemand(store, ref.expressId),
                      densityToSi,
                    )
                  : undefined,
              },
        ),
      );
    }

    return {
      declared: rollupQuantities(perElement),
      geometry: rollupGeometryVolumes(geometryVolumes),
      meshArea: rollupMeshArea(meshAreas),
      weights: rollupWeights(weightOutcomes),
      meshAreaIncomplete,
      meshAreaLoading,
      meshAreaUnreadable,
      meshAreaUnreadableReasons,
      meshAreaRescaled,
      meshAreaRescaledReasons,
      elements: refs.length,
      withoutStore,
      rescaled,
      unknownUnits,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a mutation view is edited in place, so only mutationVersion shows that a quantity changed.
  }, [refs, models, legacyModel, ifcDataStore, geometryResult, residentAreasByModel, meshAreasByModel, storedAreaPlan, mutationViews, mutationVersion, storedAreasRev]);

  return { summary, refs, models, activeModelId };
}

/**
 * Released CPU geometry (#10264) has no triangles to sum: its entities' areas
 * come from what the backing recorded while they were resident. An entity the
 * backing cannot answer for stays absent (no area), never 0 m².
 */
function withReleasedMeshAreas(
  areas: Map<number, MeshAreaEntry>, modelId: string, meshes: readonly MeshData[],
): Map<number, MeshAreaEntry> {
  const metadata = releasedGeometryMetadata();
  const answered = new Set<number>();
  for (const mesh of meshes) {
    if (!isReleasedMesh(mesh)) continue;
    const ids = mesh.entityIds?.length ? new Set(mesh.entityIds) : [mesh.expressId];
    for (const entityId of ids) {
      if (answered.has(entityId)) continue;
      answered.add(entityId);
      const backed = metadata?.area(modelId, entityId);
      // Replace only this model's partial sum, never another model's same id.
      if (backed) areas.set(entityId, backed);
      else areas.delete(entityId);
    }
  }
  return areas;
}
