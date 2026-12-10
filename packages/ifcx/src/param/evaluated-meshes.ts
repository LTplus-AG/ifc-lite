/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ATTR, type ComposedNode } from '../types.js';
import type { EvaluatedScene, EvaluationMesh, EvaluationResult } from './evaluator.js';
import { PARAM_BAKED, paramRecord } from './inputs-hash.js';

const PRESENTATION = [ATTR.TRANSFORM, ATTR.VISIBILITY, ATTR.DIFFUSE_COLOR, ATTR.OPACITY];

function isMesh(value: unknown): value is EvaluationMesh {
  const mesh = paramRecord(value);
  const positions = mesh?.positions;
  const indices = mesh?.indices;
  if (!(positions instanceof Float64Array)) return false;
  const vertexCount = positions.length / 3;
  return typeof mesh?.name === 'string' && mesh.name.length > 0 && !mesh.name.includes('/')
    && positions.length % 3 === 0
    && positions.every(Number.isFinite)
    && indices instanceof Uint32Array && indices.length % 3 === 0
    && indices.every(index => index < vertexCount)
    && (mesh.invisible === undefined || typeof mesh.invisible === 'boolean');
}

export function readEvaluationResult(value: unknown): EvaluationResult {
  const result = paramRecord(value);
  if (result?.status === 'failed' || result?.status === 'pending') {
    const { status, message, code } = result;
    if (typeof message === 'string' && (code === undefined || typeof code === 'string')) {
      return code === undefined ? { status, message } : { status, message, code };
    }
  }
  if (result?.status === 'ok') {
    const { sourceHash, meshes } = result;
    const records = paramRecord(result.records);
    if (typeof sourceHash === 'string' && records && Array.isArray(meshes)) {
      const validated: EvaluationMesh[] = [];
      const names = new Set<string>();
      for (const mesh of meshes) {
        if (!isMesh(mesh) || names.has(mesh.name)) throw new Error('Invalid IFCX evaluator mesh');
        names.add(mesh.name);
        validated.push(mesh);
      }
      return { status: 'ok', sourceHash, records, meshes: validated };
    }
  }
  throw new Error('Invalid IFCX evaluator result');
}

/** Change the extraction edges for this occurrence only, leaving composition intact. */
export function applyEvaluatedMeshes(
  scene: EvaluatedScene,
  composed: ReadonlyMap<string, ComposedNode>,
  owner: ComposedNode,
  outputDigest: unknown,
  meshes: readonly EvaluationMesh[],
): void {
  const digests = paramRecord(outputDigest);
  const children = new Map(owner.children);
  const bakedEdges = new Map<string, ComposedNode>();
  for (const [name, child] of owner.children) {
    if (digests && Object.hasOwn(digests, name) && typeof digests[name] === 'string' && child.attributes.has(PARAM_BAKED)) {
      bakedEdges.set(name, child);
    }
  }
  for (const { name } of meshes) {
    if (children.has(name) && !bakedEdges.has(name)) {
      throw new Error(`Evaluated IFCX mesh would replace authored child ${name}`);
    }
  }
  for (const mesh of meshes) {
    const previous = bakedEdges.get(mesh.name);
    bakedEdges.delete(mesh.name);
    const attributes = new Map<string, unknown>();
    for (const key of PRESENTATION) {
      if (previous?.attributes.has(key)) attributes.set(key, previous.attributes.get(key));
    }
    // A new envelope has no stored visibility to copy; the bake says it is hidden.
    if (mesh.invisible && !attributes.has(ATTR.VISIBILITY)) attributes.set(ATTR.VISIBILITY, { visibility: 'invisible' });
    // Use an extraction-only identity so a shared baked node stays addressable.
    const prefix = `\0ifcx-param:${JSON.stringify([owner.path, mesh.name])}:`;
    let index = 0;
    while (composed.has(prefix + index)) index++;
    const path = prefix + index;
    const child: ComposedNode = { path, attributes, children: new Map() };
    children.set(mesh.name, child);
    scene.meshes.set(child, mesh);
  }
  for (const name of bakedEdges.keys()) children.delete(name);
  scene.edges.set(owner, children);
}
