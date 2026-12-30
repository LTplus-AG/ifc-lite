/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The solids that procedural records of ifcx-param describe (spec/hashes-records.md, spec/ops.md). */

import type { ExportOutline, ExportSolid } from './export-scene-types.js';
import { paramRecord } from './inputs-hash.js';
import { MAX_CARRIER_WORK } from './carrier.js';
import { IDENTITY, multiply, transformPoint, type Matrix } from './matrix.js';

/** Points nearer than this are one point to a reader of the output, whose contexts state it as their precision. */
const PRECISION = 1e-5;

/** A record as the export takes it apart. */
export interface RecordShape {
  /** Field path of the op that made it. */
  path: string;
  /** The op, as a reader of the definition knows it. */
  op: string;
  /** `undefined` for a mesh, for what the kernel makes, and for what is too small to write. */
  solid: ExportSolid | undefined;
}

const isNumbers = (value: unknown, length: number): value is number[] =>
  Array.isArray(value) && value.length === length && value.every(Number.isFinite);

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > PRECISION;

function unit(v: readonly number[]): number[] | undefined {
  const length = Math.hypot(v[0], v[1], v[2]);
  return length > 0 && Number.isFinite(length) ? v.map(c => c / length) : undefined;
}

/** An evaluated `at`: `origin`, and either both of the axes or none. */
function frameMatrix(value: unknown): Matrix | undefined {
  const { origin, axis, refDirection } = paramRecord(value) ?? {};
  if (!isNumbers(origin, 3)) return undefined;
  if (axis === undefined && refDirection === undefined) return [...IDENTITY.slice(0, 3), [...origin, 1]];
  if (!isNumbers(axis, 3) || !isNumbers(refDirection, 3)) return undefined;
  const z = unit(axis);
  const x = unit(refDirection);
  if (!z || !x || Math.abs(z[0] * x[0] + z[1] * x[1] + z[2] * x[2]) > 2 ** -44) return undefined;
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  return [[...x, 0], [...y, 0], [...z, 0], [...origin, 1]];
}

/** The frames around an op, the innermost first, as one. */
function composedFrames(value: unknown): Matrix | undefined {
  if (!Array.isArray(value) || value.length > MAX_CARRIER_WORK) return undefined;
  let composed: Matrix = IDENTITY;
  for (const entry of value) {
    const frame = frameMatrix(entry);
    if (!frame) return undefined;
    const next = multiply(composed, frame);
    if (!next) return undefined;
    composed = next;
  }
  return composed;
}

/** The outer outline of a profile and the one inside it, each placed by the frame of the profile. */
function outlinesOf(value: unknown): ExportOutline[] | undefined {
  const profile = paramRecord(value);
  const frame = profile?.frame === undefined ? IDENTITY : frameMatrix(profile.frame);
  if (!profile || !frame || frame[2][0] !== 0 || frame[2][1] !== 0 || frame[3][2] !== 0) return undefined;
  const { x, y, wall = 0, radius, origin, points } = profile;
  const place = ([u, v]: readonly number[]): [number, number] => {
    const [a, b] = transformPoint([u, v, 0], frame);
    return [a, b];
  };
  // Turned over by its frame, an outline runs the other way round.
  const polygon = (corners: readonly (readonly number[])[]): ExportOutline => {
    const [first, ...rest] = corners.map(place);
    return { kind: 'polygon', points: [first, ...frame[2][2] < 0 ? rest.reverse() : rest] };
  };
  const circle = (r: number, [u, v]: readonly number[]): ExportOutline => ({ kind: 'circle', center: place([u, v]), start: place([u + r, v]), radius: r });
  switch (profile.profile) {
    case 'polygon':
      return Array.isArray(points) && points.length >= 3 && points.every(p => isNumbers(p, 2)) ? [polygon(points)] : undefined;
    case 'rectangle':
    case 'rectangleHollow': {
      if (!isNumbers(origin, 2) || !positive(x) || !positive(y) || typeof wall !== 'number') return undefined;
      if (profile.profile === 'rectangleHollow' && !(wall > 0 && wall * 2 < Math.min(x, y))) return undefined;
      const [u, v] = origin;
      const inset = (w: number): ExportOutline => polygon([[u + w, v + w], [u + x - w, v + w], [u + x - w, v + y - w], [u + w, v + y - w]]);
      return profile.profile === 'rectangle' ? [inset(0)] : [inset(0), inset(wall)];
    }
    case 'circle':
    case 'circleHollow':
      if (!isNumbers(origin, 2) || !positive(radius) || typeof wall !== 'number') return undefined;
      if (profile.profile === 'circleHollow' && !(wall > 0 && wall < radius)) return undefined;
      return profile.profile === 'circle' ? [circle(radius, origin)] : [circle(radius, origin), circle(radius - wall, origin)];
    default:
      return undefined;
  }
}

/** Whether a reader with the precision of the output still sees every point and wall. */
function isWritable(solid: ExportSolid, profile: unknown): boolean {
  const { outlines } = solid;
  const [outer, inner] = outlines;
  if (solid.kind === 'extrusion' && !positive(solid.depth)) return false;
  // A rectangle's corners are a diagonal apart, and subtracting radii can round up at the precision limit.
  if (inner && !positive(paramRecord(profile)?.wall)) return false;
  // Even a thicker wall can lose its separation when the computed coordinates round together.
  if (inner?.kind === 'circle' && outer.kind === 'circle' && outer.radius - inner.radius <= PRECISION) return false;
  if (inner?.kind === 'polygon' && outer.kind === 'polygon' && Math.hypot(...inner.points[0].map((c, i) => c - outer.points[0][i])) <= PRECISION) return false;
  return outlines.every(outline => (outline.kind === 'circle' ? outline.radius > PRECISION
    : outline.points.every((p, i) => {
      const next = outline.points[(i + 1) % outline.points.length];
      return Math.hypot(next[0] - p[0], next[1] - p[1]) > PRECISION;
    })));
}

/** What a record describes, `undefined` for one that cannot be read. */
export function readRecord(value: unknown): RecordShape | undefined {
  let record = paramRecord(value);
  if (record?.record !== 'boolean') return readLeaf(record);
  // A single operand already carries its enclosing frames. Walk iteratively, including for custom evaluators.
  const { path, operation } = record;
  if (typeof path !== 'string' || typeof operation !== 'string') return undefined;
  const seen = new Set<object>();
  while (record?.record === 'boolean') {
    if (seen.has(record) || seen.size >= MAX_CARRIER_WORK) return undefined;
    seen.add(record);
    if (!Array.isArray(record.operands) || typeof record.operation !== 'string' || typeof record.path !== 'string') return undefined;
    if (record.operands.length !== 1) return { path, op: operation, solid: undefined };
    record = paramRecord(record.operands[0]);
  }
  const only = readLeaf(record);
  return only?.solid ? { ...only, path } : { path, op: operation, solid: undefined };
}

function readLeaf(record: Record<string, unknown> | undefined): RecordShape | undefined {
  if (!record || typeof record.path !== 'string') return undefined;
  const { path } = record;
  const without = (op: string): RecordShape => ({ path, op, solid: undefined });
  if (record.record === 'mesh') return without('mesh');
  const matrix = composedFrames(record.frames);
  if (!matrix) return undefined;
  const shape = (op: string, solid: ExportSolid): RecordShape => (isWritable(solid, record.profile) ? { path, op, solid } : without(op));
  if (record.record === 'extrude' && record.block !== undefined) {
    const { x, y, z } = paramRecord(record.block) ?? {};
    if (!isNumbers(x, 2) || !isNumbers(y, 2) || !isNumbers(z, 2)) return undefined;
    const outlines: ExportOutline[] = [{ kind: 'polygon', points: [[x[0], y[0]], [x[1], y[0]], [x[1], y[1]], [x[0], y[1]]] }];
    const base = multiply([...IDENTITY.slice(0, 3), [0, 0, z[0], 1]], matrix);
    if (!base) return undefined;
    return shape('block', { kind: 'extrusion', matrix: base, outlines, depth: z[1] - z[0] });
  }
  const outlines = outlinesOf(record.profile);
  if (!outlines) return undefined;
  const { depth, angle } = record;
  if (record.record === 'extrude' && typeof depth === 'number') {
    return shape('extrude', { kind: 'extrusion', matrix, outlines, depth });
  }
  if (record.record === 'revolve' && typeof angle === 'number' && angle > 0 && angle <= 2 * Math.PI) {
    return shape('revolve', { kind: 'revolution', matrix, outlines, angle });
  }
  return undefined;
}
