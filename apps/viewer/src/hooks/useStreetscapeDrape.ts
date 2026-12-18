/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback } from 'react';
import type { Renderer } from '@ifc-lite/renderer/core';
import { projectedToLocalViewer } from '@ifc-lite/geometry';
import proj4 from 'proj4';
import { useViewerStore } from '@/store';
import { resolveProjectionId } from '@/lib/geo/reproject';
import { totalYupOffset } from '@/lib/geo/coordinate-frame';
import { anchorWorldLineVertices } from '@/lib/renderer/line-overlay-rte';
import { runGpuUpload } from '@/components/viewer/gpu-upload-guard';
import { drapeTerrainLines } from '@/lib/site-context/streetscape-drape';
import type { PlanPoint } from '@/lib/site-context/streetscape-plan';
import { worldwideAnchorDeclaration } from '@/lib/site-context/worldwide-context-lifetime';
import { findReferenceSpatialModel } from './ingest/federationAlign';
import type { TerrainOverlayMount } from './useLandXmlOverlayLines';

type DrapeMount = TerrainOverlayMount<Pick<Renderer, 'setLineOverlay'>>;

export function useStreetscapeDrape(): DrapeMount {
  const plan = useViewerStore(state => state.siteStreetscapePlan);
  const terrainId = useViewerStore(state => state.siteContextCategories.terrain?.modelId);
  const terrain = useViewerStore(state => terrainId ? state.models.get(terrainId) : undefined);
  const receipt = useViewerStore(state => terrainId ? state.siteContextModels.get(terrainId) : undefined);

  return useCallback<DrapeMount>(renderer => {
    if (!plan?.drapeRoads || !terrain?.visible || !terrain.geometryResult || !receipt?.snapshot
      || !receipt.snapshot.sources.some(source => source.datasetId === 'ahn4-dtm-05m')
      || worldwideAnchorDeclaration(plan.modelId) !== plan.declaration
      || receipt.worldwideAnchor?.modelId !== plan.modelId || receipt.worldwideAnchor.declaration !== plan.declaration) return;
    const reference = findReferenceSpatialModel()?.placement;
    const ref = reference?.spatialReference;
    if (!reference || !ref?.horizontal || !ref.vertical || ref.vertical.id !== receipt.snapshot.frame.verticalCrs) return;

    const roads = plan.layers.find(layer => layer.kind === 'road')?.features;
    const atGrade = roads?.filter(feature => feature.grade === 'at-grade') ?? [];
    if (!atGrade.length) return;
    let expired = false;
    void resolveProjectionId(ref.horizontal.id).then(projection => {
      if (!projection || expired) return;
      const local = ([x, y]: PlanPoint): PlanPoint | null => {
        const [east, north] = proj4('EPSG:4326', projection, [x, y]);
        const point = projectedToLocalViewer(ref, [east, north, 0], totalYupOffset(reference.coordinateInfo));
        return point ? [point[0], point[2]] : null;
      };
      const lines: PlanPoint[][] = [];
      for (const { geometry } of atGrade) {
        if (geometry.type === 'Point') continue;
        const rings = geometry.type === 'LineString' ? [geometry.coordinates]
          : geometry.type === 'MultiPolygon' ? geometry.coordinates.flat() : geometry.coordinates;
        for (const ring of rings) {
          const projected = ring.map(local);
          if (projected.every(p => p !== null)) lines.push(projected);
        }
      }
      const vertices = drapeTerrainLines(terrain.geometryResult!.meshes, lines);
      if (!vertices.length) return;
      runGpuUpload('setLineOverlay:streetscape', () => {
        renderer.setLineOverlay('streetscape', anchorWorldLineVertices(vertices), { sectionClipped: true });
      });
    }).catch(error => console.warn('[site-context] Could not place at-grade road outlines:', error));

    return () => {
      expired = true;
      runGpuUpload('clearLineOverlay:streetscape', () => renderer.setLineOverlay('streetscape', null));
    };
  }, [plan, terrain, receipt]);
}
