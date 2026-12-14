/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-entity DXF group-code parsers for `dxf/parser.ts`: CIRCLE, ARC,
 * ELLIPSE, SPLINE, SOLID, INSERT, DIMENSION, and HATCH.
 */

import { sampleArc, sampleEllipse } from './geom.js';
import { int, num, parseCommon } from './parser-util.js';
import type {
  DxfArcEntity,
  DxfCircleEntity,
  DxfDimensionEntity,
  DxfDocument,
  DxfEllipseEntity,
  DxfHatchEntity,
  DxfHatchPath,
  DxfInsertEntity,
  DxfPair,
  DxfSolidEntity,
  DxfSplineEntity,
} from './types.js';

export function parseCircle(body: DxfPair[]): DxfCircleEntity {
  const e: DxfCircleEntity = { ...parseCommon(body), kind: 'circle', cx: 0, cy: 0, r: 0 };
  for (const { code, value } of body) {
    if (code === 10) e.cx = num(value);
    else if (code === 20) e.cy = num(value);
    else if (code === 40) e.r = num(value);
  }
  return e;
}

export function parseArc(body: DxfPair[]): DxfArcEntity {
  const e: DxfArcEntity = { ...parseCommon(body), kind: 'arc', cx: 0, cy: 0, r: 0, startDeg: 0, endDeg: 360 };
  for (const { code, value } of body) {
    if (code === 10) e.cx = num(value);
    else if (code === 20) e.cy = num(value);
    else if (code === 40) e.r = num(value);
    else if (code === 50) e.startDeg = num(value);
    else if (code === 51) e.endDeg = num(value);
  }
  return e;
}

export function parseEllipse(body: DxfPair[]): DxfEllipseEntity {
  const e: DxfEllipseEntity = {
    ...parseCommon(body),
    kind: 'ellipse',
    cx: 0,
    cy: 0,
    majorX: 1,
    majorY: 0,
    ratio: 1,
    startParam: 0,
    endParam: Math.PI * 2,
  };
  for (const { code, value } of body) {
    if (code === 10) e.cx = num(value);
    else if (code === 20) e.cy = num(value);
    else if (code === 11) e.majorX = num(value);
    else if (code === 21) e.majorY = num(value);
    else if (code === 40) e.ratio = num(value);
    else if (code === 41) e.startParam = num(value);
    else if (code === 42) e.endParam = num(value);
  }
  return e;
}

export function parseSpline(body: DxfPair[], doc: DxfDocument): DxfSplineEntity {
  const e: DxfSplineEntity = {
    ...parseCommon(body),
    kind: 'spline',
    degree: 3,
    closed: false,
    knots: [],
    controlPoints: [],
    fitPoints: [],
  };
  const weights: number[] = [];
  let flags = 0;
  let currentCtrl: { x: number; y: number } | null = null;
  let currentFit: { x: number; y: number } | null = null;
  for (const { code, value } of body) {
    switch (code) {
      case 70:
        flags = int(value);
        e.closed = (flags & 1) !== 0;
        break;
      case 71:
        e.degree = Math.max(1, int(value));
        break;
      case 40:
        e.knots.push(num(value));
        break;
      case 41:
        weights.push(num(value));
        break;
      case 10:
        currentCtrl = { x: num(value), y: 0 };
        e.controlPoints.push(currentCtrl);
        break;
      case 20:
        if (currentCtrl) currentCtrl.y = num(value);
        break;
      case 11:
        currentFit = { x: num(value), y: 0 };
        e.fitPoints.push(currentFit);
        break;
      case 21:
        if (currentFit) currentFit.y = num(value);
        break;
    }
  }
  // The tessellator evaluates a non-rational clamped B-spline. Rational
  // splines with non-uniform weights and periodic splines deviate from
  // that; surface a warning instead of failing (periodic knot vectors
  // also fail the clamped-knot check and fall back to the control
  // polygon). Fit points, when present, are exact either way.
  if (e.fitPoints.length < 2) {
    const nonUniform = weights.some((w) => Math.abs(w - weights[0]) > 1e-9);
    if (nonUniform) {
      doc.warnings.push('Rational SPLINE with non-uniform weights approximated as non-rational.');
    }
    if ((flags & 2) !== 0) {
      doc.warnings.push('Periodic SPLINE approximated by its control polygon.');
    }
  }
  return e;
}

export function parseSolid(body: DxfPair[]): DxfSolidEntity {
  // DXF stores SOLID corners in Z-order: draw order is 1, 2, 4, 3.
  const c = [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ];
  let has4 = false;
  for (const { code, value } of body) {
    switch (code) {
      case 10: c[0].x = num(value); break;
      case 20: c[0].y = num(value); break;
      case 11: c[1].x = num(value); break;
      case 21: c[1].y = num(value); break;
      case 12: c[3].x = num(value); break;
      case 22: c[3].y = num(value); break;
      case 13: c[2].x = num(value); has4 = true; break;
      case 23: c[2].y = num(value); has4 = true; break;
    }
  }
  const corners = has4 && (c[2].x !== c[3].x || c[2].y !== c[3].y)
    ? [c[0], c[1], c[2], c[3]]
    : [c[0], c[1], c[3]];
  return { ...parseCommon(body), kind: 'solid', corners };
}

export function parseInsert(body: DxfPair[]): DxfInsertEntity {
  const e: DxfInsertEntity = {
    ...parseCommon(body),
    kind: 'insert',
    blockName: '',
    x: 0,
    y: 0,
    scaleX: 1,
    scaleY: 1,
    rotationDeg: 0,
    columnCount: 1,
    rowCount: 1,
    columnSpacing: 0,
    rowSpacing: 0,
  };
  for (const { code, value } of body) {
    switch (code) {
      case 2:
        e.blockName = value.trim();
        break;
      case 10:
        e.x = num(value);
        break;
      case 20:
        e.y = num(value);
        break;
      case 41:
        e.scaleX = num(value) || 1;
        break;
      case 42:
        e.scaleY = num(value) || 1;
        break;
      case 50:
        e.rotationDeg = num(value);
        break;
      case 70:
        e.columnCount = Math.max(1, int(value));
        break;
      case 71:
        e.rowCount = Math.max(1, int(value));
        break;
      case 44:
        e.columnSpacing = num(value);
        break;
      case 45:
        e.rowSpacing = num(value);
        break;
    }
  }
  return e;
}

export function parseDimension(body: DxfPair[]): DxfDimensionEntity {
  const e: DxfDimensionEntity = { ...parseCommon(body), kind: 'dimension', blockName: '' };
  for (const { code, value } of body) {
    if (code === 2) e.blockName = value.trim();
  }
  return e;
}

/**
 * HATCH boundary parsing. The group codes inside a HATCH are positional:
 * 91 = number of boundary paths, then per path 92 (type flags) followed by
 * either a polyline vertex list (flag bit 1) or a typed edge list. Codes 72
 * and 73 change meaning depending on position, so this parser walks the body
 * sequentially with a cursor.
 */
export function parseHatch(body: DxfPair[], doc: DxfDocument): DxfHatchEntity {
  const e: DxfHatchEntity = { ...parseCommon(body), kind: 'hatch', solid: false, paths: [] };
  let j = 0;

  const peek = (): DxfPair | undefined => body[j];
  const take = (): DxfPair => body[j++];
  const takeIf = (code: number): number | null => {
    const p = body[j];
    if (p && p.code === code) {
      j++;
      return num(p.value);
    }
    return null;
  };

  // Scan up to the first boundary path for the solid flag.
  while (j < body.length && body[j].code !== 92) {
    const p = take();
    if (p.code === 70) e.solid = int(p.value) === 1;
  }

  while (j < body.length) {
    const p = peek();
    if (!p) break;
    if (p.code !== 92) {
      j++;
      continue;
    }
    const flags = int(take().value);
    const isPolyline = (flags & 2) !== 0;
    const path: DxfHatchPath = { vertices: [] };

    if (isPolyline) {
      takeIf(72); // has-bulge flag
      takeIf(73); // is-closed flag (paths are treated as closed regions anyway)
      takeIf(93); // vertex count (we read by codes, not count)
      while (j < body.length) {
        const x = takeIf(10);
        if (x === null) break;
        const y = takeIf(20) ?? 0;
        const bulge = takeIf(42) ?? 0;
        path.vertices.push({ x, y, bulge });
      }
    } else {
      const edgeCount = takeIf(93) ?? 0;
      for (let k = 0; k < edgeCount && j < body.length; k++) {
        const edgeType = takeIf(72);
        if (edgeType === null) break;
        if (edgeType === 1) {
          const x1 = takeIf(10) ?? 0;
          const y1 = takeIf(20) ?? 0;
          const x2 = takeIf(11) ?? 0;
          const y2 = takeIf(21) ?? 0;
          if (path.vertices.length === 0) path.vertices.push({ x: x1, y: y1, bulge: 0 });
          path.vertices.push({ x: x2, y: y2, bulge: 0 });
        } else if (edgeType === 2) {
          const cx = takeIf(10) ?? 0;
          const cy = takeIf(20) ?? 0;
          const r = takeIf(40) ?? 0;
          let start = takeIf(50) ?? 0;
          let end = takeIf(51) ?? 360;
          const ccw = (takeIf(73) ?? 1) !== 0;
          if (!ccw) {
            // Clockwise edges store angles measured clockwise; negate and
            // swap to recover the true geometry (ezdxf's convention).
            const s = start;
            start = -end;
            end = -s;
          }
          const pts = sampleArc(cx, cy, r, start, end);
          const startIdx = path.vertices.length > 0 ? 1 : 0;
          for (let m = startIdx; m < pts.length; m++) {
            path.vertices.push({ x: pts[m].x, y: pts[m].y, bulge: 0 });
          }
        } else if (edgeType === 3) {
          const cx = takeIf(10) ?? 0;
          const cy = takeIf(20) ?? 0;
          const mx = takeIf(11) ?? 1;
          const my = takeIf(21) ?? 0;
          const ratio = takeIf(40) ?? 1;
          let startDeg = takeIf(50) ?? 0;
          let endDeg = takeIf(51) ?? 360;
          const ccw = (takeIf(73) ?? 1) !== 0;
          if (!ccw) {
            // Clockwise edges mirror the parameter sweep, same as arc edges.
            const s = startDeg;
            startDeg = -endDeg;
            endDeg = -s;
          }
          const pts = sampleEllipse(
            cx,
            cy,
            mx,
            my,
            ratio,
            (startDeg * Math.PI) / 180,
            (endDeg * Math.PI) / 180,
          );
          const startIdx = path.vertices.length > 0 ? 1 : 0;
          for (let m = startIdx; m < pts.length; m++) {
            path.vertices.push({ x: pts[m].x, y: pts[m].y, bulge: 0 });
          }
        } else {
          // Spline edge (4): approximate by its control/fit points.
          doc.warnings.push('HATCH spline edge approximated by its control points.');
          takeIf(94); // degree
          takeIf(73); // rational
          takeIf(74); // periodic
          const knotCount = takeIf(95) ?? 0;
          const ctrlCount = takeIf(96) ?? 0;
          for (let m = 0; m < knotCount; m++) takeIf(40);
          for (let m = 0; m < ctrlCount; m++) {
            const x = takeIf(10);
            if (x === null) break;
            const y = takeIf(20) ?? 0;
            takeIf(42); // weight
            path.vertices.push({ x, y, bulge: 0 });
          }
          const fitCount = takeIf(97) ?? 0;
          for (let m = 0; m < fitCount; m++) {
            const x = takeIf(11);
            if (x === null) break;
            takeIf(21);
          }
        }
      }
    }

    if (path.vertices.length >= 3) e.paths.push(path);
  }
  return e;
}
