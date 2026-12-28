/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure IFC4 EXPRESS schema-mapping, deterministic GUID, label clamping,
 * placement/mesh/property serialization, and STEP framing helpers for
 * {@link exportNativeIfcxToStep}.
 */

import { escapeStepString, formatStepReal, getEntitiesIfc4Express, holdsInteger, largeIntegerDigits, type IfcEntityInfo } from '@ifc-lite/data';
import { isValidIfcGuid, isValidUuid, uuidToIfcGuid } from '@ifc-lite/encoding';
import { ATTR, blake3Digest, isTypedPropertyValue, type ComposedNode } from '@ifc-lite/ifcx';
import { toStepInteger } from './step-serialization.js';

export interface Ifc4ClassInfo { stepType: string; attrCount: number; isSpatial: boolean; }
export interface ExactTriangleMesh { points: number[][]; faceVertexIndices: number[]; }
export interface IfcxGeoref {
  crsName: string; Eastings: number; Northings: number; OrthogonalHeight: number;
  XAxisAbscissa: number; XAxisOrdinate: number; Scale: number;
}
type Vec4 = [number, number, number, number];
type Mat4 = [Vec4, Vec4, Vec4, Vec4];

let ifc4ClassCache: Map<string, Ifc4ClassInfo> | undefined;

export const STANDARD_CASE_BASE: Record<string, string> = {
  IfcWallStandardCase: 'IfcWall', IfcBeamStandardCase: 'IfcBeam', IfcColumnStandardCase: 'IfcColumn',
  IfcSlabStandardCase: 'IfcSlab', IfcDoorStandardCase: 'IfcDoor', IfcWindowStandardCase: 'IfcWindow',
  IfcMemberStandardCase: 'IfcMember', IfcPlateStandardCase: 'IfcPlate',
};

const SPATIAL_CLASSES: Record<string, number> = { IfcSite: 14, IfcBuilding: 12, IfcBuildingStorey: 10, IfcSpace: 11 };
const MAX_IFC_TIMESTAMP = 2147483647;

/** Concrete IFC4 (ADD2 TC1) IfcSpatialStructureElement and non-feature IfcElement subclasses (all subtype attrs past GlobalId are OPTIONAL in IFC4). */
export function getIfc4ClassTable(): Map<string, Ifc4ClassInfo> {
  if (ifc4ClassCache) return ifc4ClassCache;
  const entities = getEntitiesIfc4Express();
  const byName = new Map<string, IfcEntityInfo>();
  for (const e of entities) byName.set(e.name, e);

  const isDescendantOf = (name: string, root: string): boolean => {
    for (let cur = byName.get(name); cur; cur = cur.parent ? byName.get(cur.parent) : undefined) if (cur.name === root) return true;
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
  return (ifc4ClassCache = table);
}

export function deterministicGuid(seed: string, used: Set<string>): string {
  if (isValidIfcGuid(seed) && !used.has(seed)) { used.add(seed); return seed; }
  if (isValidUuid(seed)) {
    const converted = uuidToIfcGuid(seed);
    if (!used.has(converted)) { used.add(converted); return converted; }
  }
  for (let n = 0; ; n++) {
    const digest = blake3Digest(n === 0 ? seed : `${seed}#${n}`);
    const hex = (digest.startsWith('blake3:') ? digest.slice(7) : digest).slice(0, 32);
    const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    const guid = uuidToIfcGuid(uuid);
    if (!used.has(guid)) { used.add(guid); return guid; }
  }
}

/** Clamp a string to at most `maxChars` UTF-16 code units without splitting a surrogate pair. */
export function truncateLabel(value: string, maxChars = 255): string {
  if (value.length <= maxChars) return value;
  let end = maxChars;
  if (value.charCodeAt(end - 1) >= 0xd800 && value.charCodeAt(end - 1) <= 0xdbff) end--;
  return value.slice(0, end);
}

/** Clamp a label to `<= maxChars` while keeping distinct raw names unique within `used`. */
export function uniqueTruncatedLabel(raw: string, used: Set<string>, maxChars = 255): string {
  const base = truncateLabel(raw, maxChars);
  if (!used.has(base)) { used.add(base); return base; }
  for (let n = 2; ; n++) {
    const suffix = `_${n}`;
    const cand = `${truncateLabel(raw, maxChars - suffix.length)}${suffix}`;
    if (!used.has(cand)) { used.add(cand); return cand; }
  }
}

export const stepText = (value: string | undefined): string =>
  value !== undefined ? `'${escapeStepString(value)}'` : '$';

export const stepLabel = (value: string | undefined, maxChars = 255): string =>
  value !== undefined ? `'${escapeStepString(truncateLabel(value, maxChars))}'` : '$';

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Normalize an ISO timestamp into a valid STEP `FILE_NAME` ISO-8601 stamp and bounded 32-bit `IfcTimeStamp`. */
export function normalizeStepTimestamp(raw: string): { stamp: string; unixSec: number } {
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return { stamp: '1970-01-01T00:00:00', unixSec: 0 };
  const unixSec = Math.min(MAX_IFC_TIMESTAMP, Math.max(0, Math.floor(parsed / 1000)));
  const iso = new Date(parsed).toISOString();
  const stamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(iso) ? iso.slice(0, 19) : '1970-01-01T00:00:00';
  return { stamp, unixSec };
}

/** Whether a USD mesh can be stored losslessly as a native IFC4 IfcTriangulatedFaceSet. */
export function asExactTriangleMesh(value: unknown): ExactTriangleMesh | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  if (Object.keys(obj).length !== 2 || !Object.hasOwn(obj, 'points') || !Object.hasOwn(obj, 'faceVertexIndices')) return null;
  const { points, faceVertexIndices } = obj;
  if (!Array.isArray(points) || !Array.isArray(faceVertexIndices) || points.length === 0 || faceVertexIndices.length === 0 || faceVertexIndices.length % 3 !== 0) return null;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!Array.isArray(p) || p.length !== 3 || !p.every((c) => typeof c === 'number' && Number.isFinite(c))) return null;
  }
  for (let i = 0; i < faceVertexIndices.length; i++) {
    const idx = faceVertexIndices[i];
    if (typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0 || idx >= points.length) return null;
  }
  return { points: points as number[][], faceVertexIndices: faceVertexIndices as number[] };
}

export function splitUtf16Safe(text: string, maxChars: number): string[] {
  if (!Number.isInteger(maxChars) || maxChars < 1) throw new Error('maxChars must be a positive integer.');
  const chunks: string[] = [];
  for (let i = 0; i < text.length; ) {
    let end = Math.min(i + maxChars, text.length);
    if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff && end - 1 > i) end--;
    chunks.push(text.slice(i, end));
    i = end;
  }
  return chunks.length > 0 ? chunks : [''];
}

export function serializePropertyNominal(value: unknown): string | null {
  const raw = isTypedPropertyValue(value) ? value.value : value;
  const declaredType = isTypedPropertyValue(value) ? value.type.toUpperCase() : undefined;
  if (raw === null || raw === undefined) return null;
  // `IfcInteger` has no upper bound: a declared one stays an integer, past 2^53 with its digits as text (#14585).
  const digits = declaredType !== undefined && holdsInteger(declaredType) ? largeIntegerDigits(raw)
    ?? (declaredType === 'IFCINTEGER' && typeof raw === 'number' && Number.isInteger(raw) ? toStepInteger(raw) : null) : null;
  if (digits !== null) return `IFCINTEGER(${digits})`;
  if (typeof raw === 'boolean') return `IFCBOOLEAN(${raw ? '.T.' : '.F.'})`;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return declaredType === undefined && Number.isInteger(raw) && Math.abs(raw) <= MAX_IFC_TIMESTAMP
      ? `IFCINTEGER(${raw})` : `IFCREAL(${formatStepReal(raw)})`;
  }
  if (typeof raw === 'string') {
    const wrapper = declaredType === 'IFCLABEL' && raw.length <= 255 ? 'IFCLABEL' : declaredType === 'IFCIDENTIFIER' && raw.length <= 255 ? 'IFCIDENTIFIER' : 'IFCTEXT';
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
    const crs = obj.IfcProjectedCRS as Record<string, unknown> | undefined, map = obj.IfcMapConversion as Record<string, unknown> | undefined;
    if (!crs || !map || typeof crs.Name !== 'string' || !/^EPSG:\d+$/.test(crs.Name)) continue;
    const vals = [map.Eastings, map.Northings, map.OrthogonalHeight, map.XAxisAbscissa, map.XAxisOrdinate, map.Scale];
    if (!vals.every((v): v is number => typeof v === 'number' && Number.isFinite(v))) continue;
    const [Eastings, Northings, OrthogonalHeight, XAxisAbscissa, XAxisOrdinate, Scale] = vals;
    if (Scale <= 0 || Math.hypot(XAxisAbscissa, XAxisOrdinate) < 1e-12) continue;
    return { crsName: crs.Name, Eastings, Northings, OrthogonalHeight, XAxisAbscissa, XAxisOrdinate, Scale };
  }
  return undefined;
}

function readLocalMatrix(node: ComposedNode | undefined): Mat4 | undefined {
  const m = (node?.attributes.get(ATTR.TRANSFORM) as { transform?: unknown } | undefined)?.transform;
  if (!Array.isArray(m) || m.length !== 4 || m.some((r) => !Array.isArray(r) || r.length !== 4 || r.some((v) => typeof v !== 'number' || !Number.isFinite(v)))) return undefined;
  return m as Mat4;
}

export function hasNonIdentityLocalTransform(node: ComposedNode): boolean {
  const m = readLocalMatrix(node);
  return m ? m.some((row, r) => row.some((v, c) => Math.abs(v - (r === c ? 1 : 0)) > 1e-12)) : false;
}

function mulMat4(a: Mat4, b: Mat4): Mat4 {
  return [0, 1, 2, 3].map((r) => [0, 1, 2, 3].map((c) => a[r][0] * b[0][c] + a[r][1] * b[1][c] + a[r][2] * b[2][c] + a[r][3] * b[3][c])) as Mat4;
}

/** Compose ancestor `usd::xformop` 4x4 row-major matrices (`local * parent`) into a world transform. */
export function resolveWorldMatrix(path: string | undefined, composed: Map<string, ComposedNode>, parentPathOf: Map<string, string>): Mat4 | undefined {
  if (path === undefined) return undefined;
  let acc: Mat4 | undefined;
  const seen = new Set<string>();
  let cur: string | undefined = path;
  while (cur !== undefined && !seen.has(cur)) {
    seen.add(cur);
    const local = readLocalMatrix(composed.get(cur));
    if (local) acc = acc ? mulMat4(acc, local) : local;
    cur = parentPathOf.get(cur);
  }
  return acc;
}

function detSign3(r0: Vec4, r1: Vec4, r2: Vec4): number {
  const n0 = Math.hypot(r0[0], r0[1], r0[2]) || 1, n1 = Math.hypot(r1[0], r1[1], r1[2]) || 1, n2 = Math.hypot(r2[0], r2[1], r2[2]) || 1;
  return (r0[0] / n0) * ((r1[1] / n1) * (r2[2] / n2) - (r1[2] / n1) * (r2[1] / n2))
    - (r0[1] / n0) * ((r1[0] / n1) * (r2[2] / n2) - (r1[2] / n1) * (r2[0] / n2))
    + (r0[2] / n0) * ((r1[0] / n1) * (r2[1] / n2) - (r1[1] / n1) * (r2[0] / n2));
}

/** True when `mat` is absent or a proper rigid transform (unit orthonormal axes, det > 0). */
export function isRigidProperMatrix(mat: Mat4 | undefined): boolean {
  if (!mat) return true;
  const [r0, r1, r2] = mat;
  if (Math.abs(Math.hypot(r0[0], r0[1], r0[2]) - 1) >= 1e-6 || Math.abs(Math.hypot(r1[0], r1[1], r1[2]) - 1) >= 1e-6 || Math.abs(Math.hypot(r2[0], r2[1], r2[2]) - 1) >= 1e-6) return false;
  const dot = (a: Vec4, b: Vec4): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return Math.abs(dot(r0, r1)) < 1e-6 && Math.abs(dot(r0, r2)) < 1e-6 && Math.abs(dot(r1, r2)) < 1e-6 && detSign3(r0, r1, r2) > 0;
}

/** Apply the 3x3 linear part of row-major `mat` (`p * L`), flipping winding when `det < 0`. */
export function applyLinearMat4(mesh: ExactTriangleMesh, mat: Mat4): ExactTriangleMesh | null {
  const [r0, r1, r2] = mat;
  const points: number[][] = [];
  for (let i = 0; i < mesh.points.length; i++) {
    const [x, y, z] = mesh.points[i];
    const nx = x * r0[0] + y * r1[0] + z * r2[0], ny = x * r0[1] + y * r1[1] + z * r2[1], nz = x * r0[2] + y * r1[2] + z * r2[2];
    if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) return null;
    points.push([nx, ny, nz]);
  }
  if (detSign3(r0, r1, r2) >= 0) return { points, faceVertexIndices: mesh.faceVertexIndices };
  const faceVertexIndices = mesh.faceVertexIndices.slice();
  for (let t = 0; t < faceVertexIndices.length; t += 3) {
    const tmp = faceVertexIndices[t + 1]; faceVertexIndices[t + 1] = faceVertexIndices[t + 2]; faceVertexIndices[t + 2] = tmp;
  }
  return { points, faceVertexIndices };
}

/** Emit an `IfcLocalPlacement` from a composed 4x4 row-major world matrix (overflow-safe & reusing `originAxis`). */
export function emitLocalPlacement(mat: Mat4 | undefined, originPt: number, originAxis: number, emit: (body: string) => number, translationOnly = false): number {
  let axisId = originAxis;
  if (mat) {
    const tx = mat[3][0], ty = mat[3][1], tz = mat[3][2];
    const xx = mat[0][0], xy = mat[0][1], xz = mat[0][2];
    const zx = mat[2][0], zy = mat[2][1], zz = mat[2][2];
    if ([tx, ty, tz, xx, xy, xz, zx, zy, zz].every(Number.isFinite)) {
      const atOrigin = tx === 0 && ty === 0 && tz === 0;
      const zLen = Math.hypot(zx, zy, zz), xLen = Math.hypot(xx, xy, xz);
      const nzx = zLen > 1e-9 ? zx / zLen : 0, nzy = zLen > 1e-9 ? zy / zLen : 0, nzz = zLen > 1e-9 ? zz / zLen : 0;
      const nxx = xLen > 1e-9 ? xx / xLen : 0, nxy = xLen > 1e-9 ? xy / xLen : 0, nxz = xLen > 1e-9 ? xz / xLen : 0;
      const crossMag = Math.hypot(nzy * nxz - nzz * nxy, nzz * nxx - nzx * nxz, nzx * nxy - nzy * nxx);
      const isIdentityAxes = Math.abs(nzx) < 1e-12 && Math.abs(nzy) < 1e-12 && Math.abs(nzz - 1) < 1e-12
        && Math.abs(nxx - 1) < 1e-12 && Math.abs(nxy) < 1e-12 && Math.abs(nxz) < 1e-12;
      if (!translationOnly && zLen > 1e-9 && xLen > 1e-9 && crossMag > 1e-6 && !isIdentityAxes) {
        const locId = atOrigin ? originPt : emit(`IFCCARTESIANPOINT((${formatStepReal(tx)},${formatStepReal(ty)},${formatStepReal(tz)}));`);
        const zDir = emit(`IFCDIRECTION((${formatStepReal(nzx)},${formatStepReal(nzy)},${formatStepReal(nzz)}));`);
        const xDir = emit(`IFCDIRECTION((${formatStepReal(nxx)},${formatStepReal(nxy)},${formatStepReal(nxz)}));`);
        axisId = emit(`IFCAXIS2PLACEMENT3D(#${locId},#${zDir},#${xDir});`);
      } else if (!atOrigin) {
        const locId = emit(`IFCCARTESIANPOINT((${formatStepReal(tx)},${formatStepReal(ty)},${formatStepReal(tz)}));`);
        axisId = emit(`IFCAXIS2PLACEMENT3D(#${locId},$,$);`);
      }
    }
  }
  return emit(`IFCLOCALPLACEMENT($,#${axisId});`);
}

/** Emit native `IfcCartesianPointList3D` + `IfcTriangulatedFaceSet` (and optional `IfcStyledItem`). */
export function emitStyledTriangleFaceSet(mesh: ExactTriangleMesh, compAttrs: Map<string, unknown> | undefined, emit: (body: string) => number): number {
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
export function encodeStepDocument(lines: string[], stamp: string, author: string, schemaToken = 'IFC4'): Uint8Array {
  const headerLines = [
    'ISO-10303-21;', 'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');",
    `FILE_NAME('model.ifc',${stepLabel(stamp)},(${stepLabel(author)}),('ifc-lite'),'ifc-lite','ifc-lite','');`,
    `FILE_SCHEMA((${stepText(schemaToken)}));`, 'ENDSEC;', 'DATA;',
  ];
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [encoder.encode(`${headerLines.join('\n')}\n`)];
  for (let i = 0; i < lines.length; i += 2048) parts.push(encoder.encode(`${lines.slice(i, i + 2048).join('\n')}\n`));
  parts.push(encoder.encode('ENDSEC;\nEND-ISO-10303-21;\n'));
  const content = new Uint8Array(parts.reduce((sum, p) => sum + p.byteLength, 0));
  for (let offset = 0, i = 0; i < parts.length; i++) { content.set(parts[i], offset); offset += parts[i].byteLength; }
  return content;
}
