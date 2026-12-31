/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expandTypeNamesToDescendants } from '@ifc-lite/data';
import { INTAKE_LIMITS, type IntakeLimits } from '../intake.js';
import { ATTR, type ComposedNode } from '../types.js';
import {
  bakedDigest, bakedPath, MAX_CARRIER_WORK, missingReferences, ownOpinions, renderedAttributes, renderMasksOf,
} from './carrier.js';
import { representationName } from './evaluated-meshes.js';
import type { EvaluationMesh } from './evaluator.js';
import { CarrierError, PARAM_BAKED, PARAM_DERIVED, paramRecord } from './inputs-hash.js';
import { JcsError } from './jcs.js';

let products: ReadonlySet<string> | undefined;
function isProduct(node: ComposedNode) {
  const code = paramRecord(node.attributes.get(ATTR.CLASS))?.code;
  if (typeof code !== 'string') return false;
  products ??= new Set(expandTypeNamesToDescendants(['IfcProduct'], 'IFC4X3'));
  return products.has(code.toUpperCase());
}

// Output digests cover the listed node, never its children. Walk all geometry
// owned by this occurrence, stopping at separate IFC products.
export function checkOutputEdges(node: ComposedNode, outputs: Record<string, unknown>, legacy: boolean) {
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

const MATERIAL_PRESENTATION: ReadonlySet<string> = new Set([ATTR.DIFFUSE_COLOR, ATTR.OPACITY]);

function isMaterialPresentationAllowed(edge: string, parent: ComposedNode, key: string): boolean {
  return edge === 'material' && parent.attributes.has(ATTR.MATERIAL) && MATERIAL_PRESENTATION.has(key);
}

/** True when every inherited rendered attribute on `child` comes strictly from its `material` node's colour/opacity. */
function hasNonMaterialInheritedOutput(child: ComposedNode, scene: ReadonlyMap<string, ComposedNode>, keys: ReadonlySet<string> | undefined): boolean {
  if (!child.inherits) return false;
  const materialPath = child.inherits.material;
  const materialNode = materialPath ? scene.get(materialPath) : undefined;
  for (const key of renderedAttributes) {
    if (!child.attributes.has(key) || keys?.has(key)) continue;
    if (materialNode && isMaterialPresentationAllowed('material', materialNode, key) && materialNode.attributes.has(key)) {
      continue;
    }
    return true;
  }
  return false;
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
    for (const [edge, path] of Object.entries(node.inherits ?? {})) {
      if (--remaining < 0) return false;
      const parent = scene.get(path);
      if (!parent || missingReferences.has(parent)) return false;
      // A depth-limited composer can omit a presentation opinion that is
      // visible on a later-completed ancestor. A local mask still wins.
      // Colour and opacity on the direct `material` node are legitimate material appearance.
      if (renderedAttributes.some(key => !keys?.has(key) && parent.attributes.has(key)
        && !(node === child && isMaterialPresentationAllowed(edge, parent, key)))) return false;
      for (const key of renderMasksOf(parent) ?? []) {
        if (--remaining < 0) return false;
        if (!keys?.has(key)) return false;
      }
      stack.push({ node: parent, leaving: false });
    }
  }
  return true;
}

/** The points of one baked node, and of one file. Intake counts each file before composition; this counts the scene. */
type PointLimits = IntakeLimits['limitMesh'];

interface VerifiedChild {
  digest: string;
  topology: ReturnType<typeof storedTopology>;
  /** Part of what is drawn comes from a template, which the digest names but does not cover. */
  inheritedOutput: boolean;
  /** A template is missing, so what it would add is unknown. */
  incomplete: boolean;
}

/** What the digest of a baked node covers: its own attributes without the marker, and its own `inherits`. */
function digestPayload(child: ComposedNode): { attributes: Record<string, unknown>; inherits: Record<string, string> } {
  const own = ownOpinions(child);
  // Composition omits authored nulls from the visible map. Recreate
  // only own opinions so an inherited mask never enters the digest.
  const attributes = Object.fromEntries(
    [...(own?.keys ?? child.attributes.keys())].filter(key => key !== PARAM_BAKED)
      .map(key => [key, child.attributes.get(key) ?? null]),
  );
  return { attributes, inherits: own?.inherits ?? {} };
}

function digestOf(child: ComposedNode): string {
  try {
    return bakedDigest(digestPayload(child));
  } catch (error) {
    // A value without a canonical form, such as 1e400, has no digest, so no stamp can match it.
    if (error instanceof JcsError) throw new CarrierError('outputDigest', child.path);
    throw error;
  }
}

function childVerifier(scene: ReadonlyMap<string, ComposedNode>, limits: PointLimits) {
  const cache = new Map<ComposedNode, VerifiedChild>();
  const counted = new Set<ComposedNode>();
  let filePoints = 0;
  return (child: ComposedNode): VerifiedChild => {
    const known = cache.get(child);
    if (known) return known;
    // Count before hashing, so an oversized payload is never canonicalised.
    // Count a child once even if verification then fails, so a revisit cannot
    // charge its points twice and a failed child still consumes the file budget.
    const points = paramRecord(child.attributes.get(ATTR.MESH))?.points;
    const count = Array.isArray(points) ? points.length : 0;
    if (!counted.has(child)) {
      if (count > limits.node || filePoints + count > limits.file) throw new CarrierError('limitMesh', child.path);
      filePoints += count;
      counted.add(child);
    }
    const keys = ownOpinions(child)?.keys;
    if (child.inherits && !keys) throw new CarrierError('unverified', child.path);
    const verified = {
      digest: digestOf(child),
      topology: storedTopology(child.attributes.get(ATTR.MESH)),
      inheritedOutput: hasNonMaterialInheritedOutput(child, scene, keys),
      incomplete: !completeBakeTemplates(child, scene),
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

/** The digests a node's baked children have to match: the record's, or without a record their own markers. */
function expectedOutputs(node: ComposedNode, defer: (check: () => void) => void): Record<string, unknown> {
  if (!node.attributes.has(PARAM_DERIVED)) {
    return Object.fromEntries([...node.children].filter(([, child]) => child.attributes.has(PARAM_BAKED))
      .map(([name, child]) => [name, paramRecord(child.attributes.get(PARAM_BAKED))?.outputDigest]));
  }
  const stamp = paramRecord(node.attributes.get(PARAM_DERIVED));
  if (!stamp) throw new CarrierError('invalidStamp', node.path);
  // Legacy stamps omitted the language. An explicit unknown version cannot
  // be interpreted or refreshed by the v1 evaluator.
  const legacy = stamp.language === undefined;
  if (!legacy && stamp.language !== 'ifcx-param/1.0') throw new CarrierError('unverified', node.path);
  const outputs = paramRecord(stamp.outputDigest);
  if (!outputs) throw new CarrierError('outputDigest', node.path);
  defer(() => checkOutputEdges(node, outputs, legacy));
  return outputs;
}

type ChildVerifier = ReturnType<typeof childVerifier>;

function verifyOutput(node: ComposedNode, name: string, expected: unknown, verifyChild: ChildVerifier): VerifiedChild {
  const child = node.children.get(name);
  // The marker and the path name the digest, so a wrong one shows without hashing the mesh.
  if (!child || typeof expected !== 'string' || paramRecord(child.attributes.get(PARAM_BAKED))?.outputDigest !== expected
      || child.path !== bakedPath(expected)) {
    throw new CarrierError('outputDigest', name);
  }
  const verified = verifyChild(child);
  if (verified.digest !== expected) throw new CarrierError('outputDigest', name);
  return verified;
}

/**
 * What is wrong with one output of a node, for a reader that keeps the others when `checkBakedNodes` finds an error. It
 * is `usable` when the stored bytes match their digest and only a template is missing.
 */
export function outputFaultReader(verifyChild: ChildVerifier) {
  return (node: ComposedNode, name: string, expected: unknown): { error: CarrierError; usable: boolean } | undefined => {
    try {
      const { inheritedOutput, incomplete } = verifyOutput(node, name, expected, verifyChild);
      return inheritedOutput || incomplete ? { error: new CarrierError('unverified', name), usable: !inheritedOutput } : undefined;
    } catch (error) {
      if (error instanceof CarrierError) return { error, usable: false };
      throw error;
    }
  };
}

function checkNode(node: ComposedNode, verifyChild: ChildVerifier): BakedNodeCheck {
  let unfinished: CarrierError | undefined;
  // A mismatch ends the check. A check that cannot finish waits, so it never hides a mismatch in a later output.
  const defer = (check: () => void): void => {
    try {
      check();
    } catch (error) {
      if (!(error instanceof CarrierError) || error.code === 'outputDigest') throw error;
      unfinished ??= error;
    }
  };
  let emptyOutput = false;
  let inheritedOutput = false;
  for (const [name, expected] of Object.entries(expectedOutputs(node, defer))) {
    defer(() => {
      const verified = verifyOutput(node, name, expected, verifyChild);
      if (verified.inheritedOutput || verified.incomplete) inheritedOutput = true;
      if (verified.topology === 'invalid' || (verified.topology === 'empty' && representationName(name) !== 'Body')) emptyOutput = true;
    });
  }
  if (unfinished) throw unfinished;
  if (inheritedOutput) throw new CarrierError('unverified', node.path);
  return { emptyOutput };
}

/**
 * The one baked-node verifier. For every node with a derived record or baked children, recompute
 * each baked child's digest and compare it with the child's path, its marker and the record, if
 * there is one. This shows that the stored bytes agree with their stamps, not that the geometry
 * follows from the inputs: only an evaluator can tell. The result is keyed by the node that shows
 * the geometry, in scene order.
 */
export function checkBakedNodes(
  scene: ReadonlyMap<string, ComposedNode>,
  limits: PointLimits = INTAKE_LIMITS.limitMesh,
): Map<ComposedNode, BakedNodeCheck> {
  return checkNodes(scene, childVerifier(scene, limits));
}

/** Retrying individual outputs must share the original file budget and verified children. */
export function checkExportBakes(scene: ReadonlyMap<string, ComposedNode>, limits: PointLimits = INTAKE_LIMITS.limitMesh) {
  const verifyChild = childVerifier(scene, limits);
  return { bakes: checkNodes(scene, verifyChild), faultOf: outputFaultReader(verifyChild) };
}

function checkNodes(scene: ReadonlyMap<string, ComposedNode>, verifyChild: ChildVerifier) {
  const checks = new Map<ComposedNode, BakedNodeCheck>();
  const recorded = new Set<ComposedNode>();
  for (const node of scene.values()) {
    if (node.attributes.has(PARAM_DERIVED)) for (const child of node.children.values()) recorded.add(child);
  }
  for (const node of scene.values()) {
    if (!node.attributes.has(PARAM_DERIVED)) {
      // A node without a class that only holds bakes for the occurrences elsewhere adds nothing to their checks.
      const known = node.attributes.has(ATTR.CLASS) ? undefined : recorded;
      if (![...node.children.values()].some(child => child.attributes.has(PARAM_BAKED) && !known?.has(child))) continue;
    }
    try {
      checks.set(node, checkNode(node, verifyChild));
    } catch (error) {
      if (!(error instanceof CarrierError)) throw error;
      checks.set(node, { error, emptyOutput: false });
    }
  }
  return checks;
}

export function hasBakedChildren(node: ComposedNode): boolean {
  for (const child of node.children.values()) if (child.attributes.has(PARAM_BAKED)) return true;
  return false;
}

/**
 * Whether the evaluated meshes have the output digests of the verified bake: the digest of each stored node with
 * the evaluated mesh and visibility in it. An evaluator may leave out an empty output, so those do not count.
 */
export function matchesStoredOutputs(owner: ComposedNode, outputDigest: unknown, meshes: readonly EvaluationMesh[]): boolean {
  const stored = new Map(Object.entries(paramRecord(outputDigest) ?? {}));
  for (const { name, positions, indices, invisible } of meshes) {
    if (!positions.length) continue;
    const child = owner.children.get(name);
    if (!child || !stored.has(name)) return false;
    const { attributes, inherits } = digestPayload(child);
    const points = Array.from({ length: positions.length / 3 }, (_, i) => [...positions.subarray(i * 3, i * 3 + 3)]);
    attributes[ATTR.MESH] = { ...paramRecord(attributes[ATTR.MESH]), points, faceVertexIndices: [...indices] };
    if (invisible) attributes[ATTR.VISIBILITY] = { visibility: 'invisible' };
    else if (invisible === false && paramRecord(attributes[ATTR.VISIBILITY])?.visibility === 'invisible') delete attributes[ATTR.VISIBILITY];
    if (bakedDigest({ attributes, inherits }) !== stored.get(name)) return false;
    stored.delete(name);
  }
  return [...stored.keys()].every(name => {
    const points = paramRecord(owner.children.get(name)?.attributes.get(ATTR.MESH))?.points;
    return Array.isArray(points) && !points.length;
  });
}
