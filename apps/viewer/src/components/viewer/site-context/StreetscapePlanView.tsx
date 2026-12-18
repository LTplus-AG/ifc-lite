/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useCallback, useState } from 'react';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import type { OwnedStreetscapePlan, PlanKind, PlanPoint } from '@/lib/site-context/streetscape-plan';

const COLORS: Record<PlanKind, string> = {
  water: '#1978aa', vegetation: '#5d8c5a', road: '#9a5c28',
  bridge: '#843d88', building: '#373e58', tree: '#206445',
};
const SIZE = 512;

export function StreetscapePlanView({ plan }: { plan: OwnedStreetscapePlan }) {
  const { t } = useTranslation();
  const [hidden, setHidden] = useState<ReadonlySet<PlanKind>>(new Set());
  const drawPlan = useCallback((canvas: HTMLCanvasElement | null) => {
    const ctx = canvas?.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#f4f1e9';
    ctx.fillRect(0, 0, SIZE, SIZE);
    const [west, south, east, north] = plan.bounds;
    const map = ([x, y]: PlanPoint): [number, number] => [
      SIZE * (x - west) / (east - west), SIZE * (north - y) / (north - south),
    ];
    let remaining = 150_000;
    for (const kind of Object.keys(COLORS) as PlanKind[]) {
      if (hidden.has(kind)) continue;
      const compound = new Path2D();
      const addLine = (points: PlanPoint[], close: boolean) => {
        if (!points.length || points.length > remaining) return;
        remaining -= points.length;
        compound.moveTo(...map(points[0]));
        for (let i = 1; i < points.length; i++) compound.lineTo(...map(points[i]));
        if (close) compound.closePath();
      };
      for (const layer of plan.layers.filter(layer => layer.kind === kind)) {
        for (const { geometry } of layer.features) {
          if (geometry.type === 'Point' && remaining > 0) {
            remaining--;
            const [x, y] = map(geometry.coordinates);
            compound.moveTo(x + 3, y);
            compound.arc(x, y, 3, 0, 2 * Math.PI);
          } else if (geometry.type === 'LineString') addLine(geometry.coordinates, false);
          else if (geometry.type === 'MultiLineString' || geometry.type === 'Polygon') {
            for (const line of geometry.coordinates) addLine(line, geometry.type === 'Polygon');
          } else if (geometry.type === 'MultiPolygon') {
            for (const polygon of geometry.coordinates) for (const ring of polygon) addLine(ring, true);
          }
        }
      }
      ctx.strokeStyle = COLORS[kind];
      ctx.fillStyle = COLORS[kind];
      if (kind === 'tree' || kind === 'water' || kind === 'vegetation') {
        ctx.globalAlpha = kind === 'tree' ? 0.9 : 0.3;
        ctx.fill(compound, 'evenodd');
        ctx.globalAlpha = 1;
      }
      ctx.lineWidth = kind === 'bridge' ? 3 : 1.6;
      ctx.stroke(compound);
    }
    ctx.fillStyle = '#9e2135';
    ctx.fillRect(SIZE / 2 - 7, SIZE / 2 - 1, 14, 2);
    ctx.fillRect(SIZE / 2 - 1, SIZE / 2 - 7, 2, 14);
  }, [hidden, plan]);

  return (
    <details open className="space-y-1">
      <summary className="text-xs">{t('siteContext.plan.summary', { width: plan.radius * 2 })}</summary>
      <canvas ref={drawPlan} width={SIZE} height={SIZE} aria-label={t('siteContext.plan.aria')}
        className="block w-full max-w-80 rounded border">{t('siteContext.plan.aria')}</canvas>
      <p className="text-2xs text-muted-foreground">{t('siteContext.plan.description')}</p>
      {plan.layers.some(layer => layer.kind === 'road' && layer.features.some(feature => feature.grade === 'at-grade')) && (
        <label className="flex items-center gap-1.5 text-2xs">
          <input type="checkbox" checked={Boolean(plan.drapeRoads)} onChange={event => {
            if (useViewerStore.getState().siteStreetscapePlan === plan) {
              useViewerStore.setState({ siteStreetscapePlan: { ...plan, drapeRoads: event.currentTarget.checked } });
            }
          }} />
          {t('siteContext.plan.drape')}
        </label>
      )}
      {plan.layers.map(layer => (
        <div key={layer.kind} className="min-w-0 break-words text-2xs">
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={layer.features.length > 0 && !hidden.has(layer.kind)} disabled={!layer.features.length}
              onChange={event => {
                const next = new Set(hidden);
                if (event.currentTarget.checked) next.delete(layer.kind);
                else next.add(layer.kind);
                setHidden(next);
              }} />
            <span className="size-2 rounded-full" style={{ backgroundColor: COLORS[layer.kind] }} />
            {t(layer.status === 'partial' ? 'siteContext.plan.partial' : layer.status === 'unknown' ? 'siteContext.plan.unavailable' : 'siteContext.plan.label',
              { layer: t(`siteContext.plan.${layer.kind}`), count: layer.features.length })}
            {layer.limit && <span>· {t('siteContext.section.radius')} {t('siteContext.section.radiusValue', { radius: layer.limit.radius })}</span>}
          </label>
          {layer.reasons.length > 0 && <details className="ml-4 text-muted-foreground">
            <summary>{t('siteContext.plan.coverage')}</summary>
            {[...new Set(layer.reasons)].slice(0, 10).map(reason => <p key={reason}>{reason}</p>)}
          </details>}
          {layer.attribution.map(item => <p key={item.datasetId} className="ml-4 text-muted-foreground">
            {item.text} · <a href={item.termsUrl} target="_blank" rel="noreferrer noopener" className="underline">{item.licence}</a>
          </p>)}
        </div>
      ))}
    </details>
  );
}
