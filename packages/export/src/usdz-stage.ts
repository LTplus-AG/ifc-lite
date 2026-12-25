/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * USDA option resolution and delta axis/unit/centering adaptation for reusing
 * an existing `.usda` stage (from Rust `exportUsd` or an external OpenUSD stage)
 * inside a phone-ready USDZ archive.
 */

import { isNativeUsdFilename, validateUsdzEntryName } from './usdz-archive.js';
import {
  USDZ_DEFAULTS,
  UsdzExportError,
  type UsdzExportOptions,
  type UsdzUnits,
  type UsdzUpAxis,
} from './usdz-types.js';

export interface ResolvedUsdzStageConfig {
  units: UsdzUnits;
  metersPerUnit: number;
  unitScale: number;
  upAxis: UsdzUpAxis;
  centerAtOrigin: boolean;
  author: string;
  stageName: string;
  includeTextures: boolean;
}

export function resolveUsdzOptions(options: UsdzExportOptions = {}): ResolvedUsdzStageConfig {
  const units = options.units ?? USDZ_DEFAULTS.units;
  if (units !== 'centimeters' && units !== 'meters') {
    throw new UsdzExportError(
      'INVALID_OPTION',
      `Invalid USDZ units "${String(units)}". Expected "centimeters" or "meters".`,
    );
  }
  const upAxis = options.upAxis ?? USDZ_DEFAULTS.upAxis;
  if (upAxis !== 'Y' && upAxis !== 'Z') {
    throw new UsdzExportError(
      'INVALID_OPTION',
      `Invalid USDZ upAxis "${String(upAxis)}". Expected "Y" or "Z".`,
    );
  }
  const stageName = options.stageName ?? USDZ_DEFAULTS.stageName;
  validateUsdzEntryName(stageName);
  if (!isNativeUsdFilename(stageName)) {
    throw new UsdzExportError(
      'INVALID_OPTION',
      `USDZ stageName must end with .usda, .usd, or .usdc, got "${stageName}".`,
    );
  }
  return {
    units,
    metersPerUnit: units === 'centimeters' ? 0.01 : 1,
    unitScale: units === 'centimeters' ? 100 : 1,
    upAxis,
    centerAtOrigin: options.centerAtOrigin ?? USDZ_DEFAULTS.centerAtOrigin,
    author: options.author ?? USDZ_DEFAULTS.author,
    stageName,
    includeTextures: options.includeTextures ?? USDZ_DEFAULTS.includeTextures,
  };
}

export function fmtUsdNum(n: number): string {
  const v = Math.abs(n) < 5e-7 ? 0 : n;
  return Number.isInteger(v)
    ? String(v)
    : v.toFixed(6).replace(/\.?0+$/, '');
}

export function escapeUsdString(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
}

export function sanitizeUsdIdent(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_]/g, '_');
  if (!cleaned) return fallback;
  return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
}

function mulMat4(a: number[][], b: number[][]): number[][] {
  const out = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      out[r][c] = a[r][0] * b[0][c] + a[r][1] * b[1][c] + a[r][2] * b[2][c] + a[r][3] * b[3][c];
    }
  }
  return out;
}

function transformPoint(p: readonly [number, number, number], m: number[][]): [number, number, number] {
  return [
    p[0] * m[0][0] + p[1] * m[1][0] + p[2] * m[2][0] + m[3][0],
    p[0] * m[0][1] + p[1] * m[1][1] + p[2] * m[2][1] + m[3][1],
    p[0] * m[0][2] + p[1] * m[1][2] + p[2] * m[2][2] + m[3][2],
  ];
}

function formatMatrix4d(rows: number[][]): string {
  return `(${rows.map((r) => `(${r.map(fmtUsdNum).join(', ')})`).join(', ')})`;
}

/** Build the row-vector delta matrix converting `(inputAxis, inputMpu)` -> `(targetAxis, targetMpu)`. */
function buildDeltaAdaptMatrix(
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

function parseMatrix4dMatch(m: RegExpExecArray): number[][] | null {
  const rows = [1, 2, 3, 4].map((i) => m[i].split(',').map((t) => Number(t.trim())));
  if (rows.some((r) => r.length !== 4 || r.some((v) => !Number.isFinite(v)))) return null;
  return rows;
}

/**
 * Compute transformed render bounds from both direct `def Mesh` extents AND
 * instanced `def Mesh` occurrences (`references = </World/Prototypes/...>` +
 * `matrix4d xformOp:transform`), excluding `purpose = "guide"` meshes unless
 * the stage contains only guide meshes (`B4`).
 */
function estimateStageBounds(
  usdaText: string,
  transform: number[][],
  warnings: string[],
): { min: [number, number, number]; max: [number, number, number] } | null {
  const extentRe =
    /float3\[\]\s+extent\s*=\s*\[\(\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*\)\s*,\s*\(\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*\)\]/;
  const translateRe =
    /double3\s+xformOp:translate\s*=\s*\(\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*,\s*([-\d.eE+]+)\s*\)/;
  const matrixRe =
    /matrix4d\s+xformOp:transform\s*=\s*\(\s*\(([^)]+)\)\s*,\s*\(([^)]+)\)\s*,\s*\(([^)]+)\)\s*,\s*\(([^)]+)\)\s*\)/;
  const hasMatrixRe = /\bmatrix4d\s+xformOp:transform\s*=/;
  const refRe = /references\s*=\s*<[^>]*\/([^/>]+)>/;
  const guideRe = /uniform\s+token\s+purpose\s*=\s*"guide"/;

  // 1. Collect `class Mesh "Proto_N"` local extents for instanced occurrences.
  const protoExtents = new Map<string, { lo: [number, number, number]; hi: [number, number, number] }>();
  const protoRe = /^\s*class Mesh "([^"]+)"[\s\S]*?^\s*\}/gm;
  let pm: RegExpExecArray | null;
  while ((pm = protoRe.exec(usdaText)) !== null) {
    const ext = extentRe.exec(pm[0]);
    if (!ext) continue;
    const lo: [number, number, number] = [Number(ext[1]), Number(ext[2]), Number(ext[3])];
    const hi: [number, number, number] = [Number(ext[4]), Number(ext[5]), Number(ext[6])];
    if (lo.every(Number.isFinite) && hi.every(Number.isFinite)) protoExtents.set(pm[1], { lo, hi });
  }

  let unparsedMatrices = 0;
  const collect = (includeGuides: boolean) => {
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    const meshBlockRe = /^\s*def Mesh "[^"]*"[\s\S]*?^\s*\}/gm;
    let m: RegExpExecArray | null;
    while ((m = meshBlockRe.exec(usdaText)) !== null) {
      const block = m[0];
      if (!includeGuides && guideRe.test(block)) continue;
      let lo: [number, number, number];
      let hi: [number, number, number];
      let localTransform = transform;
      const ext = extentRe.exec(block);
      const parseBlockMat = (): number[][] | null => {
        const mm = matrixRe.exec(block);
        const occMat = mm ? parseMatrix4dMatch(mm) : null;
        if (!occMat && hasMatrixRe.test(block)) unparsedMatrices++;
        return occMat;
      };
      if (ext) {
        const tr = translateRe.exec(block);
        const tx = tr ? Number(tr[1]) : 0;
        const ty = tr ? Number(tr[2]) : 0;
        const tz = tr ? Number(tr[3]) : 0;
        lo = [Number(ext[1]) + tx, Number(ext[2]) + ty, Number(ext[3]) + tz];
        hi = [Number(ext[4]) + tx, Number(ext[5]) + ty, Number(ext[6]) + tz];
        const occMat = parseBlockMat();
        if (occMat) localTransform = mulMat4(occMat, transform);
      } else {
        const ref = refRe.exec(block);
        const proto = ref ? protoExtents.get(ref[1]) : undefined;
        if (!proto) continue;
        lo = proto.lo;
        hi = proto.hi;
        const occMat = parseBlockMat();
        if (occMat) localTransform = mulMat4(occMat, transform);
      }
      if (lo.some((v) => !Number.isFinite(v)) || hi.some((v) => !Number.isFinite(v))) continue;
      for (let xi = 0; xi < 2; xi++) {
        for (let yi = 0; yi < 2; yi++) {
          for (let zi = 0; zi < 2; zi++) {
            const p = transformPoint([xi ? hi[0] : lo[0], yi ? hi[1] : lo[1], zi ? hi[2] : lo[2]], localTransform);
            for (let k = 0; k < 3; k++) {
              if (p[k] < min[k]) min[k] = p[k];
              if (p[k] > max[k]) max[k] = p[k];
            }
          }
        }
      }
    }
    return Number.isFinite(min[0]) ? { min, max } : null;
  };

  const bounds = collect(false) ?? collect(true);
  if (unparsedMatrices > 0) {
    warnings.push(`Could not parse ${unparsedMatrices} mesh transform matrix/matrices while centering USDZ stage; centering bounds may be approximate.`);
  }
  return bounds;
}

/**
 * Adapt an existing `.usda` stage for phone viewing: parses the input stage's
 * actual `upAxis` and `metersPerUnit`, computes the exact delta rotation and
 * unit scale ratio, honors `centerAtOrigin`, and composes cleanly onto `/World`
 * without duplicating existing `xformOp:*` or `xformOpOrder` specs.
 */
export function adaptUsdaForUsdz(
  usdaText: string,
  config: ResolvedUsdzStageConfig,
): { usda: string; meshCount: number; warnings: string[] } {
  const warnings: string[] = [];
  if (!usdaText.startsWith('#usda 1.0')) {
    throw new UsdzExportError('INVALID_ARCHIVE', 'Input stage is not a valid #usda 1.0 document.');
  }
  const meshMatches = usdaText.match(/^\s*def Mesh "/gm);
  const meshCount = meshMatches ? meshMatches.length : 0;
  if (meshCount === 0) {
    throw new UsdzExportError('NO_RENDER_GEOMETRY', 'USDA stage contains 0 meshes.');
  }

  const inputUpMatch = /^(\s*upAxis\s*=\s*)"([XYZ])"/m.exec(usdaText);
  const inputUpAxis = inputUpMatch ? inputUpMatch[2] : 'Y';
  const inputMpuMatch = /^(\s*metersPerUnit\s*=\s*)([0-9.eE+-]+)/m.exec(usdaText);
  const inputMetersPerUnit = inputMpuMatch ? Number(inputMpuMatch[2]) : 0.01;
  if (!Number.isFinite(inputMetersPerUnit) || inputMetersPerUnit <= 0) {
    throw new UsdzExportError('INVALID_ARCHIVE', `Invalid input metersPerUnit in USDA stage.`);
  }

  let out = usdaText;
  if (inputMpuMatch) {
    out = out.replace(/^(\s*metersPerUnit\s*=\s*)[^\r\n]+/m, `$1${config.metersPerUnit}`);
  } else {
    out = out.replace(/^(#usda 1\.0\r?\n\(\r?\n)/, `$1    metersPerUnit = ${config.metersPerUnit}\n`);
  }
  if (inputUpMatch) {
    out = out.replace(/^(\s*upAxis\s*=\s*)"[XYZ]"/m, `$1"${config.upAxis}"`);
  } else {
    out = out.replace(/^(#usda 1\.0\r?\n\(\r?\n)/, `$1    upAxis = "${config.upAxis}"\n`);
  }

  const scaleRatio = inputMetersPerUnit / config.metersPerUnit;
  const delta = buildDeltaAdaptMatrix(inputUpAxis, config.upAxis, scaleRatio);

  const worldOpenRe = /def Xform "World"\r?\n\{\r?\n/;
  const openMatch = worldOpenRe.exec(out);
  if (!openMatch) {
    throw new UsdzExportError('INVALID_ARCHIVE', 'USDA stage is missing the root `def Xform "World"` prim.');
  }

  const worldBodyStart = openMatch.index + openMatch[0].length;
  const firstChildIdx = out.slice(worldBodyStart).search(/^[ \t]+def /m);
  const headerSliceEnd = firstChildIdx >= 0 ? worldBodyStart + firstChildIdx : out.length;
  const worldHeader = out.slice(worldBodyStart, headerSliceEnd);

  const rustMatRe =
    /^[ \t]*matrix4d\s+xformOp:transform\s*=\s*\(\s*\(([^)]+)\)\s*,\s*\(([^)]+)\)\s*,\s*\(([^)]+)\)\s*,\s*\(([^)]+)\)\s*\)\r?\n[ \t]*uniform token\[\]\s+xformOpOrder\s*=\s*\[\s*"xformOp:transform"\s*\]\r?\n/m;
  const rustMatMatch = rustMatRe.exec(worldHeader);
  const parsedWorldMat = rustMatMatch ? parseMatrix4dMatch(rustMatMatch) : null;
  if (!parsedWorldMat && /\bmatrix4d\s+xformOp:transform\s*=/.test(worldHeader)) {
    warnings.push('Could not parse /World transform matrix in USDA stage; centering may not remove world translation.');
  }
  const existingOrderRe = /^([ \t]*)uniform token\[\] xformOpOrder = \[([^\]]*)\]/m;
  const existingOrderMatch = existingOrderRe.exec(worldHeader);

  const computeCenterShift = (mat: number[][]): [number, number, number] => {
    if (!config.centerAtOrigin) return [0, 0, 0];
    const bounds = estimateStageBounds(out, mat, warnings);
    if (!bounds) return [0, 0, 0];
    const shift: [number, number, number] = config.upAxis === 'Y'
      ? [-(bounds.min[0] + bounds.max[0]) * 0.5, -bounds.min[1], -(bounds.min[2] + bounds.max[2]) * 0.5]
      : [-(bounds.min[0] + bounds.max[0]) * 0.5, -(bounds.min[1] + bounds.max[1]) * 0.5, -bounds.min[2]];
    return shift.map((v) => (Math.abs(v) < 1e-6 ? 0 : v)) as [number, number, number];
  };

  if (rustMatMatch && parsedWorldMat) {
    const worldMat = parsedWorldMat;
    if (config.centerAtOrigin) worldMat[3] = [0, 0, 0, 1];
    const combined = mulMat4(worldMat, delta.mat);
    const shift = computeCenterShift(combined);
    combined[3][0] += shift[0];
    combined[3][1] += shift[1];
    combined[3][2] += shift[2];
    const replacement =
      `    matrix4d xformOp:transform = ${formatMatrix4d(combined)}\n` +
      `    uniform token[] xformOpOrder = ["xformOp:transform"]\n`;
    const newHeader =
      worldHeader.slice(0, rustMatMatch.index) +
      replacement +
      worldHeader.slice(rustMatMatch.index + rustMatMatch[0].length);
    out = out.slice(0, worldBodyStart) + newHeader + out.slice(headerSliceEnd);
  } else if (existingOrderMatch) {
    // Compose cleanly with existing /World xformOps via a suffixed op (never duplicate specs).
    const shift = computeCenterShift(delta.mat);
    const hasShift = shift[0] !== 0 || shift[1] !== 0 || shift[2] !== 0;
    if (!delta.isIdentity || hasShift) {
      const mat = delta.mat.map((row) => [...row]);
      mat[3][0] += shift[0];
      mat[3][1] += shift[1];
      mat[3][2] += shift[2];
      const indent = existingOrderMatch[1];
      const existingTokens = existingOrderMatch[2].trim();
      const newTokens = existingTokens
        ? `"xformOp:transform:usdzAdapt", ${existingTokens}`
        : `"xformOp:transform:usdzAdapt"`;
      const replacement =
        `${indent}matrix4d xformOp:transform:usdzAdapt = ${formatMatrix4d(mat)}\n` +
        `${indent}uniform token[] xformOpOrder = [${newTokens}]`;
      const newHeader =
        worldHeader.slice(0, existingOrderMatch.index) +
        replacement +
        worldHeader.slice(existingOrderMatch.index + existingOrderMatch[0].length);
      out = out.slice(0, worldBodyStart) + newHeader + out.slice(headerSliceEnd);
    }
  } else {
    const shift = computeCenterShift(delta.mat);
    const hasShift = shift[0] !== 0 || shift[1] !== 0 || shift[2] !== 0;
    if (!delta.isIdentity || hasShift) {
      const ops: string[] = [];
      const lines: string[] = [];
      if (hasShift) {
        lines.push(`    double3 xformOp:translate = (${fmtUsdNum(shift[0])}, ${fmtUsdNum(shift[1])}, ${fmtUsdNum(shift[2])})`);
        ops.push('"xformOp:translate"');
      }
      if (delta.rotateXDeg !== null) {
        lines.push(`    float xformOp:rotateX = ${delta.rotateXDeg}`);
        ops.push('"xformOp:rotateX"');
      } else if (inputUpAxis !== config.upAxis) {
        lines.push(`    matrix4d xformOp:transform:usdzAdapt = ${formatMatrix4d(delta.mat)}`);
        ops.push('"xformOp:transform:usdzAdapt"');
      }
      if (delta.rotateXDeg !== null || inputUpAxis === config.upAxis) {
        if (Math.abs(scaleRatio - 1) > 1e-9) {
          lines.push(`    double3 xformOp:scale = (${fmtUsdNum(scaleRatio)}, ${fmtUsdNum(scaleRatio)}, ${fmtUsdNum(scaleRatio)})`);
          ops.push('"xformOp:scale"');
        }
      }
      lines.push(`    uniform token[] xformOpOrder = [${ops.join(', ')}]`);
      out = out.slice(0, worldBodyStart) + lines.join('\n') + '\n' + out.slice(worldBodyStart);
    }
  }

  return { usda: out, meshCount, warnings };
}
