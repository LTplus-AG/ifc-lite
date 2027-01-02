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
/** Minimum projected 2*area in px^2; skips zero-area vertical walls and sub-pixel slivers. */
const MIN_TRIANGLE_WINDING = 1e-4;
/** Flush opaque building batches at building boundaries to avoid monolithic Skia paths. */
const MAX_TRIANGLES_PER_BATCH = 256;
/** Hard cap within a single complex building so one giant mesh cannot stall Canvas2D. */
const MAX_TRIANGLES_IN_BUILDING_BATCH = 512;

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
  context.clearRect(0, 0, MAP_SIZE, MAP_SIZE);
  if (!(radius > 0) || !Number.isFinite(radius)) return;
  const scale = center / radius;
  const [eastX, , eastZ] = site.east;
  const [northX, , northZ] = site.north;
  const project = (x: number, z: number): Point => [
    center + ((x - originX) * eastX + (z - originZ) * eastZ) * scale,
    center - ((x - originX) * northX + (z - originZ) * northZ) * scale,
  ];
  let low = Infinity;
  let high = -Infinity;
  for (const height of near.heights) {
    low = Math.min(low, height);
    high = Math.max(high, height);
  }
  const cell = near.step * scale;
  const range = high - low || 1;
  for (let row = 0; row < near.size; row++) {
    const y = center - (row - halfGrid + 0.5) * cell;
    if (y + cell <= 0 || y >= MAP_SIZE) continue;
    const y0 = Math.floor(y);
    const heightPx = Math.ceil(y + cell) - y0;
    const rowOffset = row * near.size;
    for (let column = 0; column < near.size; column++) {
      const x = center + (column - halfGrid - 0.5) * cell;
      if (x + cell <= 0 || x >= MAP_SIZE) continue;
      const height = near.heights[rowOffset + column];
      context.fillStyle = elevationColor((height - low) / range);
      const x0 = Math.floor(x);
      context.fillRect(x0, y0, Math.ceil(x + cell) - x0, heightPx);
    }
  }

  const excluded = new Set(snapshot.settings.excluded);
  let batchTriangles = 0;
  const flushBuildings = () => {
    if (batchTriangles === 0) return;
    context.fill();
    context.beginPath();
    batchTriangles = 0;
  };
  context.fillStyle = BUILDING_COLOR;
  context.beginPath();
  for (const building of view.buildings) {
    if (building.duplicate || excluded.has(building.key)) continue;
    const { triangles } = building;
    for (let i = 0; i + 8 < triangles.length; i += 9) {
      const dx0 = triangles[i] - originX;
      const dz0 = triangles[i + 2] - originZ;
      const ax = center + (dx0 * eastX + dz0 * eastZ) * scale;
      const ay = center - (dx0 * northX + dz0 * northZ) * scale;

      const dx1 = triangles[i + 3] - originX;
      const dz1 = triangles[i + 5] - originZ;
      const bx = center + (dx1 * eastX + dz1 * eastZ) * scale;
      const by = center - (dx1 * northX + dz1 * northZ) * scale;

      const dx2 = triangles[i + 6] - originX;
      const dz2 = triangles[i + 8] - originZ;
      const cx = center + (dx2 * eastX + dz2 * eastZ) * scale;
      const cy = center - (dx2 * northX + dz2 * northZ) * scale;

      // Vertical walls project to zero-area line segments in 2D; skip them
      // and off-canvas triangles before building paths for Canvas2D.
      const winding = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (!(Math.abs(winding) > MIN_TRIANGLE_WINDING)) continue;
      if (
        Math.max(ax, bx, cx) < 0 || Math.min(ax, bx, cx) > MAP_SIZE ||
        Math.max(ay, by, cy) < 0 || Math.min(ay, by, cy) > MAP_SIZE
      ) continue;

      // Give overlapping projected triangles the same winding so they fill as a union.
      context.moveTo(ax, ay);
      if (winding < 0) {
        context.lineTo(cx, cy);
        context.lineTo(bx, by);
      } else {
        context.lineTo(bx, by);
        context.lineTo(cx, cy);
      }
      context.closePath();
      batchTriangles++;
      if (batchTriangles >= MAX_TRIANGLES_IN_BUILDING_BATCH) flushBuildings();
    }
    if (batchTriangles >= MAX_TRIANGLES_PER_BATCH) flushBuildings();
  }
  flushBuildings();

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
