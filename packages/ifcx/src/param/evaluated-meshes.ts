/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ATTR, type ComposedNode } from '../types.js';
import type { EvaluatedScene, EvaluationMesh, EvaluationResult } from './evaluator.js';
import { PARAM_BAKED, paramRecord } from './inputs-hash.js';

export const PRESENTATION = [ATTR.TRANSFORM, ATTR.VISIBILITY, ATTR.DIFFUSE_COLOR, ATTR.OPACITY];

// The profile identifies representation families. The evaluation's records
// identify individual children within them (ifcx-param, Material partition).
export function matchesRecordedOutputs(names: readonly string[], records: Readonly<Record<string, unknown>>) {
  const remaining = new Set(names);
  if (records.envelopes !== undefined) {
    const envelopes = paramRecord(records.envelopes);
    if (!envelopes) return false;
    const ids = Object.keys(envelopes);
    if (!ids.length) return false;
    for (const id of ids) {
      if (!remaining.delete('Clearance.' + id)) return false;
    }
  }
  // Older adapters can supply presentation metadata without a record set.
  if (records.representations === undefined) {
    // An envelope list is still authoritative when Body records are absent.
    return records.envelopes === undefined || [...remaining].every(name => !/^Clearance(?:[.@]|$)/.test(name));
  }
  const representations = paramRecord(records.representations);
  if (!representations) return false;
  for (const [key, list] of Object.entries(representations)) {
    if (!Array.isArray(list) || !list.length) return false;
    const parts = new Set<string | undefined>();
    for (const value of list) {
      const record = paramRecord(value);
      if (!record || (record.part !== undefined && typeof record.part !== 'string')) return false;
      parts.add(record.part);
    }
    // One part stays under its unsuffixed representation key.
    if (parts.size === 1) {
      if (!remaining.delete(key)) return false;
    } else {
      for (const part of parts) {
        if (!part || !remaining.delete(key + '.' + part)) return false;
      }
    }
  }
  return remaining.size === 0;
}

export function representationName(output: string) {
  return output.split(/[.@]/, 1)[0];
}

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
    && ((vertexCount >= 3 && indices.length >= 3)
      || (representationName(mesh.name) === 'Body' && vertexCount === 0 && indices.length === 0))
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
    const { sourceHash, meshes, bakeProfileDigest } = result;
    if (bakeProfileDigest !== undefined && typeof bakeProfileDigest !== 'string') throw new Error('Invalid IFCX evaluator profile digest');
    const records = paramRecord(result.records);
    if (typeof sourceHash === 'string' && records && Array.isArray(meshes)) {
      const validated: EvaluationMesh[] = [];
      const names = new Set<string>();
      for (const mesh of meshes) {
        if (!isMesh(mesh) || names.has(mesh.name)) throw new Error('Invalid IFCX evaluator mesh');
        names.add(mesh.name);
        validated.push(mesh);
      }
      return { status: 'ok', sourceHash, ...(bakeProfileDigest !== undefined && { bakeProfileDigest }), records, meshes: validated };
    }
  }
  throw new Error('Invalid IFCX evaluator result');
}

/** The children of an occurrence that its record names as evaluated, by edge. An evaluation replaces these and no other. */
export function recordedBakes(owner: ComposedNode, outputDigest: unknown): Map<string, ComposedNode> {
  const digests = paramRecord(outputDigest);
  return new Map([...owner.children].filter(([name, child]) =>
    digests && Object.hasOwn(digests, name) && typeof digests[name] === 'string' && child.attributes.has(PARAM_BAKED)));
}

/** Map each evaluated child name to the material node path its first record names. */
function recordedMaterials(records?: Readonly<Record<string, unknown>>): Map<string, string> {
  const result = new Map<string, string>();
  const representations = paramRecord(records?.representations);
  if (!representations) return result;
  for (const [key, list] of Object.entries(representations)) {
    if (!Array.isArray(list) || !list.length) continue;
    const parts = new Map<string | undefined, string | undefined>();
    for (const value of list) {
      const record = paramRecord(value);
      if (!record) continue;
      const part = typeof record.part === 'string' ? record.part : undefined;
      if (!parts.has(part)) {
        const ref = paramRecord(record.material)?.ref;
        parts.set(part, typeof ref === 'string' ? ref : undefined);
      }
    }
    const split = parts.size > 1;
    for (const [part, ref] of parts) {
      if (!ref) continue;
      result.set(split && part ? `${key}.${part}` : key, ref);
    }
  }
  return result;
}

/** Change the extraction edges for this occurrence only, leaving composition intact. */
export function applyEvaluatedMeshes(
  scene: EvaluatedScene,
  composed: ReadonlyMap<string, ComposedNode>,
  owner: ComposedNode,
  outputDigest: unknown,
  meshes: readonly EvaluationMesh[],
  records?: Readonly<Record<string, unknown>>,
  materialNodes: ReadonlyMap<string, ComposedNode> = composed,
): void {
  const children = new Map(owner.children);
  const bakedEdges = recordedBakes(owner, outputDigest);
  const materials = recordedMaterials(records);
  for (const { name } of meshes) {
    if (children.has(name) && !bakedEdges.has(name)) {
      throw new Error(`Evaluated IFCX mesh would replace authored child ${name}`);
    }
  }
  function presentation(previous?: ComposedNode) {
    const attributes = new Map<string, unknown>();
    for (const key of PRESENTATION) {
      if (previous?.attributes.has(key)) attributes.set(key, previous.attributes.get(key));
    }
    return attributes;
  }
  // Keep a presentation-only copy of a non-leaf bake at its original path.
  // The graph uses that path for root discovery. Dropping it would re-root
  // the old subtree and render its products without the occurrence transform.
  function retainSubtree(previous: ComposedNode, replacement?: ComposedNode): ComposedNode {
    const attributes = presentation(previous);
    const nested = new Map(previous.children);
    if (replacement) nested.set(replacement.path, replacement);
    return { path: previous.path, attributes, children: nested };
  }
  for (const mesh of meshes) {
    const previous = bakedEdges.get(mesh.name);
    bakedEdges.delete(mesh.name);
    const leafPrevious = previous?.children.size ? undefined : previous;
    const attributes = presentation(leafPrevious);
    const materialPath = materials.get(mesh.name);
    const materialNode = materialPath ? materialNodes.get(materialPath) : undefined;
    if (materialNode) {
      const prevMaterial = leafPrevious?.inherits?.material;
      const materialChanged = typeof prevMaterial === 'string' && prevMaterial !== materialPath;
      for (const key of [ATTR.DIFFUSE_COLOR, ATTR.OPACITY] as const) {
        if (materialChanged) {
          if (materialNode.attributes.has(key)) attributes.set(key, materialNode.attributes.get(key));
          else attributes.delete(key);
        } else if (!attributes.has(key) && materialNode.attributes.has(key)) {
          attributes.set(key, materialNode.attributes.get(key));
        }
      }
    }
    // A new envelope has no stored visibility to copy; the bake says it is hidden.
    if (mesh.invisible && !previous?.attributes.has(ATTR.VISIBILITY)) attributes.set(ATTR.VISIBILITY, { visibility: 'invisible' });
    // Use an extraction-only identity so a shared baked node stays addressable.
    const prefix = `\0ifcx-param:${JSON.stringify([owner.path, mesh.name])}:`;
    let index = 0;
    while (composed.has(prefix + index) || previous?.children.has(prefix + index)) index++;
    const path = prefix + index;
    const child: ComposedNode = { path, attributes, children: new Map() };
    children.set(mesh.name, previous?.children.size ? retainSubtree(previous, child) : child);
    scene.meshes.set(child, mesh);
  }
  for (const [name, previous] of bakedEdges) {
    if (previous.children.size) children.set(name, retainSubtree(previous));
    else children.delete(name);
  }
  scene.edges.set(owner, children);
}
