/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Fragment, useCallback, useState } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { useTranslation } from '@/i18n';
import type { OwnedStreetscapePlan, PlanKind, PlanPoint, StreetscapeFeature } from '@/lib/site-context/streetscape-plan';
import { PAPER_FILL, PLAN_AREA_FILL, PLAN_INK, SITE_MARK_FILL } from '@/lib/site-context/streetscape-plan-colors';
import { IssueList } from './IssueList';
import { StreetscapeCredit, StreetscapeReach } from './StreetscapeCredit';

const SIZE = 512;
const SWATCH = 16;

type ToCanvas = (point: PlanPoint) => [number, number];

/** What to fill and what to outline. Filling a line would close it into an area. */
function shape({ geometry, outline }: StreetscapeFeature, map: ToCanvas): { areas: Path2D[]; lines: Path2D[] } {
  const draw = (lines: PlanPoint[][], closed: boolean) => {
    const path = new Path2D();
    for (const line of lines) {
      line.forEach((point, i) => i ? path.lineTo(...map(point)) : path.moveTo(...map(point)));
      if (closed) path.closePath();
    }
    return path;
  };
  const filled = (areas: Path2D[]) => ({ areas, lines: outline ? [draw(outline, false)] : areas });
  switch (geometry.type) {
    case 'Point': {
      const path = new Path2D();
      path.arc(...map(geometry.coordinates), 3, 0, 2 * Math.PI);
      return filled([path]);
    }
    case 'LineString': return { areas: [], lines: [draw([geometry.coordinates], false)] };
    case 'MultiLineString': return { areas: [], lines: [draw(geometry.coordinates, false)] };
    case 'Polygon': return filled([draw(geometry.coordinates, true)]);
    case 'MultiPolygon': return filled(geometry.coordinates.map(rings => draw(rings, true)));
  }
}

/** Painted like the plan, so the legend always shows the map's own ink. */
function LegendSwatch({ kind }: { kind: PlanKind }) {
  const paint = useCallback((canvas: HTMLCanvasElement | null) => {
    const ctx = canvas?.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = PLAN_INK[kind];
    ctx.fillRect(0, 0, SWATCH, SWATCH);
  }, [kind]);
  return <canvas ref={paint} width={SWATCH} height={SWATCH} aria-hidden="true" className="size-2 shrink-0 rounded-full" />;
}

export function StreetscapePlanView({ plan }: { plan: OwnedStreetscapePlan }) {
  const { t } = useTranslation();
  const [hidden, setHidden] = useState<ReadonlySet<PlanKind>>(new Set());
  const drawPlan = useCallback((canvas: HTMLCanvasElement | null) => {
    const ctx = canvas?.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = PAPER_FILL;
    ctx.fillRect(0, 0, SIZE, SIZE);
    const [west, south, east, north] = plan.bounds;
    const map: ToCanvas = ([x, y]) => [
      SIZE * (x - west) / (east - west), SIZE * (north - y) / (north - south),
    ];
    for (const kind of Object.keys(PLAN_INK) as PlanKind[]) {
      if (hidden.has(kind)) continue;
      const shapes = plan.layers.filter(layer => layer.kind === kind).flatMap(layer => layer.features).map(feature => shape(feature, map));
      const fill = PLAN_AREA_FILL[kind];
      if (fill) {
        ctx.fillStyle = fill;
        // Each area by itself: the even-odd rule is for its own holes, and would empty a wood inside a park.
        for (const { areas } of shapes) for (const area of areas) ctx.fill(area, 'evenodd');
      }
      ctx.strokeStyle = PLAN_INK[kind];
      ctx.lineWidth = kind === 'bridge' ? 3 : 1.6;
      if (kind === 'rail') ctx.setLineDash([7, 4]);
      for (const { lines } of shapes) for (const path of lines) ctx.stroke(path);
      if (kind === 'rail') ctx.setLineDash([]);
    }
    ctx.fillStyle = SITE_MARK_FILL;
    ctx.fillRect(SIZE / 2 - 7, SIZE / 2 - 1, 14, 2);
    ctx.fillRect(SIZE / 2 - 1, SIZE / 2 - 7, 2, 14);
  }, [hidden, plan]);

  return (
    <details open className="space-y-1">
      <summary className="text-xs">{t('siteContext.plan.summary', { width: plan.radius * 2 })}</summary>
      <canvas ref={drawPlan} width={SIZE} height={SIZE} aria-label={t('siteContext.plan.aria')}
        className="block w-full max-w-80 rounded border">{t('siteContext.plan.aria')}</canvas>
      <p className="text-2xs text-muted-foreground">{t('siteContext.plan.description')}</p>
      {plan.layers.map(layer => (
        <div key={layer.kind} className="min-w-0 break-words text-2xs">
          <Checkbox
            checked={layer.features.length > 0 && !hidden.has(layer.kind)} disabled={!layer.features.length}
            onCheckedChange={checked => {
              const next = new Set(hidden);
              if (checked) next.delete(layer.kind);
              else next.add(layer.kind);
              setHidden(next);
            }}
            label={<span className="flex items-center gap-1.5">
              <LegendSwatch kind={layer.kind} />
              <span className="min-w-0">
                {plan.swissArea && layer.kind === 'tree' && !layer.features.length
                  ? t('siteContext.plan.treeCoverageUnknown')
                  : t(layer.status === 'partial' ? 'siteContext.plan.partial' : layer.status === 'unknown' ? 'siteContext.plan.unavailable' : 'siteContext.plan.label',
                    { layer: t(`siteContext.plan.${layer.kind}`), count: layer.features.length })}
                {layer.limitedRadius !== undefined && <>{' '}<StreetscapeReach radius={layer.limitedRadius} /></>}
              </span>
            </span>}
          />
          <div className="ml-4"><IssueList summary={t('siteContext.plan.coverage')} messages={layer.reasons} /></div>
          {layer.attribution.length > 0 && <p className="ml-4 text-muted-foreground">
            {layer.attribution.map((credit, index) => (
              <Fragment key={credit.datasetId}>{index > 0 && ' · '}<StreetscapeCredit credit={credit} /></Fragment>
            ))}
          </p>}
        </div>
      ))}
    </details>
  );
}
