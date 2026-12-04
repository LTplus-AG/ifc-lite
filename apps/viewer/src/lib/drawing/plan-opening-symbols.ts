/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Door swings and window frames on the viewer's plan cut (#12672). The headless
 * `generateFloorPlan` draws them behind `openingSymbols`; the viewer cuts through
 * `Drawing2DGenerator.generateFromSource`, which never did, so the on-screen plan
 * and its SVG/DXF export showed doors as cut bodies.
 *
 * One pass: the cut's own geometry pass hands the door and window meshes to
 * this module on the way through, so no geometry is read twice. Once the
 * drawing is done, each opening the plan crosses is symbolized with the
 * operation the model states (the occurrence's, else its type's) and its cut
 * body is taken out, so it is not drawn twice.
 */

import { buildOpeningSymbols, boundsExtendLine, makeEntityKey, type Drawing2D, type DrawingMeshSource, type EntityKey, type PlanOpeningInfo, type SectionConfig } from '@ifc-lite/drawing-2d';
import { RelationshipType } from '@ifc-lite/data';
import type { MeshData } from '@ifc-lite/geometry';
import { effectiveMetadataRecord, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { drawingEntityOf } from './drawing-geometry-context';

const OPENING_TYPES = /^ifc(door|window)(standardcase)?$/i;

type MetadataView = Parameters<typeof effectiveMetadataRecord>[2];

/** `OperationType` / `PartitioningType` of the occurrence, else of its type (IfcRelDefinesByType). */
function openingInfo(store: IfcDataStore, view: MetadataView, id: number): PlanOpeningInfo {
  const typeId = store.relationships?.getRelated(id, RelationshipType.DefinesByType, 'inverse')[0];
  const records = [effectiveMetadataRecord(store, id, view), typeId === undefined ? undefined : effectiveMetadataRecord(store, typeId, view)];
  // null/undefined/`$` and NOTDEFINED are not statements.
  const stated = (name: string) => records.map((r) => r?.attributes[r.names.indexOf(name)])
    .find((v): v is string => typeof v === 'string' && v.trim() !== '' && v.replace(/\./g, '').toUpperCase() !== 'NOTDEFINED');
  return { operationType: stated('OperationType'), partitioningType: stated('PartitioningType') };
}

/** What the model states for each opening; an opening that states nothing keeps its cut body (as #12633 does headless). */
function openingInfos(openings: readonly MeshData[]): Map<EntityKey, PlanOpeningInfo> {
  const state = useViewerStore.getState();
  const infos = new Map<EntityKey, PlanOpeningInfo>();
  for (const mesh of openings) {
    const key = makeEntityKey(mesh.modelIndex ?? 0, mesh.expressId);
    if (infos.has(key)) continue;
    const ref = drawingEntityOf(state, mesh.expressId);
    const legacy = ref?.modelId === 'legacy';
    const store = legacy ? state.ifcDataStore : ref && state.models.get(ref.modelId)?.ifcDataStore;
    const info = ref && store ? openingInfo(store, state.mutationViews.get(legacy ? '__legacy__' : ref.modelId), ref.expressId) : {};
    if (/door/i.test(mesh.ifcType ?? '') ? info.operationType : info.partitioningType) infos.set(key, info);
  }
  return infos;
}

export interface PlanOpeningSymbols {
  /** The cut's source; its geometry pass also collects the door and window meshes. */
  tee: (source: DrawingMeshSource) => DrawingMeshSource;
  /**
   * The finished drawing with each crossed opening drawn as its symbol instead
   * of its body. Openings in `authored` keep what the drawing already shows:
   * the model's own plan symbol wins over a generated one.
   */
  attach: (drawing: Drawing2D, authored: ReadonlySet<number>) => Drawing2D;
}

export function planOpeningSymbols(config: SectionConfig): PlanOpeningSymbols {
  const openings: MeshData[] = [];
  if (config.plane.axis !== 'y' || config.plane.customPlane) return { tee: (source) => source, attach: (drawing) => drawing };
  return {
    tee: (source) => ({
      async *pass(kind) {
        if (kind === 'geometry') openings.length = 0;
        for await (const batch of source.pass(kind)) {
          if (kind === 'geometry') for (const mesh of batch) if (OPENING_TYPES.test(mesh.ifcType ?? '')) openings.push(mesh);
          yield batch;
        }
      },
    }),
    attach: (drawing, authored) => {
      const infos = openingInfos(openings.filter((mesh) => !authored.has(mesh.expressId)));
      const symbols = buildOpeningSymbols(openings.filter((mesh) => infos.has(makeEntityKey(mesh.modelIndex ?? 0, mesh.expressId))), config.plane, infos);
      if (symbols.length === 0) return drawing;
      const symbolized = new Set(symbols.map((symbol) => makeEntityKey(symbol.modelIndex, symbol.entityId)));
      const drawn = <T extends { entityId: number; modelIndex: number }>(items: T[]): T[] =>
        items.filter((item) => !symbolized.has(makeEntityKey(item.modelIndex, item.entityId)));
      let bounds = drawing.bounds;
      for (const symbol of symbols) for (const line of symbol.lines) bounds = boundsExtendLine(bounds, line);
      return {
        ...drawing,
        lines: drawn(drawing.lines),
        cutPolygons: drawn(drawing.cutPolygons),
        layerBaseCutPolygons: drawing.layerBaseCutPolygons && drawn(drawing.layerBaseCutPolygons),
        projectionPolygons: drawn(drawing.projectionPolygons),
        planSymbols: symbols,
        bounds,
      };
    },
  };
}
