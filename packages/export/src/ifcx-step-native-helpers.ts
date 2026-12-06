/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure IFC4 EXPRESS schema-mapping, deterministic GUID, label clamping,
 * placement/mesh/property serialization, and STEP framing helpers for
 * {@link exportNativeIfcxToStep}.
 */

import {
  escapeStepString,
  formatStepReal,
  getEntitiesIfc4Express,
  type IfcEntityInfo,
} from '@ifc-lite/data';
import { isValidIfcGuid, isValidUuid, uuidToIfcGuid } from '@ifc-lite/encoding';
import { ATTR, blake3Digest, isTypedPropertyValue, type ComposedNode } from '@ifc-lite/ifcx';

export interface Ifc4ClassInfo {
  stepType: string;
  attrCount: number;
  isSpatial: boolean;
}

export interface ExactTriangleMesh {
  points: number[][];
  faceVertexIndices: number[];
}

export interface IfcxGeoref {
  crsName: string;
  Eastings: number;
  Northings: number;
  OrthogonalHeight: number;
  XAxisAbscissa: number;
  XAxisOrdinate: number;
  Scale: number;
}

let ifc4ClassCache: Map<string, Ifc4ClassInfo> | undefined;

export const STANDARD_CASE_BASE: Record<string, string> = {
  IfcWallStandardCase: 'IfcWall',
  IfcBeamStandardCase: 'IfcBeam',
  IfcColumnStandardCase: 'IfcColumn',
  IfcSlabStandardCase: 'IfcSlab',
  IfcDoorStandardCase: 'IfcDoor',
  IfcWindowStandardCase: 'IfcWindow',
  IfcMemberStandardCase: 'IfcMember',
  IfcPlateStandardCase: 'IfcPlate',
};

const SPATIAL_CLASSES: Record<string, number> = {
  IfcSite: 14,
  IfcBuilding: 12,
  IfcBuildingStorey: 10,
  IfcSpace: 11,
};

/** Concrete IFC4 IfcSpatialStructureElement and IfcElement subclasses safe for tessellated geometry. */
export function getIfc4ClassTable(): Map<string, Ifc4ClassInfo> {
  if (ifc4ClassCache) return ifc4ClassCache;
  const entities = getEntitiesIfc4Express();
  const byName = new Map<string, IfcEntityInfo>();
  for (const e of entities) byName.set(e.name, e);

  const isDescendantOf = (name: string, root: string): boolean => {
    let cur = byName.get(name);
    while (cur) {
      if (cur.name === root) return true;
      cur = cur.parent ? byName.get(cur.parent) : undefined;
    }
    return false;
  };

  const table = new Map<string, Ifc4ClassInfo>();
  for (const [name, attrCount] of Object.entries(SPATIAL_CLASSES)) {
    table.set(name, { stepType: name.toUpperCase(), attrCount, isSpatial: true });
  }
  for (const e of entities) {
    if (e.abstract || SPATIAL_CLASSES[e.name] || e.name.endsWith('StandardCase')) continue;
    if (!isDescendantOf(e.name, 'IfcElement') || isDescendantOf(e.name, 'IfcFeatureElement') || e.name.endsWith('ElementedCase')) continue;
    if (e.attributes.length < 7) continue;
    table.set(e.name, { stepType: e.name.toUpperCase(), attrCount: e.attributes.length, isSpatial: false });
  }
  ifc4ClassCache = table;
  return table;
}

export function deterministicGuid(seed: string, used: Set<string>): string {
  if (isValidIfcGuid(seed) && !used.has(seed)) {
    used.add(seed);
    return seed;
  }
  if (isValidUuid(seed)) {
    const converted = uuidToIfcGuid(seed);
    if (!used.has(converted)) {
      used.add(converted);
      return converted;
    }
  }
  for (let n = 0; ; n++) {
    const digest = blake3Digest(n === 0 ? seed : `${seed}#${n}`);
    const hex = (digest.startsWith('blake3:') ? digest.slice(7) : digest).slice(0, 32);
    const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    const guid = uuidToIfcGuid(uuid);
    if (!used.has(guid)) {
      used.add(guid);
      return guid;
    }
  }
}

/** Clamp a string to at most `maxChars` UTF-16 code units without splitting a surrogate pair. */
export function truncateLabel(value: string, maxChars = 255): string {
  if (value.length <= maxChars) return value;
  let end = maxChars;
  const prev = value.charCodeAt(end - 1);
  if (prev >= 0xd800 && prev <= 0xdbff) end--;
  return value.slice(0, end);
}

/** Serialize an unbounded `IfcText` attribute or `$`. */
export function stepText(value: string | undefined): string {
  return value !== undefined ? `'${escapeStepString(value)}'` : '$';
}

/** Serialize an `IfcLabel` / `IfcIdentifier` (`STRING(255)`) attribute or `$`. */
export function stepLabel(value: string | undefined, maxChars = 255): string {
  return value !== undefined ? `'${escapeStepString(truncateLabel(value, maxChars))}'` : '$';
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Whether a USD mesh can be stored losslessly as a native IFC4 IfcTriangulatedFaceSet. */
export function asExactTriangleMesh(value: unknown): ExactTriangleMesh | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length !== 2 || !('points' in obj) || !('faceVertexIndices' in obj)) return null;
  const { points, faceVertexIndices } = obj;
  if (!Array.isArray(points) || !Array.isArray(faceVertexIndices)) return null;
  if (points.length === 0 || faceVertexIndices.length === 0 || faceVertexIndices.length % 3 !== 0) return null;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!Array.isArray(p) || p.length !== 3) return null;
    if (typeof p[0] !== 'number' || typeof p[1] !== 'number' || typeof p[2] !== 'number') return null;
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1]) || !Number.isFinite(p[2])) return null;
  }
  const n = points.length;
  for (let i = 0; i < faceVertexIndices.length; i++) {
    const idx = faceVertexIndices[i];
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= n) return null;
  }
  return { points: points as number[][], faceVertexIndices: faceVertexIndices as number[] };
}

export function splitUtf16Safe(text: string, maxChars: number): string[] {
  const chunks: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(i + maxChars, text.length);
    if (end < text.length) {
      const code = text.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) end--;
    }
    chunks.push(text.slice(i, end));
    i = end;
  }
  return chunks.length > 0 ? chunks : [''];
}

export function serializePropertyNominal(value: unknown): string | null {
  const raw = isTypedPropertyValue(value) ? value.value : value;
  const declaredType = isTypedPropertyValue(value) ? value.type.toUpperCase() : undefined;
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'boolean') return `IFCBOOLEAN(${raw ? '.T.' : '.F.'})`;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (declaredType === 'IFCINTEGER' || (declaredType === undefined && Number.isInteger(raw) && Math.abs(raw) <= 2147483647)) {
      return `IFCINTEGER(${raw})`;
    }
    return `IFCREAL(${formatStepReal(raw)})`;
  }
  if (typeof raw === 'string') {
    const wrapper = declaredType === 'IFCLABEL' && raw.length <= 255 ? 'IFCLABEL'
      : declaredType === 'IFCIDENTIFIER' && raw.length <= 255 ? 'IFCIDENTIFIER'
      : 'IFCTEXT';
    return `${wrapper}('${escapeStepString(raw)}')`;
  }
  return null;
}

/** Extract `ifclite::georeference::v1` when present and valid on composed nodes. */
export function readIfcxGeoreference(composed: Map<string, ComposedNode>): IfcxGeoref | undefined {
  for (const node of composed.values()) {
    const raw = node.attributes.get('ifclite::georeference::v1');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const obj = raw as Record<string, unknown>;
    const crs = obj.IfcProjectedCRS as Record<string, unknown> | undefined;
    const map = obj.IfcMapConversion as Record<string, unknown> | undefined;
    if (!crs || !map || typeof crs.Name !== 'string' || !/^EPSG:\d+$/.test(crs.Name)) continue;
    const vals = [map.Eastings, map.Northings, map.OrthogonalHeight, map.XAxisAbscissa, map.XAxisOrdinate, map.Scale];
    if (!vals.every((v): v is number => typeof v === 'number' && Number.isFinite(v))) continue;
    const [Eastings, Northings, OrthogonalHeight, XAxisAbscissa, XAxisOrdinate, Scale] = vals;
    if (Scale <= 0 || Math.hypot(XAxisAbscissa, XAxisOrdinate) < 1e-12) continue;
    return { crsName: crs.Name, Eastings, Northings, OrthogonalHeight, XAxisAbscissa, XAxisOrdinate, Scale };
  }
  return undefined;
}

/** Emit an `IfcLocalPlacement` from a composed node's `usd::xformop` 4x4 row-major matrix. */
export function emitLocalPlacement(
  node: ComposedNode | undefined,
  originPt: number,
  originAxis: number,
  emit: (body: string) => number,
): number {
  const xform = node?.attributes.get(ATTR.TRANSFORM) as { transform?: unknown } | undefined;
  const m = xform?.transform;
  let axisId = originAxis;
  if (Array.isArray(m) && m.length === 4 && m.every((row) => Array.isArray(row) && row.length === 4)) {
    const mat = m as number[][];
    const tx = mat[3][0], ty = mat[3][1], tz = mat[3][2];
    const xx = mat[0][0], xy = mat[0][1], xz = mat[0][2];
    const zx = mat[2][0], zy = mat[2][1], zz = mat[2][2];
    if ([tx, ty, tz, xx, xy, xz, zx, zy, zz].every((v) => typeof v === 'number' && Number.isFinite(v))) {
      const locId = (tx === 0 && ty === 0 && tz === 0)
        ? originPt
        : emit(`IFCCARTESIANPOINT((${formatStepReal(tx)},${formatStepReal(ty)},${formatStepReal(tz)}));`);
      const zLen = Math.hypot(zx, zy, zz);
      const xLen = Math.hypot(xx, xy, xz);
      const cx = (zy * xz - zz * xy) / (zLen * xLen || 1);
      const cy = (zz * xx - zx * xz) / (zLen * xLen || 1);
      const cz = (zx * xy - zy * xx) / (zLen * xLen || 1);
      if (zLen > 1e-9 && xLen > 1e-9 && Math.hypot(cx, cy, cz) > 1e-6) {
        const zDir = emit(`IFCDIRECTION((${formatStepReal(zx / zLen)},${formatStepReal(zy / zLen)},${formatStepReal(zz / zLen)}));`);
        const xDir = emit(`IFCDIRECTION((${formatStepReal(xx / xLen)},${formatStepReal(xy / xLen)},${formatStepReal(xz / xLen)}));`);
        axisId = emit(`IFCAXIS2PLACEMENT3D(#${locId},#${zDir},#${xDir});`);
      } else if (locId !== originPt) {
        axisId = emit(`IFCAXIS2PLACEMENT3D(#${locId},$,$);`);
      }
    }
  }
  return emit(`IFCLOCALPLACEMENT($,#${axisId});`);
}

/** Emit native `IfcCartesianPointList3D` + `IfcTriangulatedFaceSet` (and optional `IfcStyledItem`). */
export function emitStyledTriangleFaceSet(
  mesh: ExactTriangleMesh,
  compAttrs: Map<string, unknown> | undefined,
  emit: (body: string) => number,
): number {
  const ptList = mesh.points.map((p) => `(${formatStepReal(p[0])},${formatStepReal(p[1])},${formatStepReal(p[2])})`).join(',');
  const ptsId = emit(`IFCCARTESIANPOINTLIST3D((${ptList}));`);
  const triParts: string[] = [];
  for (let t = 0; t < mesh.faceVertexIndices.length; t += 3) {
    triParts.push(`(${mesh.faceVertexIndices[t] + 1},${mesh.faceVertexIndices[t + 1] + 1},${mesh.faceVertexIndices[t + 2] + 1})`);
  }
  const fsId = emit(`IFCTRIANGULATEDFACESET(#${ptsId},$,$,(${triParts.join(',')}),$);`);

  const dc = compAttrs?.get(ATTR.DIFFUSE_COLOR);
  const op = compAttrs?.get(ATTR.OPACITY);
  if (Array.isArray(dc) && dc.length >= 3 && typeof dc[0] === 'number' && typeof dc[1] === 'number' && typeof dc[2] === 'number'
    && Number.isFinite(dc[0]) && Number.isFinite(dc[1]) && Number.isFinite(dc[2])) {
    const trans = typeof op === 'number' && Number.isFinite(op) ? formatStepReal(clamp01(1 - clamp01(op))) : '$';
    const colId = emit(`IFCCOLOURRGB($,${formatStepReal(clamp01(dc[0]))},${formatStepReal(clamp01(dc[1]))},${formatStepReal(clamp01(dc[2]))});`);
    const rendId = emit(`IFCSURFACESTYLERENDERING(#${colId},${trans},$,$,$,$,$,$,.NOTDEFINED.);`);
    const surfId = emit(`IFCSURFACESTYLE($,.BOTH.,(#${rendId}));`);
    emit(`IFCSTYLEDITEM(#${fsId},(#${surfId}),$);`);
  }
  return fsId;
}

/** Frame STEP header + DATA lines into a single UTF-8 `Uint8Array` in 2048-line chunks. */
export function encodeStepDocument(lines: string[], stamp: string, author: string): Uint8Array {
  const headerLines = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');",
    `FILE_NAME('model.ifc',${stepLabel(stamp)},(${stepLabel(author)}),('ifc-lite'),'ifc-lite','ifc-lite','');`,
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
  ];
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [encoder.encode(`${headerLines.join('\n')}\n`)];
  for (let i = 0; i < lines.length; i += 2048) {
    parts.push(encoder.encode(`${lines.slice(i, i + 2048).join('\n')}\n`));
  }
  parts.push(encoder.encode('ENDSEC;\nEND-ISO-10303-21;\n'));

  let totalBytes = 0;
  for (const part of parts) totalBytes += part.byteLength;
  const content = new Uint8Array(totalBytes);
  let offset = 0;
  for (const part of parts) {
    content.set(part, offset);
    offset += part.byteLength;
  }
  return content;
}
