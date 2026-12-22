/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { useTranslation } from '@/i18n';
import type { ContextView, Snapshot } from '@/lib/solar-analysis/surroundings-types';
import type { Site } from '@/lib/solar-analysis/types';

const MAP_SIZE = 512;
const BUILDING_COLOR = '#9a3412';
const ROOF_COLOR = '#0369a1';

type Point = [number, number];

function elevationColor(fraction: number) {
  return `rgb(${Math.round(222 - 152 * fraction)}, ${Math.round(239 - 118 * fraction)}, ${Math.round(207 - 129 * fraction)})`;
}

function drawMap(canvas: HTMLCanvasElement, view: ContextView, snapshot: Snapshot, site: Site, overview:boolean) {
  const context = canvas.getContext('2d');
  if (!context) return;

  const { near } = snapshot.terrain;
  const [originX, , originZ] = snapshot.settings.origin;
  const center = MAP_SIZE / 2;
  const halfGrid = Math.floor(near.size / 2);
  const radius = overview ? halfGrid * near.step : snapshot.settings.radius;
  const scale = center / radius;
  const project = (x: number, z: number): Point => [
    center + ((x - originX) * site.east[0] + (z - originZ) * site.east[2]) * scale,
    center - ((x - originX) * site.north[0] + (z - originZ) * site.north[2]) * scale,
  ];

  context.clearRect(0, 0, MAP_SIZE, MAP_SIZE);
  let low = Infinity;
  let high = -Infinity;
  for (const height of near.heights) {
    low = Math.min(low, height);
    high = Math.max(high, height);
  }
  const cell = near.step * scale;
  for (let row = 0; row < near.size; row++) {
    for (let column = 0; column < near.size; column++) {
      const height = near.heights[row * near.size + column];
      context.fillStyle = elevationColor((height - low) / (high - low || 1));
      const x = center + (column - halfGrid - 0.5) * cell;
      const y = center - (row - halfGrid + 0.5) * cell;
      context.fillRect(Math.floor(x), Math.floor(y), Math.ceil(x + cell) - Math.floor(x), Math.ceil(y + cell) - Math.floor(y));
    }
  }

  const excluded = new Set(snapshot.settings.excluded);
  context.fillStyle = BUILDING_COLOR;
  context.beginPath();
  for (const building of view.buildings) {
    if (building.duplicate || excluded.has(building.key)) continue;
    const { triangles } = building;
    for (let i = 0; i + 8 < triangles.length; i += 9) {
      const a = project(triangles[i], triangles[i + 2]);
      const b = project(triangles[i + 3], triangles[i + 5]);
      const c = project(triangles[i + 6], triangles[i + 8]);
      const winding = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      // Give overlapping projected triangles the same winding so they fill as a union.
      context.moveTo(...a);
      context.lineTo(...(winding < 0 ? c : b));
      context.lineTo(...(winding < 0 ? b : c));
      context.closePath();
    }
  }
  context.fill();

  context.fillStyle = ROOF_COLOR;
  context.strokeStyle = '#fff';
  context.lineWidth = 1.5;
  for (const roof of view.roofs) {
    if (roof.length < 6) continue;
    context.beginPath();
    context.moveTo(...project(roof[0], roof[1]));
    for (let i = 2; i + 1 < roof.length; i += 2) {
      context.lineTo(...project(roof[i], roof[i + 1]));
    }
    context.closePath();
    context.fill();
    context.stroke();
  }
}

export function ContextReviewMap({ view, snapshot, site }: { view: ContextView; snapshot: Snapshot; site: Site }) {
  const { t } = useTranslation();
  const [overview, setOverview] = useState(false);
  const canvasRef = useCallback((node:HTMLCanvasElement|null)=>{
    if (node) drawMap(node, view, snapshot, site, overview);
  }, [view, snapshot, site, overview]);

  return <figure className="space-y-1">
    <div className="flex items-center justify-between">
      <strong>{t('solarAnalysis.reviewTitle')}</strong>
      <label><Checkbox checked={overview} onCheckedChange={setOverview}/> {t('solarAnalysis.terrainRadius')}</label>
    </div>
    <div className="relative overflow-hidden rounded border bg-muted">
      {/* The map is drawn at runtime on a canvas with an accessible image name. */}
      {/* eslint-disable-next-line jsx-a11y/prefer-tag-over-role */}
      <canvas role="img" ref={canvasRef} width={MAP_SIZE} height={MAP_SIZE} className="block h-auto w-full"
        aria-label={t('solarAnalysis.reviewMap')} />
      <span className="absolute bottom-1 left-1 rounded bg-background px-1">
        ±{overview?snapshot.settings.terrainRadius:snapshot.settings.radius} {t('solarAnalysis.metreUnit')}
      </span>
      <span aria-hidden="true" className="absolute right-1 top-1 rounded bg-background px-1">↑ {t('solarAnalysis.reviewNorth')}</span>
    </div>
    <figcaption className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
      <span><span aria-hidden="true" className="mr-1 inline-block h-2 w-5 rounded-sm"
        style={{ background: `linear-gradient(to right, ${elevationColor(0)}, ${elevationColor(1)})` }} />
        {t('solarAnalysis.reviewTerrain')}</span>
      <span><span aria-hidden="true" className="mr-1 inline-block size-2 rounded-sm" style={{ background: BUILDING_COLOR }} />
        {t('solarAnalysis.reviewBuildings')}</span>
      <span><span aria-hidden="true" className="mr-1 inline-block size-2 rounded-sm" style={{ background: ROOF_COLOR }} />
        {t('solarAnalysis.reviewRoofs')}</span>
    </figcaption>
  </figure>;
}
