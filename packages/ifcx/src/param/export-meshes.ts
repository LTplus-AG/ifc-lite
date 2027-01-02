/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ATTR, type ComposedNode } from '../types.js';
import type { BakedNodeCheck, outputFaultReader } from './baked-nodes.js';
import type { ExportElement, ExportIssueCode, ExportMesh } from './export-scene-types.js';
import { bakedPath, missingReferences, ownNullMasks } from './carrier.js';
import { isKnownRelease, PARAM_BAKED, PARAM_DERIVED, paramRecord } from './inputs-hash.js';
import { determinant, IDENTITY, localMatrix, transformPoint, type Matrix } from './matrix.js';

/** Names of baked children that say which representation they are. */
const REPRESENTATIONS = new Set(['Body', 'Clearance', 'FootPrint', 'Annotation', 'Axis', 'Void', 'BodyBase']);

/** `<identifier>`, `@<target view>` and `.<part>`, where a part has no dot. */
const NAME = /^([^@.]+)(?:@(.+?))?(?:\.([^.]+))?$/;

/** What the name of a baked child says, `undefined` for one that names no representation, such as `Body.`. */
export function parseBakedName(name: string): { identifier: string; view?: string; part?: string } | undefined {
  const [, identifier, view, part] = NAME.exec(name) ?? [];
  return identifier === undefined ? undefined : { identifier, view, part };
}

export type Report = (code: ExportIssueCode, message: string, shapeError?: string) => void;

/** The stored triangles, `undefined` without any, or the reason they cannot be read. */
function triangles(value: unknown): Pick<ExportMesh, 'points' | 'indices'> | string | undefined {
  const mesh = paramRecord(value);
  const { points, faceVertexIndices: indices, faceVertexCounts: counts } = mesh ?? {};
  if (!Array.isArray(points) || !Array.isArray(indices)) return 'has no points or no faces';
  if (counts !== undefined) {
    if (!Array.isArray(counts) || !counts.every(count => count === 3)) return 'has faces that are no triangles';
    // An empty list says the same as none: triangles.
    if (counts.length && counts.length * 3 !== indices.length) return 'has face counts that do not match its indices';
  }
  if (!indices.length) return points.length ? 'has points and no faces' : undefined;
  if (indices.length % 3) return 'has an incomplete triangle';
  if (!points.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))) return 'has a point that is no triple of numbers';
  if (!indices.every(i => Number.isInteger(i) && i >= 0 && i < points.length)) return 'has a face that names no point';
  return { points, indices };
}

function place(mesh: Pick<ExportMesh, 'points' | 'indices'>, matrix: Matrix, det: number): Pick<ExportMesh, 'points' | 'indices'> | undefined {
  if (matrix === IDENTITY) return mesh;
  const points = mesh.points.map(p => transformPoint(p, matrix));
  if (!points.every(p => p.every(Number.isFinite))) return undefined;
  if (det > 0) return { points, indices: mesh.indices };
  const indices = [...mesh.indices];
  for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  return { points, indices };
}

function addMesh(
  element: ExportElement, name: string, node: ComposedNode, matrix: Matrix | undefined, report: Report,
  { part, material = node.inherits?.material, ownMaterial }: Pick<ExportMesh, 'part' | 'material' | 'ownMaterial'>,
): void {
  if (!matrix) return report('geometryNotWritten', `The transform of ${name} cannot be read`);
  const det = determinant(matrix);
  if (!Number.isFinite(det) || det === 0) {
    return report('geometryNotWritten', Number.isFinite(det) ? `The transform of ${name} makes it flat` : `The transform of ${name} overflows`);
  }
  const mesh = triangles(node.attributes.get(ATTR.MESH));
  if (typeof mesh === 'string') return report('geometryNotWritten', `The mesh of ${name} ${mesh}`);
  if (!mesh) return;
  const placed = place(mesh, matrix, det);
  if (!placed) return report('geometryNotWritten', `The transform of ${name} overflows its points`);
  const key = matrix === IDENTITY ? node.path : `${node.path} ${JSON.stringify(matrix)}`;
  element.meshes.push({ name, path: node.path, key, ...(part !== undefined && { part }), ...(material && { material }), ...(ownMaterial && { ownMaterial }), ...placed });
}

/**
 * Add what the bake stored for this element. An output whose digest does not match stays out, and so does everything
 * when the check could not finish. Returns the names of the element's outputs, written or reported.
 *
 * @param madeOf what the definition says about the material of an output. An edge of the output comes first.
 */
export function addBakedMeshes(
  element: ExportElement, node: ComposedNode, check: BakedNodeCheck | undefined, faultOf: ReturnType<typeof outputFaultReader>,
  report: Report, madeOf: (name: string) => Pick<ExportMesh, 'material' | 'ownMaterial'>,
): ReadonlySet<string> {
  if (!check) return new Set();
  const recorded = paramRecord(paramRecord(node.attributes.get(PARAM_DERIVED))?.outputDigest);
  const marked = [...node.children].filter(([, child]) => child.attributes.has(PARAM_BAKED)).map(([name]) => name);
  const names = recorded ? Object.keys(recorded) : marked;
  const outputs = new Set(names);
  // The marker of a mesh says what it is, and only the record says that it is the one of this element.
  if (!recorded && node.attributes.has(PARAM_DERIVED)) {
    report('geometryNotVerified', `The stored geometry is left out: the derived record has no digests of it${marked.length ? `, which names ${marked.sort().join(', ')}` : ''}`);
    return outputs;
  }
  const { error } = check;
  const faults = new Map(names.map(name => {
    const expected = recorded ? recorded[name] : paramRecord(node.children.get(name)?.attributes.get(PARAM_BAKED))?.outputDigest;
    return [name, error && faultOf(node, name, expected)] as const;
  }));
  const language = paramRecord(node.attributes.get(PARAM_DERIVED))?.language;
  // Either the record cannot be read at all, or the check stopped before it came to an output.
  if (!isKnownRelease(language) || (error && error.code !== 'outputDigest' && ![...faults.values()].some(Boolean))) {
    report('geometryNotVerified', `The stored geometry is left out: ${error?.message ?? 'its language is unknown'}`);
    return outputs;
  }
  for (const name of names.sort()) {
    const child = node.children.get(name);
    const fault = faults.get(name);
    if (fault && !fault.usable) {
      // Only a recorded output that is missing, lacks a valid bake marker, is
      // stored at the wrong content path, or contradicts its checksum stops
      // CLI conversion. A dangling edge may compose to a placeholder. The
      // verifier rejects a missing or malformed marker, or a path that does
      // not name the digest, before it hashes the mesh.
      const marker = paramRecord(child?.attributes.get(PARAM_BAKED))?.outputDigest;
      const expected = recorded ? recorded[name] : marker;
      let shapeError: string | undefined;
      if (fault.error.code === 'outputDigest' && typeof expected === 'string' && expected) {
        if (!child || missingReferences.has(child)) {
          shapeError = `Stored shape ${name} is missing`;
        } else if (typeof marker !== 'string' || !marker) {
          shapeError = child.attributes.has(PARAM_BAKED) || ownNullMasks(child)?.has(PARAM_BAKED)
            ? `Stored shape bake marker is invalid for ${name}`
            : `Stored shape bake marker is missing for ${name}`;
        } else if (marker === expected && child.path !== bakedPath(expected)) {
          shapeError = `Stored shape content path mismatch for ${name}`;
        } else {
          shapeError = `Stored shape checksum mismatch for ${name}`;
        }
      }
      report('geometryNotVerified', `${name} is left out: ${child ? fault.error.message : 'the file has no such node'}`, shapeError);
      continue;
    }
    if (fault) report('geometryNotVerified', `${name} inherits from a node that the file does not hold, and is written without what that one adds`);
    if (!parseBakedName(name)) report('geometryNotWritten', `${name} is left out, since it is not the name of a representation`);
    else if (child) addMesh(element, name, child, localMatrix(child), report, { ...madeOf(name), ...(child.inherits?.material && { material: child.inherits.material }) });
  }
  return outputs;
}

/**
 * Add a mesh that stands in the file without a bake, on the element or on a node without a class below it. That node is
 * a `part` of the body, unless its name is that of a representation.
 */
export function addAuthoredMesh(
  element: ExportElement, node: ComposedNode, matrix: Matrix | undefined, report: Report, part?: string,
): void {
  if (element.parametric) return report('geometryNotWritten', `${node.path} is no part of the stored bake`);
  if (paramRecord(node.attributes.get(ATTR.VISIBILITY))?.visibility === 'invisible') {
    return report('geometryNotWritten', `${node.path} is invisible`);
  }
  // Such a name means the same with a bake and without one: a clearance or a void is no body.
  const named = part !== undefined && REPRESENTATIONS.has(parseBakedName(part)?.identifier ?? '');
  addMesh(element, named ? part : 'Body', node, matrix, report, { part: named ? undefined : part });
}
