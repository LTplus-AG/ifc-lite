/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Door swings and window frames on the viewer's plan cut. The headless
 * `generateFloorPlan` draws them behind `openingSymbols`; the viewer cuts through
 * `Drawing2DGenerator.generateFromSource`, which never did, so the on-screen plan
 * and its SVG/DXF export showed doors as cut bodies. Here the door and window
 * meshes are read from the same source the cut uses, symbolized with the
 * operation the model states (the occurrence's, else its type's), and left out of
 * the cut so they are not drawn twice.
 */

import { buildOpeningSymbols, boundsExtendLine, makeEntityKey, type Drawing2D, type EntityKey, type PlanOpeningInfo, type PlanSymbol, type SectionConfig } from '@ifc-lite/drawing-2d';
import { RelationshipType } from '@ifc-lite/data';
import type { MeshData } from '@ifc-lite/geometry';
import { effectiveMetadataRecord, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { drawingEntityOf } from './drawing-geometry-context';
import type { DrawingGeometry } from './drawing-geometry-source';
import type { DrawingMeshFilter } from './drawing-mesh-filter';

const OPENING_TYPES = /^ifc(door|window)(standardcase)?$/i;
const isOpeningType = (ifcType: string | undefined): boolean => OPENING_TYPES.test(ifcType ?? '');

type MetadataView = Parameters<typeof effectiveMetadataRecord>[2];

/** A stated attribute of an entity; null/undefined/`$` and NOTDEFINED are not statements. */
function statedAttribute(store: IfcDataStore, view: MetadataView, id: number, name: string): string | undefined {
  const record = effectiveMetadataRecord(store, id, view);
  const value = record?.attributes[record.names.indexOf(name)];
  return typeof value === 'string' && value.replace(/\./g, '').toUpperCase() !== 'NOTDEFINED' && value.trim() !== '' ? value : undefined;
}

/** `OperationType` / `PartitioningType` of the occurrence, else of its type (IfcRelDefinesByType). */
function openingInfo(store: IfcDataStore, view: MetadataView, id: number): PlanOpeningInfo {
  const typeId = store.relationships?.getRelated(id, RelationshipType.DefinesByType, 'inverse')[0];
  const stated = (name: string) => statedAttribute(store, view, id, name) ?? (typeId === undefined ? undefined : statedAttribute(store, view, typeId, name));
  return { operationType: stated('OperationType'), partitioningType: stated('PartitioningType') };
}

export interface PlanOpeningSymbols {
  /** The cut's mesh filter without the elements that are drawn as symbols. */
  keep: DrawingMeshFilter;
  /** The drawing with the symbols and their extent. */
  attach: (drawing: Drawing2D) => Drawing2D;
}

/**
 * `authored` holds the express ids that carry the model's own plan symbol, read from the
 * symbolic representation the hybrid drawing draws when "Use symbolic representations" is
 * on; omit it when that option is off. Those elements are left out of the generated
 * symbols and stay in the cut, so the hybrid step finds them there and replaces their body
 * with the authored symbol, rather than the plan showing both.
 */
export async function planOpeningSymbols(geometry: DrawingGeometry, keep: DrawingMeshFilter, config: SectionConfig, authored?: ReadonlySet<number>): Promise<PlanOpeningSymbols> {
  const none: PlanOpeningSymbols = { keep, attach: (drawing) => drawing };
  if (config.plane.axis !== 'y' || config.plane.customPlane) return none;
  const openings: MeshData[] = [];
  const wanted: DrawingMeshFilter = (mesh) => isOpeningType(mesh.ifcType) && keep(mesh) && !authored?.has(mesh.expressId);
  for await (const batch of geometry.source(wanted, { instanced: true }).pass('geometry')) {
    for (const mesh of batch) if (isOpeningType(mesh.ifcType) && !authored?.has(mesh.expressId)) openings.push(mesh);
  }
  if (openings.length === 0) return none;

  const state = useViewerStore.getState();
  const infos = new Map<EntityKey, PlanOpeningInfo>();
  for (const mesh of openings) {
    const key = makeEntityKey(mesh.modelIndex ?? 0, mesh.expressId);
    const ref = infos.has(key) ? undefined : drawingEntityOf(state, mesh.expressId);
    const legacy = ref?.modelId === 'legacy';
    const store = legacy ? state.ifcDataStore : ref && state.models.get(ref.modelId)?.ifcDataStore;
    if (ref && store) infos.set(key, openingInfo(store, state.mutationViews.get(legacy ? '__legacy__' : ref.modelId), ref.expressId));
  }
  const symbols: PlanSymbol[] = buildOpeningSymbols(openings, config.plane, infos);
  if (symbols.length === 0) return none;

  const symbolized = new Set(symbols.map((symbol) => symbol.entityId));
  return {
    keep: (mesh) => keep(mesh) && !symbolized.has(mesh.expressId),
    attach: (drawing) => {
      let bounds = drawing.bounds;
      for (const symbol of symbols) for (const line of symbol.lines) bounds = boundsExtendLine(bounds, line);
      return { ...drawing, planSymbols: symbols, bounds };
    },
  };
}
