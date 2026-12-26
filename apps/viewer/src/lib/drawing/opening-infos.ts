/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the model states for each door and window a drawing cut passes (#12672): shared by the plan's
 * door swings and window frames and the elevations' opening lines.
 */

import { RelationshipType } from '@ifc-lite/data';
import type { Drawing2D, DrawingMeshSource, EntityKey, PlanOpeningInfo } from '@ifc-lite/drawing-2d';
import { effectiveMetadataRecord, type EffectiveRelationshipOverlay, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import type { PlacementComposeCache } from '@/lib/compare/worldPlacement';
import type { PlacementMutationOverlay } from '@/lib/compare/worldPlacementAxis';
import { roomSymbolicSource } from '@/lib/collab/room-symbolic-source';
import { resolveEffectiveWorldPlacement } from '@/lib/model-placement/symbolic-placement-transform';
import { effectiveMutationRelationships } from '@/sdk/adapters/query-overlay-relations';
import { drawingEntityOf } from './drawing-geometry-context';
import { orderPanelOperations, readTypeWindowPanels, type RawWindowPanel } from './window-panel-operations';

type MetadataView = Parameters<typeof effectiveMetadataRecord>[2];
const WINDOW_TYPES = /^ifcwindow(standardcase)?$/i;

/** Conjugate row-major IFC Z-up placement `M` into WebGL Y-up (`S · M · S^T`, S: `(x,y,z)->(x,z,-y)`). */
function conjugateZupToYup(m: readonly number[], unitScale: number): number[] {
  return [
    m[0], m[2], -m[1], m[3] * unitScale,
    m[8], m[10], -m[9], m[11] * unitScale,
    -m[4], -m[6], m[5], -m[7] * unitScale,
    0, 0, 0, 1,
  ];
}

export function resolvePlacementLocalToWorld(
  store: IfcDataStore,
  expressId: number,
  caches: Map<IfcDataStore, PlacementComposeCache>,
  view?: PlacementMutationOverlay | null,
): number[] | undefined {
  let cache = caches.get(store);
  if (!cache) { cache = new Map(); caches.set(store, cache); }
  const roomSource = roomSymbolicSource(store);
  const placed = resolveEffectiveWorldPlacement(store, expressId, view, roomSource, cache);
  const unitScale = (roomSource ? roomSource.dataStore.lengthUnitScale : store.lengthUnitScale) ?? 1;
  return placed ? conjugateZupToYup(placed, unitScale) : undefined;
}

/** Resolve the current `IfcRelDefinesByType` target through the mutation overlay. */
function resolveCurrentTypeId(
  store: IfcDataStore,
  view: MetadataView,
  overlay: EffectiveRelationshipOverlay | null,
  id: number,
): number | undefined {
  if (view?.isDeleted(id)) return undefined;
  if (overlay && view) {
    for (const rel of overlay.relationships) {
      if (rel.relationshipType !== 'IfcRelDefinesByType' || !rel.related.includes(id)) continue;
      const typeId = rel.relating.find((t) => !view.isDeleted(t));
      if (typeId !== undefined) return typeId;
    }
    const edges = store.relationships?.inverse?.getEdges(id, RelationshipType.DefinesByType) ?? [];
    for (const edge of edges) {
      if (!overlay.supersededSourceIds.has(edge.relationshipId) && !view.isDeleted(edge.relationshipId) && !view.isDeleted(edge.target)) {
        return edge.target;
      }
    }
    return undefined;
  }
  return store.relationships?.getRelated(id, RelationshipType.DefinesByType, 'inverse')[0];
}

/** `OperationType` / `PartitioningType` of the occurrence, else of its current type (IfcRelDefinesByType; falling back to `IfcWindowStyle.OperationType` in IFC2X3); the panel operations of the type for windows when requested. */
function openingInfo(
  store: IfcDataStore,
  view: MetadataView,
  overlay: EffectiveRelationshipOverlay | null,
  id: number,
  ifcType: string | undefined,
  viewKey: string,
  panelCache: Map<string, RawWindowPanel[]> | undefined,
): PlanOpeningInfo {
  const typeId = resolveCurrentTypeId(store, view, overlay, id);
  const records = [effectiveMetadataRecord(store, id, view), typeId === undefined ? undefined : effectiveMetadataRecord(store, typeId, view)];
  // null/undefined/`$` and NOTDEFINED are not statements.
  const attrOf = (r: (typeof records)[number], name: string) => {
    const v = r?.attributes[r.names.indexOf(name)];
    return typeof v === 'string' && v.trim() !== '' && v.replace(/\./g, '').toUpperCase() !== 'NOTDEFINED' ? v : undefined;
  };
  const stated = (name: string) => records.map((r) => attrOf(r, name)).find((v): v is string => v !== undefined);
  const isWindow = WINDOW_TYPES.test(records[0]?.type ?? ifcType ?? '');
  // IFC2X3 has no PartitioningType attribute; IfcWindowStyle.OperationType carries the panel layout instead.
  const partitioningType = stated('PartitioningType')
    ?? (isWindow && records[1]?.type.toUpperCase() === 'IFCWINDOWSTYLE' ? attrOf(records[1], 'OperationType') : undefined);
  let panelOperations: string[] | undefined;
  if (panelCache && typeId !== undefined && isWindow) {
    const cacheKey = `${viewKey}:${typeId}`;
    let panels = panelCache.get(cacheKey);
    if (!panels) {
      panels = readTypeWindowPanels(store, view, typeId);
      panelCache.set(cacheKey, panels);
    }
    // Panel operations are read from the type only; an occurrence's own panel sets are not read (#12518).
    panelOperations = orderPanelOperations(partitioningType, panels);
  }
  return { operationType: stated('OperationType'), partitioningType, ...(panelOperations ? { panelOperations } : {}) };
}

/** The model's own plan symbols, by the local ids of the one store they were read from (compared by identity). */
export interface AuthoredSymbols {
  store: object | null;
  entities: ReadonlySet<number>;
}

/**
 * What the model states for each opening. One with an authored plan symbol
 * keeps that; `buildOpeningSymbols` decides the rest as it does headless (a
 * door stating no operation keeps its body, #12633; a window defaults to one panel).
 */
export function openingInfos(
  summaries: ReadonlyMap<EntityKey, { expressId: number; ifcType?: string }>,
  authored: AuthoredSymbols,
  options?: { includePanelOperations?: boolean },
): Map<EntityKey, PlanOpeningInfo> {
  const state = useViewerStore.getState();
  const infos = new Map<EntityKey, PlanOpeningInfo>();
  const overlays = new Map<string, EffectiveRelationshipOverlay | null>();
  const panelCache = options?.includePanelOperations ? new Map<string, RawWindowPanel[]>() : undefined;
  for (const [key, summary] of summaries) {
    const ref = drawingEntityOf(state, summary.expressId);
    const legacy = ref?.modelId === 'legacy';
    const store = legacy ? state.ifcDataStore : ref && state.models.get(ref.modelId)?.ifcDataStore;
    // Authored ids are local to their store; a federated mesh id is global.
    if (!ref || !store || (store === authored.store && authored.entities.has(ref.expressId))) continue;
    const viewKey = legacy ? '__legacy__' : ref.modelId;
    const view = state.mutationViews.get(viewKey);
    let overlay = overlays.get(viewKey);
    if (overlay === undefined) {
      overlay = view ? effectiveMutationRelationships(store, view) : null;
      overlays.set(viewKey, overlay);
    }
    infos.set(key, openingInfo(store, view, overlay, ref.expressId, summary.ifcType, viewKey, panelCache));
  }
  return infos;
}

export interface PlanOpeningSymbols {
  /** The cut's source; its geometry pass also accumulates compact opening summaries. */
  tee: (source: DrawingMeshSource) => DrawingMeshSource;
  /**
   * The finished drawing with a symbol for each crossed opening that states its
   * operation and has no authored symbol. The bodies stay, for tags, snapping
   * and section caps; renderers draw the symbol instead (`withoutSymbolizedBodies`).
   */
  attach: (drawing: Drawing2D, authored: AuthoredSymbols) => Drawing2D;
  /** True when the cut pass saw at least one door or window opening. */
  hasOpenings: () => boolean;
  /** Fingerprint of effective opening metadata (`OperationType` / `PartitioningType`) for re-attaching on edits. */
  metadataKey: (authored: AuthoredSymbols) => string;
}


/** One opening's contribution to a metadata fingerprint: everything `openingInfo` reads, so an edit to any of it redraws. */
export function openingInfoKey(key: EntityKey, info: PlanOpeningInfo): string {
  return `${key}:${info.operationType ?? ''}:${info.partitioningType ?? ''}:${(info.panelOperations ?? []).join(',')}`;
}
