/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Convert a parsed DXF document into a reference underlay (issue #1782):
 * tessellate entities, expand INSERT/DIMENSION blocks, resolve ACI/true
 * colours per layer, and scale $INSUNITS to metres. Output is in WORLD
 * plan coordinates (metres, +Y = north; DXF and IFC are both Z-up).
 * Consumers map world → drawing space themselves — for a plan view that
 * is `(x - shiftX, -(y - shiftY))` with the render-frame origin shift.
 */

import type { Polygon2D, Bounds2D } from '../types.js';
import {
  expandBulgedVertices,
  matMultiply,
  matTRS,
  matTranslate,
  sampleArc,
  sampleCircle,
  sampleEllipse,
  tessellateSpline,
  MAT_IDENTITY,
} from './geom.js';
import type {
  DxfDocument,
  DxfEntity,
  DxfUnderlay,
  DxfUnderlayLayer,
  DxfUnderlayText,
} from './types.js';
import {
  INSUNITS_TO_METRES,
  getBucket,
  resolveColor,
  isDashed,
  toWorld,
  resolveWidthMm,
  ringArea,
  type ConvertState,
  type RenderCtx,
} from './convert-helpers.js';

/** Recursion guard for nested INSERTs. */
const MAX_BLOCK_DEPTH = 8;
/** Total block-instance expansion cap against pathological grids/nesting. */
const MAX_BLOCK_INSTANCES = 100_000;

export interface DxfConvertOptions {
  /**
   * Override the unit conversion (drawing units → metres). When set, the
   * file's $INSUNITS is ignored. Used by `importDxf`'s unitless-mm
   * heuristic and available for callers that know the drawing's units.
   */
  metersPerUnit?: number;
}

/**
 * Convert a parsed DXF document to a reference underlay.
 * `name` labels the underlay (typically the file name).
 */
export function convertDxfToUnderlay(doc: DxfDocument, name = 'DXF', options: DxfConvertOptions = {}): DxfUnderlay {
  const warnings = [...doc.warnings];
  let unitScale: number;
  if (options.metersPerUnit !== undefined && options.metersPerUnit > 0) {
    unitScale = options.metersPerUnit;
  } else {
    const fromHeader = INSUNITS_TO_METRES[doc.insunits];
    if (fromHeader === undefined) {
      warnings.push(`Unknown $INSUNITS value ${doc.insunits}; drawing units treated as metres.`);
      unitScale = 1;
    } else {
      unitScale = fromHeader;
    }
    if (doc.insunits === 0) {
      warnings.push('DXF has no $INSUNITS; drawing units treated as metres (adjust with the underlay scale).');
    }
  }

  const state: ConvertState = {
    doc,
    unitScale,
    layers: new Map(),
    layerInfos: doc.layers,
    bounds: { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
    warnings,
    instanceCount: 0,
    instanceCapHit: false,
  };

  const ctx: RenderCtx = {
    m: MAT_IDENTITY,
    byBlockColor: null,
    insertLayer: null,
    depth: 0,
    stack: [],
  };
  emitEntities(doc.entities, ctx, state);

  const bounds: Bounds2D = Number.isFinite(state.bounds.minX)
    ? {
        min: { x: state.bounds.minX, y: state.bounds.minY },
        max: { x: state.bounds.maxX, y: state.bounds.maxY },
      }
    : { min: { x: 0, y: 0 }, max: { x: 0, y: 0 } };

  // Stable layer order: DXF table order first, then referenced-only layers.
  const ordered: DxfUnderlayLayer[] = [];
  for (const layerName of doc.layers.keys()) {
    const bucket = state.layers.get(layerName);
    if (bucket) ordered.push(bucket);
  }
  for (const [layerName, bucket] of state.layers) {
    if (!doc.layers.has(layerName)) ordered.push(bucket);
  }

  return {
    name,
    layers: ordered.filter((l) => l.paths.length > 0 || l.fills.length > 0 || l.texts.length > 0),
    bounds,
    unitScale,
    skipped: { ...doc.skipped },
    warnings: state.warnings,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// EMISSION
// ═══════════════════════════════════════════════════════════════════════════

function emitEntities(entities: DxfEntity[], ctx: RenderCtx, state: ConvertState): void {
  for (const entity of entities) {
    if (entity.invisible) continue;

    const effLayerName = entity.layer === '0' && ctx.insertLayer ? ctx.insertLayer : entity.layer;
    const bucket = getBucket(state, effLayerName);
    const layerInfo = state.layerInfos.get(effLayerName);
    const color = resolveColor(entity, bucket.color, ctx);
    const colorOverride = color !== bucket.color ? color : undefined;
    const mirror = entity.extrusionZ < 0 ? -1 : 1;
    const dashed = isDashed(entity, layerInfo) || undefined;
    const widthMm = resolveWidthMm(entity, layerInfo);

    const pushPath = (pts: Array<{ x: number; y: number }>, closed: boolean): void => {
      if (pts.length < 2) return;
      bucket.paths.push({
        points: pts.map((p) => toWorld(state, ctx, p.x * mirror, p.y)),
        closed,
        color: colorOverride,
        dashed,
        widthMm,
      });
    };

    switch (entity.kind) {
      case 'line':
        // LINE coordinates are WCS; the OCS mirror does not apply.
        bucket.paths.push({
          points: [toWorld(state, ctx, entity.x1, entity.y1), toWorld(state, ctx, entity.x2, entity.y2)],
          closed: false,
          color: colorOverride,
          dashed,
          widthMm,
        });
        break;

      case 'polyline':
        pushPath(expandBulgedVertices(entity.vertices, entity.closed), entity.closed);
        break;

      case 'spline':
        pushPath(
          tessellateSpline(entity.degree, entity.knots, entity.controlPoints, entity.fitPoints),
          entity.closed,
        );
        break;

      case 'circle':
        pushPath(sampleCircle(entity.cx, entity.cy, entity.r), true);
        break;

      case 'arc': {
        // Mirrored OCS also mirrors angles: θ → 180° − θ.
        const start = mirror < 0 ? 180 - entity.endDeg : entity.startDeg;
        const end = mirror < 0 ? 180 - entity.startDeg : entity.endDeg;
        const pts = sampleArc(entity.cx * mirror, entity.cy, entity.r, start, end);
        if (pts.length >= 2) {
          bucket.paths.push({
            points: pts.map((p) => toWorld(state, ctx, p.x, p.y)),
            closed: false,
            color: colorOverride,
            dashed,
            widthMm,
          });
        }
        break;
      }

      case 'solid': {
        const ring = entity.corners.map((p) => toWorld(state, ctx, p.x * mirror, p.y));
        if (ring.length >= 3) {
          bucket.fills.push({ polygon: { outer: ring, holes: [] }, color: colorOverride, pattern: false });
        }
        break;
      }

      case 'ellipse':
        pushPath(
          sampleEllipse(
            entity.cx,
            entity.cy,
            entity.majorX,
            entity.majorY,
            entity.ratio,
            entity.startParam,
            entity.endParam,
          ),
          Math.abs(entity.endParam - entity.startParam) >= Math.PI * 2 - 1e-9,
        );
        break;

      case 'hatch': {
        if (entity.paths.length === 0) break;
        const rings = entity.paths
          .map((path) => expandBulgedVertices(path.vertices, true).map((p) => toWorld(state, ctx, p.x * mirror, p.y)))
          .filter((ring) => ring.length >= 3);
        if (rings.length === 0) break;
        // Largest ring is the outer boundary; the rest render as holes.
        let outerIdx = 0;
        let outerArea = -1;
        rings.forEach((ring, idx) => {
          const area = Math.abs(ringArea(ring));
          if (area > outerArea) {
            outerArea = area;
            outerIdx = idx;
          }
        });
        const polygon: Polygon2D = {
          outer: rings[outerIdx],
          holes: rings.filter((_, idx) => idx !== outerIdx),
        };
        bucket.fills.push({ polygon, color: colorOverride, pattern: !entity.solid });
        break;
      }

      case 'text': {
        if (!entity.text.trim()) break;
        const anchor = toWorld(state, ctx, entity.x * mirror, entity.y);
        const rad = (entity.rotationDeg * Math.PI) / 180;
        const tip = toWorld(state, ctx, (entity.x + Math.cos(rad)) * mirror, entity.y + Math.sin(rad));
        // The fit/aligned end point belongs to the extent (unit heuristic, centring).
        if (entity.fitWidth) toWorld(state, ctx, (entity.x + Math.cos(rad) * entity.fitWidth) * mirror, entity.y + Math.sin(rad) * entity.fitWidth);
        const len = Math.hypot(tip.x - anchor.x, tip.y - anchor.y);
        const [dirX, dirY] = len > 1e-12 ? [(tip.x - anchor.x) / len, (tip.y - anchor.y) / len] : [1, 0];
        const scaleEstimate = Math.sqrt(Math.abs(ctx.m[0] * ctx.m[3] - ctx.m[1] * ctx.m[2])), keepsAspect = Math.abs(len / state.unitScale - scaleEstimate) <= 1e-9 * Math.max(1, scaleEstimate);
        const text: DxfUnderlayText = {
          position: anchor,
          text: entity.text,
          height: entity.height * (keepsAspect || len <= 1e-12 ? scaleEstimate : scaleEstimate ** 2 / (len / state.unitScale)) * state.unitScale, // glyph height: area / baseline scale
          dirX,
          dirY,
          align: entity.hAlign,
          valign: entity.vAlign,
          lineSpacingFactor: entity.lineSpacingFactor, widthScale: keepsAspect || scaleEstimate <= 0 ? entity.widthScale : (entity.widthScale ?? 1) * (len / state.unitScale) ** 2 / scaleEstimate ** 2, fitWidth: entity.fitWidth && entity.fitWidth * len, fitUniform: entity.fitUniform && keepsAspect, // non-uniform INSERT: fit horizontally; world length of the baseline span (exact under non-uniform scale)
          color: colorOverride,
        };
        bucket.texts.push(text);
        break;
      }

      case 'insert':
        emitInsert(entity, ctx, state, effLayerName, color);
        break;

      case 'dimension': {
        const block = entity.blockName ? state.doc.blocks.get(entity.blockName) : undefined;
        if (!block) {
          state.doc.skipped['DIMENSION'] = (state.doc.skipped['DIMENSION'] ?? 0) + 1;
          break;
        }
        if (ctx.depth >= MAX_BLOCK_DEPTH || ctx.stack.includes(block.name)) break;
        // Dimension block geometry is already in the dimension's WCS.
        emitEntities(block.entities, {
          m: ctx.m,
          byBlockColor: color,
          insertLayer: effLayerName,
          depth: ctx.depth + 1,
          stack: [...ctx.stack, block.name],
        }, state);
        break;
      }
    }
  }
}

function emitInsert(
  entity: Extract<DxfEntity, { kind: 'insert' }>,
  ctx: RenderCtx,
  state: ConvertState,
  effLayerName: string,
  resolvedColor: string,
): void {
  const block = state.doc.blocks.get(entity.blockName);
  if (!block) {
    state.warnings.push(`INSERT references missing block "${entity.blockName}".`);
    return;
  }
  if (ctx.depth >= MAX_BLOCK_DEPTH) {
    state.warnings.push(`Block nesting deeper than ${MAX_BLOCK_DEPTH} levels; "${entity.blockName}" truncated.`);
    return;
  }
  if (ctx.stack.includes(entity.blockName)) {
    state.warnings.push(`Recursive block reference "${entity.blockName}" skipped.`);
    return;
  }

  const mirror = entity.extrusionZ < 0 ? -1 : 1;
  const cols = Math.min(entity.columnCount, 1024);
  const rows = Math.min(entity.rowCount, 1024);

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      if (state.instanceCount >= MAX_BLOCK_INSTANCES) {
        if (!state.instanceCapHit) {
          state.instanceCapHit = true;
          state.warnings.push(`Block instance limit (${MAX_BLOCK_INSTANCES}) reached; remaining inserts ignored.`);
        }
        return;
      }
      state.instanceCount++;

      // insert translation ∘ rotation ∘ scale ∘ grid offset ∘ base-point shift
      let local = matTRS(
        entity.x * mirror,
        entity.y,
        mirror < 0 ? -entity.rotationDeg : entity.rotationDeg,
        entity.scaleX * mirror,
        entity.scaleY,
      );
      if (col !== 0 || row !== 0) {
        local = matMultiply(local, matTranslate(col * entity.columnSpacing, row * entity.rowSpacing));
      }
      local = matMultiply(local, matTranslate(-block.baseX, -block.baseY));

      emitEntities(block.entities, {
        m: matMultiply(ctx.m, local),
        byBlockColor: resolvedColor,
        insertLayer: effLayerName,
        depth: ctx.depth + 1,
        stack: [...ctx.stack, entity.blockName],
      }, state);
    }
  }
}
