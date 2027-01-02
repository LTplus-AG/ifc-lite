/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the model states for each door and window a drawing cut passes (#12672): shared by the plan's
 * door swings and window frames and the elevations' opening lines.
 */

import { RelationshipType } from '@ifc-lite/data';
import type { Drawing2D, DrawingMeshSource, EntityKey, PlanOpeningInfo } from '@ifc-lite/drawing-2d';
import { totalYupOffset } from '@ifc-lite/geometry/world-frame';
import { effectiveMetadataRecord, type EffectiveRelationshipOverlay, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import type { PlacementComposeCache } from '@/lib/compare/worldPlacement';
import type { PlacementMutationOverlay } from '@/lib/compare/worldPlacementAxis';
import { mutationViewForStore } from '@/lib/collab/room-drawing-symbolic';
import { roomSymbolicSource } from '@/lib/collab/room-symbolic-source';
import { buildRenderPointTransform, overlayAlignmentMap, overlaySourceCoordinateInfo } from '@/lib/model-placement/render-point-transform';
import { displayedTranslation, placementFor } from '@/lib/model-placement/state';
import { resolveEffectiveWorldPlacement, sourceIdForRoom } from '@/lib/model-placement/symbolic-placement-transform';
import { entityLengthScale } from '@/lib/units/entity-owner-units';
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

function applyModelPlacementToRowMajor(
  m: number[],
  store: IfcDataStore,
  modelId?: string,
): number[] | undefined {
  const state = useViewerStore.getState();
  const entry = modelId && modelId !== 'legacy'
    ? (state.models.has(modelId) ? ([modelId, state.models.get(modelId)!] as const) : undefined)
    : [...state.models].find(([, model]) => model.ifcDataStore === store);
  if (!entry) return m;
  const [ownerId, model] = entry;
  const transform = buildRenderPointTransform({
    alignmentMap: overlayAlignmentMap(model),
    rotation: placementFor(state.modelPlacement, ownerId).rotation,
    translation: displayedTranslation(state.modelPlacement, ownerId),
  });
  if (!transform) return m;
  const shift = totalYupOffset(overlaySourceCoordinateInfo(model));
  const ox = m[3]! - shift.x, oy = m[7]! - shift.y, oz = m[11]! - shift.z;
  const o = transform(ox, oy, oz);
  if (!o) return undefined;
  const c0 = transform(ox + m[0]!, oy + m[4]!, oz + m[8]!);
  const c1 = transform(ox + m[1]!, oy + m[5]!, oz + m[9]!);
  const c2 = transform(ox + m[2]!, oy + m[6]!, oz + m[10]!);
  if (!c0 || !c1 || !c2) return undefined;
  return [
    c0[0] - o[0], c1[0] - o[0], c2[0] - o[0], o[0],
    c0[1] - o[1], c1[1] - o[1], c2[1] - o[1], o[1],
    c0[2] - o[2], c1[2] - o[2], c2[2] - o[2], o[2],
    0, 0, 0, 1,
  ];
}

export function resolvePlacementLocalToWorld(
  store: IfcDataStore,
  expressId: number,
  caches: Map<IfcDataStore, PlacementComposeCache>,
  view?: PlacementMutationOverlay | null,
  modelId?: string,
): number[] | undefined {
  let cache = caches.get(store);
  if (!cache) { cache = new Map(); caches.set(store, cache); }
  const roomSource = roomSymbolicSource(store);
  const overlay = view === undefined && !roomSource ? mutationViewForStore(store) : view;
  const placed = resolveEffectiveWorldPlacement(store, expressId, overlay, roomSource, cache);
  if (!placed) return undefined;
  const unitScale = roomSource
    ? entityLengthScale(roomSource.dataStore, sourceIdForRoom(roomSource, expressId) ?? expressId)
    : entityLengthScale(store, expressId);
  return applyModelPlacementToRowMajor(conjugateZupToYup(placed, unitScale), store, modelId);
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
