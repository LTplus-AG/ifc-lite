/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { DrawingLine2D } from '@ifc-lite/renderer';
import type { ParseResult, AnnotationsForStorey, AnnotationText2D, AnnotationFill2D } from '@/lib/overlay-parse/symbolic-shapes';
import { toRenderTranslation, type Translation } from './translation.js';
import {
  buildRenderPointTransform,
  isIdentityRenderPlacement,
  isPureTranslationPlacement,
  type ModelRenderPlacement,
  type RenderPointTransform,
} from './render-point-transform.js';

function normalizePlacement(placement: Translation | ModelRenderPlacement): ModelRenderPlacement {
  return 'translation' in placement ? placement : { translation: placement };
}

function transformHatching(
  hatching: NonNullable<AnnotationFill2D['hatching']>,
  x0: number,
  y: number,
  z0: number,
  first: readonly [number, number, number],
  transform: RenderPointTransform,
): NonNullable<AnnotationFill2D['hatching']> {
  let { angle, angleSecondary, spacing } = hatching;
  const ca = Math.cos(angle), sa = Math.sin(angle);
  const tip = transform(x0 + ca, y, z0 + sa);
  if (tip) {
    const dx = tip[0] - first[0], dz = tip[2] - first[2];
    const dirLen = Math.hypot(dx, dz);
    if (dirLen > 1e-9) {
      angle = Math.atan2(dz, dx);
      const step = transform(x0 - sa, y, z0 + ca);
      if (step) {
        const nx = step[0] - first[0], nz = step[2] - first[2];
        const perp = Math.abs(dx * nz - dz * nx) / dirLen;
        if (perp > 1e-9) spacing *= perp;
      }
    }
  }
  if (angleSecondary !== null) {
    const tip2 = transform(x0 + Math.cos(angleSecondary), y, z0 + Math.sin(angleSecondary));
    if (tip2) {
      const dx2 = tip2[0] - first[0], dz2 = tip2[2] - first[2];
      if (Math.hypot(dx2, dz2) > 1e-9) angleSecondary = Math.atan2(dz2, dx2);
    }
  }
  return { ...hatching, angle, angleSecondary, spacing };
}

function transformFill(item: AnnotationFill2D, y: number, transform: RenderPointTransform): { fill: AnnotationFill2D; y: number } | null {
  const n = item.points.length;
  if (n < 2) return null;
  const x0 = item.points[0], z0 = item.points[1];
  const first = transform(x0, y, z0);
  if (!first) return null;
  const [ax, ay, az] = first;
  const world = new Float32Array(n);
  const local = new Float32Array(n);
  world[0] = ax;
  world[1] = az;
  for (let i = 2; i + 1 < n; i += 2) {
    const pt = transform(item.points[i], y, item.points[i + 1]);
    if (!pt) return null;
    world[i] = pt[0];
    world[i + 1] = pt[2];
    local[i] = pt[0] - ax;
    local[i + 1] = pt[2] - az;
  }
  const hatching = item.hatching ? transformHatching(item.hatching, x0, y, z0, first, transform) : undefined;
  return {
    fill: { ...item, points: world, rteLocalPoints: local, rteOrigin: [ax, ay, az], ...(hatching ? { hatching } : {}) },
    y: ay,
  };
}

function transformText(item: AnnotationText2D, y: number, transform: RenderPointTransform): { text: AnnotationText2D; y: number } | null {
  const p0 = transform(item.x, y, item.y);
  if (!p0) return null;
  let { dirX, dirY, height, lineYOffset } = item;
  const dirLen = Math.hypot(dirX, dirY);
  const ux = dirLen > 1e-9 ? dirX / dirLen : 1;
  const uz = dirLen > 1e-9 ? dirY / dirLen : 0;
  if (dirLen > 1e-9) {
    const p1 = transform(item.x + ux, y, item.y + uz);
    if (p1) {
      const dx = p1[0] - p0[0], dz = p1[2] - p0[2];
      const len = Math.hypot(dx, dz);
      if (len > 1e-9) { dirX = dx / len; dirY = dz / len; }
    }
  }
  const hasHeight = Number.isFinite(height) && height > 0;
  const hasLineYOffset = typeof lineYOffset === 'number' && Number.isFinite(lineYOffset);
  if (hasHeight || hasLineYOffset) {
    // Height axis runs perpendicular to the baseline in the plan frame (-uz, ux).
    const up = transform(item.x - uz, y, item.y + ux);
    if (up) {
      const scale = Math.hypot(up[0] - p0[0], up[2] - p0[2]);
      if (Number.isFinite(scale) && scale > 1e-9 && Math.abs(scale - 1) > 1e-9) {
        if (hasHeight) height *= scale;
        if (typeof lineYOffset === 'number' && Number.isFinite(lineYOffset)) lineYOffset *= scale;
      }
    }
  }
  const text: AnnotationText2D = { ...item, x: p0[0], y: p0[2], dirX, dirY, height };
  if (lineYOffset !== item.lineYOffset) text.lineYOffset = lineYOffset;
  return { text, y: p0[1] };
}

/** Place a cached symbolic parse into the workspace frame (federation alignment,
 * manual heading rotation, and manual translation) without mutating the shared
 * source cache. All three consumers (3D lines, 3D text/fills, 2D drawings) read
 * this same view. */
export function placedSymbols(
  source: ParseResult | undefined,
  placement: Translation | ModelRenderPlacement,
  fallbackY: number,
): ParseResult | undefined {
  if (!source) return source;
  const resolved = normalizePlacement(placement);
  if (isIdentityRenderPlacement(resolved)) return source;

  const [dx, dy, dz] = toRenderTranslation(resolved.translation);
  const transform = isPureTranslationPlacement(resolved) ? null : buildRenderPointTransform(resolved);

  const bucket = (item: AnnotationsForStorey): AnnotationsForStorey => {
    const sourceY = item.storeyElevation ?? fallbackY;
    if (!transform) {
      const line = (entry: DrawingLine2D): DrawingLine2D => ({ ...entry, line: {
        start: { x: entry.line.start.x + dx, y: entry.line.start.y + dz },
        end: { x: entry.line.end.x + dx, y: entry.line.end.y + dz },
      } });
      const text = (entry: AnnotationText2D): AnnotationText2D => ({ ...entry, x: entry.x + dx, y: entry.y + dz });
      const fill = (entry: AnnotationFill2D): AnnotationFill2D => ({ ...entry,
        // The 2D drawing consumes its historical world-space buffer, while the
        // 3D symbolic fill path consumes the exact placement anchor + original
        // local ring below. Keeping both avoids changing 2D coordinates merely
        // to fix the GPU render boundary.
        points: entry.points.map((value, index) => value + (index % 2 === 0 ? dx : dz)),
        rteLocalPoints: entry.points,
        rteOrigin: [dx, dy, dz],
      });
      return { ...item, storeyElevation: sourceY + dy,
        lines: item.lines.map(line), texts: item.texts.map(text), fills: item.fills.map(fill) };
    }

    let mappedY: number | undefined;
    const lines: DrawingLine2D[] = [];
    for (const entry of item.lines) {
      const a = transform(entry.line.start.x, sourceY, entry.line.start.y);
      const b = transform(entry.line.end.x, sourceY, entry.line.end.y);
      if (!a || !b) continue;
      if (mappedY === undefined) mappedY = a[1];
      lines.push({ ...entry, line: { start: { x: a[0], y: a[2] }, end: { x: b[0], y: b[2] } } });
    }
    const texts: AnnotationText2D[] = [];
    for (const entry of item.texts) {
      const moved = transformText(entry, sourceY, transform);
      if (!moved) continue;
      if (mappedY === undefined) mappedY = moved.y;
      texts.push(moved.text);
    }
    const fills: AnnotationFill2D[] = [];
    for (const entry of item.fills) {
      const moved = transformFill(entry, sourceY, transform);
      if (!moved) continue;
      if (mappedY === undefined) mappedY = moved.y;
      fills.push(moved.fill);
    }
    const storeyElevation = mappedY ?? transform(0, sourceY, 0)?.[1] ?? (sourceY + dy);
    return { ...item, storeyElevation, lines, texts, fills };
  };

  const buckets = (input: Map<number, AnnotationsForStorey>, lines: DrawingLine2D[], texts: AnnotationText2D[], fills: AnnotationFill2D[]) => {
    const result = new Map([...input].map(([id, value]) => [id, bucket(value)]));
    // Give loose geometry an explicit elevation so its transformed fallback is
    // used by clipping as well as rendering. The key is internal to this view.
    if (lines.length || texts.length || fills.length) {
      let key = -1; while (result.has(key)) key--;
      result.set(key, bucket({ storeyId: key, storeyElevation: fallbackY, lines, texts, fills }));
    }
    return result;
  };
  return { byStorey: buckets(source.byStorey, source.loose, source.looseTexts, source.looseFills),
    gridByStorey: buckets(source.gridByStorey, source.gridLoose, source.gridLooseTexts, source.gridLooseFills),
    loose: [], looseTexts: [], looseFills: [], gridLoose: [], gridLooseTexts: [], gridLooseFills: [] };
}
