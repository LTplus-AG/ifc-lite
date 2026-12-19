/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useMemo } from 'react';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore, type FederatedModel } from '@/store';
import { getEffectiveGeoreference, hasDeclaredCrs, offersCesium } from '@/lib/geo/effective-georef';
import { placementDraftConversion } from '@/lib/geo/placement-rotation';
import { usePlacementProjectionKind } from '@/lib/geo/use-placement-projection-kind';

/**
 * Resolves the active viewport georeference (pinned anchor, else first federated
 * model with a usable map conversion, else legacy single-model store) and syncs
 * Cesium availability and source-model state to the viewer store.
 */
export function useViewportGeoreference(
  storeModels: ReadonlyMap<string, FederatedModel>,
  ifcDataStore: IfcDataStore | null | undefined,
  mergedCoordinateInfo: CoordinateInfo | undefined,
) {
  const cesiumPlacementDraft = useViewerStore((s) => s.cesiumPlacementDraft);
  const cesiumPlacementDraftModelId = useViewerStore((s) => s.cesiumPlacementDraftModelId);
  const anchorModelIdOverride = useViewerStore((s) => s.anchorModelIdOverride);
  const georefMutations = useViewerStore((s) => s.georefMutations);
  const setCesiumSourceModelId = useViewerStore((s) => s.setCesiumSourceModelId);
  const setCesiumAvailable = useViewerStore((s) => s.setCesiumAvailable);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);

  // Keep the placement panel context available regardless of map/solar toggles.
  // The Cesium overlay and solar study also consume this effective georeference.
  const sourceGeoref = useMemo(() => {
    // Check federated models, preferring the user-pinned anchor when present.
    // Matches findReferenceGeorefModel() in useIfcFederation so the Cesium bridge
    // and the parse-time alignment agree on which model drives the world frame.
    //
    // The ungated `selectAnchorGeoref` (lib/geo/useAnchorGeoreference) shares this
    // "pinned anchor, else first model with a usable map-conversion georef"
    // selection for the basepoint overlay and the measure-tool XYZ readout. This
    // memo stays bespoke on purpose: it iterates in the store's insertion order
    // (not loadedAt), and includes the storey elevations that the Cesium
    // bridge consumes. Draft preview is layered after CRS classification.
    const orderedModels = (() => {
      if (!anchorModelIdOverride) return Array.from(storeModels);
      const entries = Array.from(storeModels);
      const anchorIdx = entries.findIndex(([id]) => id === anchorModelIdOverride);
      if (anchorIdx <= 0) return entries;
      return [entries[anchorIdx], ...entries.slice(0, anchorIdx), ...entries.slice(anchorIdx + 1)];
    })();

    for (const [modelId, model] of orderedModels) {
      const ds = model.ifcDataStore;
      if (!ds) continue;
      const effective = getEffectiveGeoreference(
        ds as IfcDataStore,
        model.geometryResult?.coordinateInfo,
        georefMutations.get(modelId),
      );
      if (
        hasDeclaredCrs(effective?.projectedCRS)
        && effective?.mapConversion
        && effective.source !== 'siteLocation'
      ) {
        return {
          ...effective,
          mapConversion: effective.mapConversion,
          sourceModelId: modelId,
          storeyElevations: ds.spatialHierarchy?.storeyElevations,
        };
      }
    }

    if (ifcDataStore) {
      const effective = getEffectiveGeoreference(
        ifcDataStore as IfcDataStore,
        mergedCoordinateInfo,
        georefMutations.get('__legacy__'),
      );
      if (
        hasDeclaredCrs(effective?.projectedCRS)
        && effective?.mapConversion
        && effective.source !== 'siteLocation'
      ) {
        return {
          ...effective,
          mapConversion: effective.mapConversion,
          sourceModelId: '__legacy__',
          storeyElevations: ifcDataStore.spatialHierarchy?.storeyElevations,
        };
      }
    }

    return null;
    // Georeference edits can change the underlying data without replacing its store.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    storeModels,
    ifcDataStore,
    georefMutations,
    mutationVersion,
    // Only the (stable) coordinateInfo is read here, not the whole result —
    // depending on `mergedGeometryResult` re-runs this on every streamed
    // geometry batch, re-triggering the property-set georef scan each time.
    mergedCoordinateInfo,
    anchorModelIdOverride,
  ]);

  const projectionKind = usePlacementProjectionKind(sourceGeoref?.projectedCRS);
  const georef = useMemo(() => {
    if (!sourceGeoref) return null;
    // Pending classification must expose the authored anchor, while retaining
    // a valid projected draft for its eventual preview (#7060).
    const preview = projectionKind === 'projected'
      && cesiumPlacementDraftModelId === sourceGeoref.sourceModelId ? cesiumPlacementDraft : null;
    return {
      ...sourceGeoref,
      baseMapConversion: sourceGeoref.mapConversion,
      mapConversion: preview ? placementDraftConversion(sourceGeoref.mapConversion, preview) : sourceGeoref.mapConversion,
    };
  }, [sourceGeoref, projectionKind, cesiumPlacementDraft, cesiumPlacementDraftModelId]);

  useEffect(() => {
    function hasGeoref(): boolean {
      for (const [modelId, model] of storeModels) {
        const ds = model.ifcDataStore;
        if (!ds) continue;
        const effective = getEffectiveGeoreference(
          ds as IfcDataStore,
          model.geometryResult?.coordinateInfo,
          georefMutations.get(modelId),
        );
        if (offersCesium(effective)) return true;
      }
      if (ifcDataStore) {
        const effective = getEffectiveGeoreference(
          ifcDataStore as IfcDataStore,
          mergedCoordinateInfo,
          georefMutations.get('__legacy__'),
        );
        if (offersCesium(effective)) return true;
      }
      return false;
    }
    setCesiumAvailable(hasGeoref());
    // Depend on the stable coordinateInfo rather than the whole mergedGeometryResult.
  }, [storeModels, ifcDataStore, georefMutations, mutationVersion, setCesiumAvailable, mergedCoordinateInfo]);

  useEffect(() => {
    setCesiumSourceModelId(georef?.sourceModelId ?? null);
  }, [georef?.sourceModelId, setCesiumSourceModelId]);

  return georef;
}
