/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expandTypeNamesToDescendants } from '@ifc-lite/data';
import { ATTR, type ComposedNode } from '../types.js';
import {
  bakedIdentity, MAX_CARRIER_WORK, missingReferences, ownOpinions, renderedAttributes, renderMasksOf,
} from './carrier.js';
import { representationName } from './evaluated-meshes.js';
import { CarrierError, PARAM_BAKED, PARAM_DERIVED, paramRecord } from './inputs-hash.js';

let products: ReadonlySet<string> | undefined;
function isProduct(node: ComposedNode) {
  const code = paramRecord(node.attributes.get(ATTR.CLASS))?.code;
  if (typeof code !== 'string') return false;
  products ??= new Set(expandTypeNamesToDescendants(['IfcProduct'], 'IFC4X3'));
  return products.has(code.toUpperCase());
}

// Output digests cover the listed node, never its children. Walk all geometry
// owned by this occurrence, stopping at separate IFC products.
function checkOutputEdges(node: ComposedNode, outputs: Record<string, unknown>, legacy: boolean) {
  if (node.attributes.has(ATTR.MESH)) throw new CarrierError('outputDigest', node.path);
  const visited = new Set([node]);
  const queue = [node];
  let work = 0;
  for (const parent of queue) {
    for (const [name, child] of parent.children) {
      if (++work > MAX_CARRIER_WORK) throw new CarrierError('unverified', node.path);
      const listed = parent === node && Object.hasOwn(outputs, name);
      if (!listed && !child.attributes.has(PARAM_BAKED) && isProduct(child)) continue;
      // Unversioned carriers can include independent authored detail alongside
      // the baked edges. Only their marked and listed outputs belong to the bake.
      if (legacy && parent === node && !listed && !child.attributes.has(PARAM_BAKED)
          && !child.attributes.has(ATTR.CLASS) && !child.children.size && !['Body', 'Clearance'].includes(representationName(name))) continue;
      // Check each edge before deduplicating shared subtrees. A second edge
      // to a verified mesh cannot borrow the first edge's digest.
      if (!listed && (child.attributes.has(PARAM_BAKED) || child.attributes.has(ATTR.MESH))) {
        throw new CarrierError('outputDigest', name);
      }
      if (visited.has(child)) continue;
      visited.add(child);
      queue.push(child);
    }
  }
}

// A digest can address a point list without a drawable face. Validate the
// stored topology once per composed child, independently of its authored hash.
function storedTopology(value: unknown): 'empty' | 'faces' | 'invalid' {
  const mesh = paramRecord(value);
  const points = mesh?.points;
  const indices = mesh?.faceVertexIndices;
  const counts = mesh?.faceVertexCounts;
  const triangles = counts === undefined || (Array.isArray(counts) && !counts.length);
  if (triangles && Array.isArray(points) && !points.length && Array.isArray(indices) && !indices.length)
    return 'empty';
  if (!Array.isArray(points) || points.length < 3 || !Array.isArray(indices) || indices.length < 3) return 'invalid';
  if (!points.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))) return 'invalid';
  if (!indices.every(i => Number.isInteger(i) && i >= 0 && i < points.length)) return 'invalid';
  if (triangles) return indices.length % 3 === 0 ? 'faces' : 'invalid';
  if (!Array.isArray(counts)) return 'invalid';
  let remaining = indices.length;
  for (const count of counts) {
    if (!Number.isInteger(count) || count < 3 || count > remaining) return 'invalid';
    remaining -= count;
  }
  return remaining === 0 ? 'faces' : 'invalid';
}

// An absent template can hide placement or visibility even if the mesh is
// local. Standalone composition creates stubs, federation omits missing nodes.
function completeBakeTemplates(child: ComposedNode, scene: ReadonlyMap<string, ComposedNode>) {
  if (!child.inherits) return true;
  const keys = ownOpinions(child)?.keys;
  const active = new Set<ComposedNode>();
  const complete = new Set<ComposedNode>();
  const stack = [{ node: child, leaving: false }];
  let remaining = MAX_CARRIER_WORK;
  while (stack.length) {
    const { node, leaving } = stack.pop()!;
    if (leaving) {
      active.delete(node);
      complete.add(node);
      continue;
    }
    if (complete.has(node)) continue;
    if (active.has(node)) return false;
    active.add(node);
    stack.push({ node, leaving: true });
    for (const path of Object.values(node.inherits ?? {})) {
      if (--remaining < 0) return false;
      const parent = scene.get(path);
      if (!parent || missingReferences.has(parent)) return false;
      // A depth-limited composer can omit a presentation opinion that is
      // visible on a later-completed ancestor. A local mask still wins.
      if (renderedAttributes.some(key => !keys?.has(key) && parent.attributes.has(key))) return false;
      for (const key of renderMasksOf(parent) ?? []) {
        if (--remaining < 0) return false;
        if (!keys?.has(key)) return false;
      }
      stack.push({ node: parent, leaving: false });
    }
  }
  return true;
}

/** `limitMesh` of the ifcx-param resource profile: the points of one baked node, and of one file. */
const MAX_NODE_POINTS = 1_000_000;
const MAX_FILE_POINTS = 50_000_000;

interface VerifiedChild {
  digest: string;
  path: string;
  topology: ReturnType<typeof storedTopology>;
  templatesComplete: boolean;
}

function childVerifier(scene: ReadonlyMap<string, ComposedNode>) {
  const cache = new Map<ComposedNode, VerifiedChild>();
  let filePoints = 0;
  return (child: ComposedNode): VerifiedChild => {
    const known = cache.get(child);
    if (known) return known;
    // Count before hashing, so an oversized payload is never canonicalised.
    const points = paramRecord(child.attributes.get(ATTR.MESH))?.points;
    const count = Array.isArray(points) ? points.length : 0;
    if (count > MAX_NODE_POINTS || filePoints + count > MAX_FILE_POINTS) throw new CarrierError('limitMesh', child.path);
    filePoints += count;
    const opinions = ownOpinions(child);
    const keys = opinions?.keys;
    if (child.inherits && !keys) throw new CarrierError('unverified', child.path);
    // Composition omits authored nulls from the visible map. Recreate
    // only own opinions so an inherited mask never enters the digest.
    const attributes = Object.fromEntries(
      [...(keys ?? child.attributes.keys())].filter(key => key !== PARAM_BAKED)
        .map(key => [key, child.attributes.get(key) ?? null]),
    );
    const verified = {
      ...bakedIdentity({ attributes, inherits: opinions?.inherits ?? {} }),
      topology: storedTopology(child.attributes.get(ATTR.MESH)),
      templatesComplete: completeBakeTemplates(child, scene),
    };
    cache.set(child, verified);
    return verified;
  };
}

export interface BakedNodeCheck {
  /** `outputDigest` when a digest, marker, path or edge disagrees. `unverified` and `limitMesh` when the check could not finish. */
  error?: CarrierError;
  /** A listed output has no usable faces where its representation needs them. */
  emptyOutput: boolean;
}

function checkNode(node: ComposedNode, verifyChild: ReturnType<typeof childVerifier>): BakedNodeCheck {
  const stamp = paramRecord(node.attributes.get(PARAM_DERIVED));
  if (!stamp) throw new CarrierError('invalidStamp', node.path);
  // Legacy stamps omitted the language. An explicit unknown version cannot
  // be interpreted or refreshed by the v1 evaluator.
  const legacy = stamp.language === undefined;
  if (!legacy && stamp.language !== 'ifcx-param/1.0') throw new CarrierError('unverified', node.path);
  const outputs = paramRecord(stamp.outputDigest);
  if (!outputs) throw new CarrierError('outputDigest', node.path);
  checkOutputEdges(node, outputs, legacy);
  let emptyOutput = false;
  let inheritedOutput = false;
  for (const [name, expected] of Object.entries(outputs)) {
    const child = node.children.get(name);
    if (!child || paramRecord(child.attributes.get(PARAM_BAKED))?.outputDigest !== expected) {
      throw new CarrierError('outputDigest', name);
    }
    const { digest, path, topology, templatesComplete } = verifyChild(child);
    // A template path does not pin the values it contributes to extraction.
    // Check all digests before reporting incomplete verification.
    const keys = ownOpinions(child)?.keys;
    if (!templatesComplete
        || (child.inherits && renderedAttributes.some(key => child.attributes.has(key) && !keys?.has(key)))) {
      inheritedOutput = true;
    }
    if (topology === 'invalid' || (topology === 'empty' && representationName(name) !== 'Body')) emptyOutput = true;
    if (digest !== expected || path !== child.path) throw new CarrierError('outputDigest', name);
  }
  if (inheritedOutput) throw new CarrierError('unverified', node.path);
  return { emptyOutput };
}

/**
 * The one baked-node verifier. For every node with a derived record, recompute
 * each baked child's digest and compare it with the child's path, its marker
 * and the record. This shows that the stored bytes agree with their stamps, not
 * that the geometry follows from the inputs: only an evaluator can tell.
 */
export function checkBakedNodes(scene: ReadonlyMap<string, ComposedNode>): Map<ComposedNode, BakedNodeCheck> {
  const verifyChild = childVerifier(scene);
  const checks = new Map<ComposedNode, BakedNodeCheck>();
  for (const node of scene.values()) {
    if (!node.attributes.has(PARAM_DERIVED)) continue;
    try {
      checks.set(node, checkNode(node, verifyChild));
    } catch (error) {
      if (!(error instanceof CarrierError)) throw error;
      checks.set(node, { error, emptyOutput: false });
    }
  }
  return checks;
}
