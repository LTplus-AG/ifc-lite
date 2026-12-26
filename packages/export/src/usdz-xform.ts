/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * 4x4 row-vector matrix helpers and `/World` `xformOpOrder` parsing for USDA
 * stage adaptation (`usdz-stage.ts`).
 */

import { UsdzExportError, type UsdzUpAxis } from './usdz-types.js';

export function fmtUsdNum(n: number): string {
  const v = Math.abs(n) < 5e-7 ? 0 : n;
  return Number.isInteger(v)
    ? String(v)
    : v.toFixed(6).replace(/\.?0+$/, '');
}

export function identityMat4(): number[][] {
  return [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
}

export function mulMat4(a: number[][], b: number[][]): number[][] {
  const out = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      out[r][c] = a[r][0] * b[0][c] + a[r][1] * b[1][c] + a[r][2] * b[2][c] + a[r][3] * b[3][c];
    }
  }
  return out;
}

export function transformPoint(p: readonly [number, number, number], m: number[][]): [number, number, number] {
  return [
    p[0] * m[0][0] + p[1] * m[1][0] + p[2] * m[2][0] + m[3][0],
    p[0] * m[0][1] + p[1] * m[1][1] + p[2] * m[2][1] + m[3][1],
    p[0] * m[0][2] + p[1] * m[1][2] + p[2] * m[2][2] + m[3][2],
  ];
}

export function formatMatrix4d(rows: number[][]): string {
  return `(${rows.map((r) => `(${r.map(fmtUsdNum).join(', ')})`).join(', ')})`;
}

export function parseMatrix4dMatch(m: RegExpExecArray): number[][] | null {
  const rows = [1, 2, 3, 4].map((i) => m[i].split(',').map((t) => Number(t.trim())));
  if (rows.some((r) => r.length !== 4 || r.some((v) => !Number.isFinite(v)))) return null;
  return rows;
}

/** Build the row-vector delta matrix converting `(inputAxis, inputMpu)` -> `(targetAxis, targetMpu)`. */
export function buildDeltaAdaptMatrix(
  inputAxis: string,
  targetAxis: UsdzUpAxis,
  scaleRatio: number,
): { mat: number[][]; rotateXDeg: number | null; isIdentity: boolean } {
  const s = scaleRatio;
  if (inputAxis === targetAxis) {
    const isIdentity = Math.abs(s - 1) < 1e-9;
    return {
      mat: [[s, 0, 0, 0], [0, s, 0, 0], [0, 0, s, 0], [0, 0, 0, 1]],
      rotateXDeg: null,
      isIdentity,
    };
  }
  if (inputAxis === 'Z' && targetAxis === 'Y') {
    return {
      mat: [[s, 0, 0, 0], [0, 0, -s, 0], [0, s, 0, 0], [0, 0, 0, 1]],
      rotateXDeg: -90,
      isIdentity: false,
    };
  }
  if (inputAxis === 'Y' && targetAxis === 'Z') {
    return {
      mat: [[s, 0, 0, 0], [0, 0, s, 0], [0, -s, 0, 0], [0, 0, 0, 1]],
      rotateXDeg: 90,
      isIdentity: false,
    };
  }
  // X-up fallback: X->Y via Rz(+90), X->Z via Ry(-90).
  const mat = targetAxis === 'Y'
    ? [[0, s, 0, 0], [-s, 0, 0, 0], [0, 0, s, 0], [0, 0, 0, 1]]
    : [[0, 0, s, 0], [0, s, 0, 0], [-s, 0, 0, 0], [0, 0, 0, 1]];
  return { mat, rotateXDeg: null, isIdentity: false };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseSingleWorldOp(worldHeader: string, token: string): number[][] | null {
  if (token.startsWith('!invert!')) return null;
  const esc = escapeRegExp(token);
  if (/^xformOp:translate(?::|$)/.test(token)) {
    const m = new RegExp(`(?:double3|float3|half3)\\s+${esc}\\s*=\\s*\\(\\s*([-\\d.eE+]+)\\s*,\\s*([-\\d.eE+]+)\\s*,\\s*([-\\d.eE+]+)\\s*\\)`).exec(worldHeader);
    if (!m) return null;
    const [tx, ty, tz] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(tz)) return null;
    return [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [tx, ty, tz, 1]];
  }
  if (/^xformOp:scale(?::|$)/.test(token)) {
    const m = new RegExp(`(?:double3|float3|half3)\\s+${esc}\\s*=\\s*\\(\\s*([-\\d.eE+]+)\\s*,\\s*([-\\d.eE+]+)\\s*,\\s*([-\\d.eE+]+)\\s*\\)`).exec(worldHeader);
    if (!m) return null;
    const [sx, sy, sz] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sz)) return null;
    return [[sx, 0, 0, 0], [0, sy, 0, 0], [0, 0, sz, 0], [0, 0, 0, 1]];
  }
  const rotAxis = /^xformOp:rotate([XYZ])(?::|$)/.exec(token);
  if (rotAxis) {
    const m = new RegExp(`(?:double|float|half)\\s+${esc}\\s*=\\s*([-\\d.eE+]+)`).exec(worldHeader);
    if (!m) return null;
    const deg = Number(m[1]);
    if (!Number.isFinite(deg)) return null;
    const rad = (deg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    if (rotAxis[1] === 'X') return [[1, 0, 0, 0], [0, c, s, 0], [0, -s, c, 0], [0, 0, 0, 1]];
    if (rotAxis[1] === 'Y') return [[c, 0, -s, 0], [0, 1, 0, 0], [s, 0, c, 0], [0, 0, 0, 1]];
    return [[c, s, 0, 0], [-s, c, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  }
  if (/^xformOp:transform(?::|$)/.test(token)) {
    const m = new RegExp(
      `matrix4d\\s+${esc}\\s*=\\s*\\(\\s*\\(([^)]+)\\)\\s*,\\s*\\(([^)]+)\\)\\s*,\\s*\\(([^)]+)\\)\\s*,\\s*\\(([^)]+)\\)\\s*\\)`,
    ).exec(worldHeader);
    return m ? parseMatrix4dMatch(m) : null;
  }
  return null;
}

/**
 * Compose existing `/World` `xformOpOrder` operations into a single 4x4
 * row-vector matrix so `centerAtOrigin` measures bounds after root transforms.
 * Refuses unsupported/unparseable root ops when centering is requested.
 */
export function composeWorldXformOps(
  worldHeader: string,
  orderTokensRaw: string,
  centerAtOrigin: boolean,
): number[][] {
  const trimmed = orderTokensRaw.trim();
  if (!trimmed) return identityMat4();
  const tokens: string[] = [];
  const tokenRe = /"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(trimmed)) !== null) tokens.push(m[1]);

  let composed = identityMat4();
  // USD evaluates xformOpOrder right-to-left: ["A", "B"] means p' = (p * B) * A = p * (B * A).
  for (const token of tokens) {
    const opMat = parseSingleWorldOp(worldHeader, token);
    if (!opMat) {
      if (centerAtOrigin) {
        throw new UsdzExportError(
          'INVALID_ARCHIVE',
          `Cannot center USDZ stage with unsupported or unparseable /World transform op "${token}".`,
        );
      }
      return identityMat4();
    }
    composed = mulMat4(opMat, composed);
  }
  return composed;
}
