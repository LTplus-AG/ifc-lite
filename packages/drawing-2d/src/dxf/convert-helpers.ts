/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Unit conversion table, layer bucketing, colour/linetype/width resolution,
 * coordinate mapping, and polygon-area helpers for `dxf/convert.ts`.
 */

import type { Point2D } from '../types.js';
import { aciToCss, rgbIntToCss } from './aci-colors.js';
import { matApply, type Mat2d } from './geom.js';
import type { DxfDocument, DxfEntity, DxfLayerInfo, DxfUnderlayLayer } from './types.js';

/**
 * US Survey Foot, defined exactly as 1200/3937 m (≈ 0.3048006096012192 m).
 * This is ~2ppm larger than the international foot (0.3048 m exactly) —
 * the entire reason it is a distinct $INSUNITS code. Survey inch/yard/mile
 * below are derived from this constant, not from the international foot,
 * so that distinction isn't silently thrown away.
 */
const US_SURVEY_FOOT_METRES = 1200 / 3937;

/** $INSUNITS → metres. Unknown codes fall back to 1 with a warning. */
export const INSUNITS_TO_METRES: Record<number, number> = {
  0: 1, // unitless: assume metres (adjustable via placement scale)
  1: 0.0254, // inches
  2: 0.3048, // feet
  3: 1609.344, // miles
  4: 0.001, // millimetres
  5: 0.01, // centimetres
  6: 1, // metres
  7: 1000, // kilometres
  8: 2.54e-8, // microinches
  9: 2.54e-5, // mils
  10: 0.9144, // yards
  11: 1e-10, // angstroms
  12: 1e-9, // nanometres
  13: 1e-6, // microns
  14: 0.1, // decimetres
  15: 10, // decametres
  16: 100, // hectometres
  17: 1e9, // gigametres
  18: 1.495978707e11, // astronomical units (IAU 2012 exact definition)
  19: 9.4607304725808e15, // light years (Julian light year, exact)
  20: 3.085677581491367e16, // parsecs (IAU 2015; written at the precision f64 carries)
  21: US_SURVEY_FOOT_METRES, // US Survey Feet
  22: US_SURVEY_FOOT_METRES / 12, // US Survey Inch
  23: US_SURVEY_FOOT_METRES * 3, // US Survey Yard
  24: US_SURVEY_FOOT_METRES * 5280, // US Survey Mile
};

const CONTINUOUS_LINETYPES = new Set(['', 'CONTINUOUS', 'BYLAYER', 'BYBLOCK']);

export interface ConvertState {
  doc: DxfDocument;
  unitScale: number;
  layers: Map<string, DxfUnderlayLayer>;
  layerInfos: Map<string, DxfLayerInfo>;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  warnings: string[];
  instanceCount: number;
  instanceCapHit: boolean;
}

export interface RenderCtx {
  /** Accumulated block transform (DXF drawing units). */
  m: Mat2d;
  /** Resolved colour inherited by BYBLOCK entities (null at top level). */
  byBlockColor: string | null;
  /** INSERT's effective layer, inherited by block entities on layer "0". */
  insertLayer: string | null;
  depth: number;
  /** Block names on the current expansion stack (cycle guard). */
  stack: string[];
}

export function getBucket(state: ConvertState, layerName: string): DxfUnderlayLayer {
  let bucket = state.layers.get(layerName);
  if (!bucket) {
    const info = state.layerInfos.get(layerName);
    const color = info
      ? info.trueColor !== undefined
        ? rgbIntToCss(info.trueColor)
        : aciToCss(info.colorNumber)
      : '#000000';
    bucket = {
      name: layerName,
      color,
      visible: info ? info.visible : true,
      paths: [],
      fills: [],
      texts: [],
    };
    state.layers.set(layerName, bucket);
  }
  return bucket;
}

/** Resolve an entity's CSS colour given its layer and BYBLOCK context. */
export function resolveColor(entity: DxfEntity, layerColor: string, ctx: RenderCtx): string {
  if (entity.trueColor !== undefined) return rgbIntToCss(entity.trueColor);
  const cn = entity.colorNumber;
  if (cn === 0) return ctx.byBlockColor ?? layerColor; // BYBLOCK
  if (cn >= 1 && cn <= 255) return aciToCss(cn);
  return layerColor; // BYLAYER (256) and anything unexpected
}

export function isDashed(entity: DxfEntity, layerInfo: DxfLayerInfo | undefined): boolean {
  const lt = (entity.linetype ?? '').trim().toUpperCase();
  if (lt && lt !== 'BYLAYER') {
    return lt !== 'CONTINUOUS' && lt !== 'BYBLOCK';
  }
  const layerLt = (layerInfo?.linetype ?? '').trim().toUpperCase();
  return !CONTINUOUS_LINETYPES.has(layerLt);
}

/** Map a DXF-space point through the block chain into world metres. */
export function toWorld(state: ConvertState, ctx: RenderCtx, x: number, y: number): Point2D {
  const p = matApply(ctx.m, x, y);
  const wx = p.x * state.unitScale;
  const wy = p.y * state.unitScale;
  if (wx < state.bounds.minX) state.bounds.minX = wx;
  if (wx > state.bounds.maxX) state.bounds.maxX = wx;
  if (wy < state.bounds.minY) state.bounds.minY = wy;
  if (wy > state.bounds.maxY) state.bounds.maxY = wy;
  return { x: wx, y: wy };
}

/** Lineweight in mm: entity group 370, else the layer default. */
export function resolveWidthMm(entity: DxfEntity, layerInfo: DxfLayerInfo | undefined): number | undefined {
  return entity.lineweightMm ?? layerInfo?.lineweightMm;
}

export function ringArea(ring: Point2D[]): number {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    area += a.x * b.y - b.x * a.y;
  }
  return area / 2;
}
