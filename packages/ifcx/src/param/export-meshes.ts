/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ATTR, type ComposedNode } from '../types.js';
import type { BakedNodeCheck, outputFaultReader } from './baked-nodes.js';
import type { ExportElement, ExportIssueCode, ExportMesh } from './export-scene-types.js';
import { PARAM_BAKED, PARAM_DERIVED, paramRecord } from './inputs-hash.js';
import { determinant, IDENTITY, localMatrix, transformPoint, type Matrix } from './matrix.js';

export type Report = (code: ExportIssueCode, message: string) => void;

/** The stored triangles, `undefined` without any, or the reason they cannot be read. */
function triangles(value: unknown): Pick<ExportMesh, 'points' | 'indices'> | string | undefined {
  const mesh = paramRecord(value);
  const { points, faceVertexIndices: indices, faceVertexCounts: counts } = mesh ?? {};
  if (!Array.isArray(points) || !Array.isArray(indices)) return 'has no points or no faces';
  if (!indices.length) return undefined;
  if (counts !== undefined && !(Array.isArray(counts) && counts.every(count => count === 3))) return 'has faces that are no triangles';
  if (indices.length % 3) return 'has an incomplete triangle';
  if (!points.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))) return 'has a point that is no triple of numbers';
  if (!indices.every(i => Number.isInteger(i) && i >= 0 && i < points.length)) return 'has a face that names no point';
  return { points, indices };
}

function place(mesh: Pick<ExportMesh, 'points' | 'indices'>, matrix: Matrix): Pick<ExportMesh, 'points' | 'indices'> {
  if (matrix === IDENTITY) return mesh;
  const points = mesh.points.map(p => transformPoint(p, matrix));
  if (determinant(matrix) > 0) return { points, indices: mesh.indices };
  const indices = [...mesh.indices];
  for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  return { points, indices };
}

function addMesh(element: ExportElement, name: string, node: ComposedNode, matrix: Matrix | undefined, report: Report, part?: string): void {
  if (!matrix) return report('geometryNotWritten', `The transform of ${name} cannot be read`);
  const mesh = triangles(node.attributes.get(ATTR.MESH));
  if (typeof mesh === 'string') return report('geometryNotWritten', `The mesh of ${name} ${mesh}`);
  if (!mesh) return;
  const key = matrix === IDENTITY ? node.path : `${node.path} ${JSON.stringify(matrix)}`;
  element.meshes.push({ name, key, ...(part !== undefined && { part }), ...place(mesh, matrix) });
}

/** Whether the node shows colours of its own or from its material. */
export function hasColour(node: ComposedNode): boolean {
  return node.attributes.has(ATTR.DIFFUSE_COLOR) || node.attributes.has(ATTR.OPACITY);
}

/**
 * Add what the bake stored for this element. An output whose digest does not match stays out, and so does everything
 * when the check could not finish. `used` gets the baked nodes that are the element's own.
 */
export function addBakedMeshes(
  element: ExportElement, node: ComposedNode, check: BakedNodeCheck | undefined, faultOf: ReturnType<typeof outputFaultReader>,
  used: Set<string>, report: Report,
): void {
  if (!check) return;
  const recorded = paramRecord(paramRecord(node.attributes.get(PARAM_DERIVED))?.outputDigest);
  const names = recorded ? Object.keys(recorded) : [...node.children].filter(([, child]) => child.attributes.has(PARAM_BAKED)).map(([name]) => name);
  for (const name of names) {
    const child = node.children.get(name);
    if (child) used.add(child.path);
  }
  const { error } = check;
  if (error && error.code !== 'outputDigest') return report('geometryNotVerified', `The stored geometry is left out: ${error.message}`);
  for (const name of names.sort()) {
    const child = node.children.get(name);
    const expected = recorded ? recorded[name] : paramRecord(child?.attributes.get(PARAM_BAKED))?.outputDigest;
    const fault = error && faultOf(node, name, expected);
    if (fault) report('geometryNotVerified', `${name} is left out: ${child ? fault.message : 'the file has no such node'}`);
    else if (child) addMesh(element, name, child, localMatrix(child), report);
  }
}

/** Add a mesh that stands in the file without a bake, on the element or on a node without a class below it, its `part`. */
export function addAuthoredMesh(
  element: ExportElement, node: ComposedNode, matrix: Matrix | undefined, report: Report, part?: string,
): void {
  if (element.parametric) return report('geometryNotWritten', `${node.path} is no part of the stored bake`);
  if (paramRecord(node.attributes.get(ATTR.VISIBILITY))?.visibility === 'invisible') {
    return report('geometryNotWritten', `${node.path} is invisible`);
  }
  addMesh(element, 'Body', node, matrix, report, part);
}
