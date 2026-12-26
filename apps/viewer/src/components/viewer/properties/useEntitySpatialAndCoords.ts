/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo } from 'react';
import { QuantityType, isSpatialStructureTypeName, isStoreyLikeSpatialTypeName } from '@ifc-lite/data';
import type { GeometryResult } from '@ifc-lite/geometry';
import { extractGeoreferencingOnDemand, fileUnitByName, measureUnit, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { normalizeMutationModelId } from '@/sdk/adapters/model-compat';
import { toGlobalIdFromModels } from '@/store/globalId';
import type { EntityRef, FederatedModel } from '@/store/types';
import { useRenderFrameOffsets } from '@/hooks/useRenderFrameOffsets';
import { isReleasedMesh } from '@/lib/released-mesh-provenance';
import { releasedGeometryMetadata } from '@/lib/geometry-backing/released-geometry-metadata';
import { storedFlatRenderBox } from '@/lib/geometry-backing/stored-flat-evidence';
import { useReleasedGeometryRevision } from '@/lib/geometry-backing/use-released-geometry-revision';
import { viewerToIfcAxes } from '@/lib/geo/coordinate-frame';
import { placementFor } from '@/lib/model-placement/state';
import { getEffectiveGeoreference, getIfcLengthUnitScale } from '@/lib/geo/effective-georef';
import { displayStoreyElevationMeters } from '@/lib/geo/storey-elevation';
import type { ZoneSet } from '@/lib/zones';
import { renderToWorldViewer } from '../tools/measure-modes/coordinates';
import { effectiveQuantitySets } from './effectiveSets';

export interface ZoneMembershipRow {
  setId: string;
  label: string;
  value: string;
  straddles: boolean;
  zoneSet: ZoneSet;
}

export interface SpatialContainmentStat {
  label: string;
  value: string | number;
}

type Point3 = { x: number; y: number; z: number };

export interface EntitySpatialAndCoords {
  spatialInfo: { storeyId: number; storeyName: string; elevation: number | undefined; height: number | undefined } | null;
  entityCoordinates: { local: { min: Point3; max: Point3; center: Point3 }; worldYup: { center: Point3 }; worldZup: { center: Point3 }; hasLargeCoordinates: boolean } | null;
  georef: ReturnType<typeof extractGeoreferencingOnDemand>;
  effectiveGeoref: ReturnType<typeof getEffectiveGeoreference>;
  lengthUnitScale: number;
  spatialContainment: SpatialContainmentStat[] | null;
  zoneMembership: ZoneMembershipRow[] | null;
}

const LENGTH_SI_PREFIXES: Readonly<Record<string, number>> = {
  '': 1, a: 1e-18, f: 1e-15, p: 1e-12, n: 1e-9, µ: 1e-6, m: 1e-3, c: 1e-2, d: 1e-1,
  da: 1e1, h: 1e2, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18,
};
const LENGTH_FIXED_UNITS: Readonly<Record<string, number>> = {
  in: 0.0254, ft: 0.3048, yd: 0.9144, mi: 1609.344, 'US SURVEY FOOT': 1200 / 3937,
  METRE: 1, MILLIMETRE: 1e-3, CENTIMETRE: 1e-2, DECIMETRE: 1e-1, KILOMETRE: 1e3,
  INCH: 0.0254, FOOT: 0.3048, YARD: 0.9144, MILE: 1609.344,
};

function fixedLengthUnitScale(symbol: string): number | undefined {
  const trimmed = symbol.trim();
  const normalized = trimmed.toUpperCase().replace(/[ _.-]+/g, ' ');
  if (Object.hasOwn(LENGTH_FIXED_UNITS, trimmed)) return LENGTH_FIXED_UNITS[trimmed];
  if (Object.hasOwn(LENGTH_FIXED_UNITS, normalized)) return LENGTH_FIXED_UNITS[normalized];
  if (trimmed.endsWith('m')) {
    const prefix = trimmed.slice(0, -1);
    if (Object.hasOwn(LENGTH_SI_PREFIXES, prefix)) return LENGTH_SI_PREFIXES[prefix];
  }
  return undefined;
}

function resolveLengthUnitSymbol(store: IfcDataStore, symbol: string): number | undefined {
  const fixedScale = fixedLengthUnitScale(symbol);
  if (fixedScale === undefined) return undefined;
  const fromFile = fileUnitByName(store, symbol);
  if (fromFile && !fromFile.siOffset && Number.isFinite(fromFile.siScale) && fromFile.siScale > 0) {
    return fromFile.siScale;
  }
  return fixedScale;
}

/** Convert a storey height property/quantity into metres (matching SpatialLocationBadge). */
function storeyHeightScale(
  store: IfcDataStore,
  item: { unit?: string; unitSiScale?: number; explicitUnitSiScale?: number; explicitUnitUnresolved?: boolean },
): number | undefined {
  if (item.explicitUnitUnresolved) return undefined;
  const ownScale = item.explicitUnitSiScale ?? item.unitSiScale;
  if (ownScale !== undefined) return Number.isFinite(ownScale) && ownScale > 0 ? ownScale : undefined;
  if (item.unit) return resolveLengthUnitSymbol(store, item.unit);
  if (store.lengthUnitUnknown) return undefined;
  const scale = getIfcLengthUnitScale(store);
  return Number.isFinite(scale) && scale > 0 ? scale : undefined;
}

/**
 * Computes spatial location, bounding coordinates, georeferencing, spatial
 * containment stats, and location-zone membership for the selected entity.
 */
export function useEntitySpatialAndCoords({
  selectedEntity,
  selectedEntityId,
  activeDataStore,
  model,
  ifcDataStore,
  geometryResult,
  models,
  mutationVersion,
}: {
  selectedEntity: EntityRef | null;
  selectedEntityId: number | null;
  activeDataStore: IfcDataStore | null | undefined;
  model: FederatedModel | null;
  ifcDataStore: IfcDataStore | null | undefined;
  geometryResult: GeometryResult | null | undefined;
  models: Map<string, FederatedModel>;
  mutationVersion: number;
}): EntitySpatialAndCoords {
  const zoneSets = useViewerStore((s) => s.zoneSets);
  const zoneAssignments = useViewerStore((s) => s.zoneAssignments);
  const georefMutations = useViewerStore((s) => s.georefMutations);
  const modelId = model?.id ?? selectedEntity?.modelId;
  const mutationView = useViewerStore((s) => modelId ? s.getMutationView(normalizeMutationModelId(s, modelId)) : null);
  const renderFrame = useRenderFrameOffsets();
  const releasedRevision = useReleasedGeometryRevision();
  // The stored box of a reopened model is withheld while the model is turned (#14770). The angle, not the whole placement: a drag must not read every mesh again.
  const heading = useViewerStore((s) => (model ? placementFor(s.modelPlacement, model.id).rotation.angle : 0));

  const spatialInfo = useMemo(() => {
    const originalExpressId = selectedEntity?.expressId;
    if (!originalExpressId || !activeDataStore?.spatialHierarchy) return null;

    const hierarchy = activeDataStore.spatialHierarchy;
    const storeyId = hierarchy.elementToStorey.get(originalExpressId);
    if (!storeyId) return null;

    let height = hierarchy.storeyHeights?.get(storeyId);
    if (height === undefined) {
      const storeyProps = mutationView && mutationVersion >= 0
        ? mutationView.getForEntity(storeyId)
        : (typeof activeDataStore.getProperties === 'function'
          ? activeDataStore.getProperties(storeyId)
          : activeDataStore.properties?.getForEntity(storeyId) ?? []);
      for (const pset of storeyProps) {
        for (const prop of pset.properties) {
          if (['grossheight', 'netheight', 'height'].includes(prop.name.toLowerCase())) {
            // An SI factor gives the size of a unit, not its dimension. Untyped
            // numeric heights may inherit project length units or name a known length.
            const measure = prop.dataType ? measureUnit(prop.dataType) : undefined;
            if (prop.dataTypeMixed || (measure && (measure.kind !== 'typed' || measure.unitType !== 'LENGTHUNIT'))) continue;
            if (!measure && prop.unit && fixedLengthUnitScale(prop.unit) === undefined) continue;
            // Only a complete numeric label can inherit the project's length unit.
            if (typeof prop.value !== 'number' && typeof prop.value !== 'string') continue;
            const val = Number(prop.value);
            const scale = storeyHeightScale(activeDataStore, prop);
            if (Number.isFinite(val) && val > 0 && scale !== undefined) { height = val * scale; break; }
          }
        }
        if (height !== undefined) break;
      }
    }

    if (height === undefined) {
      const storeyQtos = effectiveQuantitySets(
        mutationVersion >= 0 ? mutationView : null,
        storeyId,
        (id) => (typeof activeDataStore.getQuantities === 'function'
          ? activeDataStore.getQuantities(id)
          : activeDataStore.quantities?.getForEntity(id) ?? []),
      );
      for (const qto of storeyQtos) {
        for (const qty of qto.quantities) {
          if (qty.type !== QuantityType.Length) continue;
          if (['grossheight', 'netheight', 'height'].includes(qty.name.toLowerCase()) && typeof qty.value === 'number' && qty.value > 0) {
            const scale = storeyHeightScale(activeDataStore, qty);
            if (scale !== undefined) {
              height = qty.value * scale;
              break;
            }
          }
        }
        if (height !== undefined) break;
      }
    }

    if (height === undefined && hierarchy.storeyElevations.size > 1) {
      const currentElevation = hierarchy.storeyElevations.get(storeyId);
      if (currentElevation !== undefined) {
        let nextElevation: number | undefined;
        for (const [, elev] of hierarchy.storeyElevations) {
          if (elev > currentElevation && (nextElevation === undefined || elev < nextElevation)) {
            nextElevation = elev;
          }
        }
        if (nextElevation !== undefined) height = nextElevation - currentElevation;
      }
    }

    return {
      storeyId,
      storeyName: activeDataStore.entities.getName(storeyId) || `Storey #${storeyId}`,
      elevation: hierarchy.storeyElevations.get(storeyId),
      height,
    };
  }, [selectedEntity, activeDataStore, mutationView, mutationVersion]);

  const entityCoordinates = useMemo(() => {
    if (!selectedEntity) return null;
    const geoResult = model?.geometryResult ?? geometryResult;
    if (!geoResult?.meshes) return null;

    const targetExpressId = toGlobalIdFromModels(models, selectedEntity.modelId, selectedEntity.expressId);
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let found = false;
    let released = false;

    for (const mesh of geoResult.meshes) {
      if (mesh.expressId !== targetExpressId) continue;
      found = true;
      if (isReleasedMesh(mesh)) { released = true; continue; }
      const pos = mesh.positions;
      const o = mesh.origin;
      const ox = o ? o[0] : 0, oy = o ? o[1] : 0, oz = o ? o[2] : 0;
      for (let i = 0; i < pos.length; i += 3) {
        const x = pos[i] + ox, y = pos[i + 1] + oy, z = pos[i + 2] + oz;
        if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
        if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
      }
    }

    if (!found) {
      // Reopened from a stored copy (#14770): the element's box is in the copy's table.
      const stored = model && storedFlatRenderBox(useViewerStore.getState(), model.id, targetExpressId);
      if (!stored) return null;
      [minX, minY, minZ] = stored.min; [maxX, maxY, maxZ] = stored.max;
    }
    if (released) {
      const backed = releasedGeometryMetadata()?.bounds(selectedEntity.modelId === 'legacy' ? '__legacy__' : selectedEntity.modelId, targetExpressId);
      if (!backed) return null;
      minX = Math.min(minX, backed.min[0]); minY = Math.min(minY, backed.min[1]); minZ = Math.min(minZ, backed.min[2]);
      maxX = Math.max(maxX, backed.max[0]); maxY = Math.max(maxY, backed.max[1]); maxZ = Math.max(maxZ, backed.max[2]);
    }

    const coordInfo = geoResult.coordinateInfo;
    const localCenter = { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (minZ + maxZ) / 2 };
    const worldCenterYup = renderToWorldViewer(localCenter, renderFrame);
    const worldCenterZup = viewerToIfcAxes(worldCenterYup);

    return {
      local: { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ }, center: localCenter },
      worldYup: { center: worldCenterYup },
      worldZup: { center: worldCenterZup },
      hasLargeCoordinates: (coordInfo?.hasLargeCoordinates ?? false) || !!renderFrame.wasmRtcOffsetIfc,
    };
    // Recompute when released-geometry backed bounds become available, and when the model is turned.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEntity, model, geometryResult, models, renderFrame, releasedRevision, heading]);

  const georef = useMemo(() => {
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    if (!dataStore) return null;
    const info = extractGeoreferencingOnDemand(dataStore as IfcDataStore);
    return info?.hasGeoreference ? info : null;
  }, [model, ifcDataStore]);

  const effectiveGeoref = useMemo(() => {
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    const coordinateInfo = (model?.geometryResult ?? geometryResult)?.coordinateInfo;
    const modelId = selectedEntity?.modelId === 'legacy' ? '__legacy__' : (model?.id ?? selectedEntity?.modelId);
    return getEffectiveGeoreference(dataStore, coordinateInfo, modelId ? georefMutations.get(modelId) : undefined);
    // Recompute when georeference mutations bump mutationVersion.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, ifcDataStore, geometryResult, selectedEntity?.modelId, georefMutations, mutationVersion]);

  const lengthUnitScale = useMemo(
    () => getIfcLengthUnitScale((model?.ifcDataStore ?? ifcDataStore) as IfcDataStore | null),
    [model, ifcDataStore],
  );

  const spatialContainment = useMemo(() => {
    if (!selectedEntity) return null;
    const dataStore = model?.ifcDataStore ?? ifcDataStore;
    if (!dataStore?.spatialHierarchy) return null;

    const expressId = selectedEntity.expressId;
    const hierarchy = dataStore.spatialHierarchy;
    const typeName = dataStore.entities.getTypeName(expressId);
    if (!isSpatialStructureTypeName(typeName)) return null;

    const stats: SpatialContainmentStat[] = [];
    const findNode = (node: { expressId: number; children: { expressId: number; children: unknown[]; elements: number[]; name: string; type: number }[]; elements: number[]; name: string; type: number }, targetId: number): typeof node | null => {
      if (node.expressId === targetId) return node;
      for (const child of node.children) {
        const found = findNode(child as typeof node, targetId);
        if (found) return found;
      }
      return null;
    };
    const spatialNode = findNode(hierarchy.project as Parameters<typeof findNode>[0], expressId);

    if (spatialNode) {
      if (spatialNode.children.length > 0) {
        const childTypes = new Map<string, number>();
        for (const child of spatialNode.children) {
          const ct = dataStore.entities.getTypeName(child.expressId);
          childTypes.set(ct, (childTypes.get(ct) || 0) + 1);
        }
        for (const [ct, count] of childTypes) stats.push({ label: ct, value: count });
      }
      if (spatialNode.elements.length > 0) stats.push({ label: 'Contained Elements', value: spatialNode.elements.length });
    }

    const mapSources: Array<[string, Map<number, number[]> | undefined]> = [
      ['Elements (Site)', hierarchy.bySite],
      ['Elements (Building-like)', hierarchy.byBuilding],
      ['Elements (Storey)', hierarchy.byStorey],
      ['Elements (Space)', hierarchy.bySpace],
    ];
    for (const [label, map] of mapSources) {
      const elements = map?.get(expressId);
      if (elements && elements.length > 0 && !stats.some(s => s.label === 'Contained Elements')) {
        stats.push({ label, value: elements.length });
      }
    }

    if (isStoreyLikeSpatialTypeName(typeName)) {
      const elevation = hierarchy.storeyElevations.get(expressId);
      if (elevation !== undefined) {
        const displayElevation = displayStoreyElevationMeters(elevation, effectiveGeoref, dataStore, expressId);
        stats.push({ label: 'Elevation', value: `${displayElevation.toFixed(2)} m` });
      }
    }

    return stats.length > 0 ? stats : null;
  }, [selectedEntity, model, ifcDataStore, effectiveGeoref]);

  const zoneMembership = useMemo(() => {
    if (selectedEntityId === null || zoneSets.length === 0) return null;
    const record = zoneAssignments.get(selectedEntityId);
    const rows: ZoneMembershipRow[] = [];
    for (const zs of zoneSets) {
      const assignment = record?.[zs.id];
      if (!assignment) continue;
      if (assignment.straddles) {
        const touched = assignment.touchedZoneIds
          .map((zoneId) => zs.zones.find((z) => z.id === zoneId)?.name)
          .filter((n): n is string => !!n);
        rows.push({
          setId: zs.id, label: zs.name, straddles: true, zoneSet: zs,
          value: touched.length > 0 ? `${touched.join(', ')} (straddles)` : 'straddles',
        });
      } else if (assignment.zoneName) {
        rows.push({ setId: zs.id, label: zs.name, value: assignment.zoneName, straddles: false, zoneSet: zs });
      }
    }
    return rows.length > 0 ? rows : null;
  }, [selectedEntityId, zoneSets, zoneAssignments]);

  return { spatialInfo, entityCoordinates, georef, effectiveGeoref, lengthUnitScale, spatialContainment, zoneMembership };
}
