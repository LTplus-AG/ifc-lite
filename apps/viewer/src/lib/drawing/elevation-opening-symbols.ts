/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Opening lines on the viewer's elevations and sections (cardinal X and Z cuts). The cut's own
 * geometry pass hands door and window meshes to `tee`, which keeps only compact per-entity witnesses
 * (see `elevation-opening-summary.ts`) and releases each mesh. Once the drawing is done, `attach`
 * draws each opening's lines with the headless `buildElevationOpeningLines`, from what the model
 * states (occurrence, else type through the mutation overlay; panel operations of the type).
 */

import { buildElevationOpeningLines, makeEntityKey, boundsExtendLine, type EntityKey, type SectionConfig } from '@ifc-lite/drawing-2d';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { PlacementComposeCache } from '@/lib/compare/worldPlacement';
import { useViewerStore } from '@/store';
import { getLegacySourceMutationView } from '@/sdk/adapters/model-compat';
import { drawingEntityOf } from './drawing-geometry-context';
import {
  addMeshToElevationSummary, elevationSummaryToMesh, newElevationSummary, type ElevationSummary,
} from './elevation-opening-summary';
import { openingInfoKey, openingInfos, resolvePlacementLocalToWorld, type PlanOpeningSymbols } from './opening-infos';

const OPENING_TYPES = /^ifc(door|window)(standardcase)?$/i;
const none = { store: null, entities: new Set<number>() };

export function elevationOpeningSymbols(config: SectionConfig): PlanOpeningSymbols {
  const summaries = new Map<EntityKey, ElevationSummary>();
  const axis = config.plane.axis === 'x' ? 0 : 2;
  const infosOf = () => openingInfos(summaries, none, { includePanelOperations: true });
  return {
    tee: (source) => ({
      async *pass(kind) {
        if (kind === 'geometry') summaries.clear();
        const placementCaches = kind === 'geometry' ? new Map<IfcDataStore, PlacementComposeCache>() : null;
        // An opening with no usable placement draws no lines; remember it so its later meshes are skipped.
        const skipped = new Set<EntityKey>();
        for await (const batch of source.pass(kind)) {
          if (kind === 'geometry') {
            const state = useViewerStore.getState();
            for (const mesh of batch) {
              if (!OPENING_TYPES.test(mesh.ifcType ?? '')) continue;
              const key = makeEntityKey(mesh.modelIndex ?? 0, mesh.expressId);
              if (skipped.has(key)) continue;
              let summary = summaries.get(key);
              if (!summary) {
                let localToWorld = mesh.localToWorld?.length === 16 ? mesh.localToWorld : undefined;
                if (!localToWorld && placementCaches) {
                  const ref = drawingEntityOf(state, mesh.expressId);
                  const legacy = ref?.modelId === 'legacy';
                  const store = legacy ? state.ifcDataStore : ref && state.models.get(ref.modelId)?.ifcDataStore;
                  const view = ref ? (legacy ? getLegacySourceMutationView(state) : state.mutationViews.get(ref.modelId)) : undefined;
                  if (ref && store) localToWorld = resolvePlacementLocalToWorld(store, ref.expressId, placementCaches, view, ref.modelId);
                }
                const created = newElevationSummary(mesh, localToWorld, axis);
                if (!created) { skipped.add(key); continue; }
                summary = created;
                summaries.set(key, summary);
              }
              addMeshToElevationSummary(summary, mesh);
            }
          }
          yield batch;
        }
      },
    }),
    attach: (drawing) => {
      const infos = infosOf();
      const compact = [];
      for (const [key, summary] of summaries) {
        if (!infos.has(key)) continue;
        const mesh = elevationSummaryToMesh(summary);
        if (mesh) compact.push(mesh);
      }
      const symbols = buildElevationOpeningLines(compact, config, drawing, infos);
      if (symbols.length === 0) return drawing;
      let bounds = drawing.bounds;
      for (const symbol of symbols) for (const line of symbol.lines) bounds = boundsExtendLine(bounds, line);
      return { ...drawing, planSymbols: [...(drawing.planSymbols ?? []), ...symbols], bounds };
    },
    hasOpenings: () => summaries.size > 0,
    metadataKey: () => {
      const infos = infosOf();
      if (infos.size === 0) return '';
      const parts: string[] = [];
      for (const [key, info] of infos) parts.push(openingInfoKey(key, info));
      return parts.join('|');
    },
  };
}
