// SPDX-License-Identifier: MPL-2.0
import { expandTypeNamesToDescendants } from '@ifc-lite/data';
import { uuidV5 } from '@ifc-lite/encoding';
import { ATTR, type ComposedNode } from '../types.js';
import { CarrierError, PARAM_BAKED, PARAM_REF, paramRecord, sha256Digest } from './inputs-hash.js';
import { jcsCanonicalBytes, jcsCanonicalString } from './jcs.js';
import { PRESENTATION, representationName } from './evaluated-meshes.js';
import { IDENTITY_NAMESPACE } from './generated-use.js';

// Keep provenance private and scoped to the lifetime of the composed node.
// Equal values are still separate opinions, so comparing values loses information.
export const missingReferences = new WeakSet<ComposedNode>();
interface Opinions {
  keys: Set<string>;
  inherits: Record<string, string>;
}
const own = new WeakMap<object, Opinions>();
const renderMasks = new WeakMap<ComposedNode, Set<string>>();
const maskedInputs = new WeakMap<ComposedNode, Set<string>>();
export function rememberOwn(node: object, pre: {
  attributes: Record<string, unknown>;
  inherits: Record<string, string | null>;
}) {
  const edges = Object.entries(pre.inherits).filter((e): e is [string, string] => !!e[1]);
  if (!edges.length && !Object.hasOwn(pre.attributes, PARAM_BAKED)) return;
  own.set(node, {
    keys: new Set(Object.keys(pre.attributes)),
    inherits: Object.fromEntries(edges),
  });
}
export function transferOwn(source: object, target: ComposedNode, removed?: Set<string>) {
  if (removed) {
    const masks = [...removed].filter(key => resolved.test(key));
    if (masks.length) maskedInputs.set(target, new Set(masks));
  }
  // Keep masks even on leaf templates. A depth-limited child may not have
  // received them, and the composed template no longer has the null values.
  if (removed) {
    const presentation = [...removed].filter(key => key.startsWith('usd::') || renderedAttributes.some(attr => attr === key));
    if (presentation.length) renderMasks.set(target, new Set(presentation));
  }
  const opinions = own.get(source);
  if (opinions) own.set(target, opinions);
}

const MAX_CARRIER_WORK = 65_536;
const resolved = /^ifcxparam::(?:ref$|row$|catalog$|(?:value|slot|bind)::)/;
export function carrier(node: ComposedNode, scene: ReadonlyMap<string, ComposedNode>) {
  const keys = own.get(node)?.keys;
  const masked = maskedInputs.get(node)?.values().next().value;
  if (masked) throw new CarrierError('nullValue', masked);
  if (!node.inherits) return { attributes: node.attributes };
  let type: ComposedNode | undefined;
  // Composition breaks cycles with stubs. Only a completed branch can be
  // reused safely: a back edge means the inherited values may be incomplete.
  const active = new Set<ComposedNode>();
  const authors = new Map<ComposedNode, Map<string, ComposedNode>>();
  const stack = [{ current: node, leaving: false }];
  let work = 0;
  while (stack.length) {
    const { current, leaving } = stack.pop()!;
    if (!leaving) {
      if (authors.has(current)) continue;
      if (active.has(current)) throw new CarrierError('unverified', current.path);
      active.add(current);
      stack.push({ current, leaving: true });
      for (const [edge, path] of Object.entries(current.inherits ?? {})) {
        if (++work > MAX_CARRIER_WORK) throw new CarrierError('unverified', node.path);
        const parent = scene.get(path);
        if (current === node && edge.endsWith('Type')) {
          if (type || !parent || missingReferences.has(parent)) throw new CarrierError('invalidTypeEdge', edge);
          type = parent;
        }
        if (!parent || missingReferences.has(parent)) throw new CarrierError('unverified', path);
        stack.push({ current: parent, leaving: false });
      }
      continue;
    }
    active.delete(current);
    // Completed parents identify the author of each inherited input. Two
    // branches may carry one opinion, even though distinct authors conflict.
    const supplied = new Map<string, ComposedNode>();
    const direct = new Set<ComposedNode>();
    for (const path of Object.values(current.inherits ?? {})) {
      const parent = scene.get(path)!;
      // A truncated composition may have missed an inherited removal too.
      for (const key of maskedInputs.get(parent) ?? []) {
        if (++work > MAX_CARRIER_WORK) throw new CarrierError('unverified', node.path);
        if (!current.attributes.has(key) && !maskedInputs.get(current)?.has(key)) {
          throw new CarrierError('unverified', current.path);
        }
      }
      for (const key of parent.attributes.keys()) {
        if (++work > MAX_CARRIER_WORK) throw new CarrierError('unverified', node.path);
        if (!resolved.test(key)) continue;
        // Federated composition may stop at its depth limit, then finish
        // the parent in a later pass without updating its earlier consumer.
        if (!current.attributes.has(key)) {
          if (maskedInputs.get(current)?.has(key)) continue;
          throw new CarrierError('unverified', current.path);
        }
        const author = authors.get(parent)?.get(key) ?? parent;
        if (direct.has(parent) || (supplied.has(key) && supplied.get(key) !== author))
          throw new CarrierError('inheritsConflict', key);
        supplied.set(key, author);
      }
      direct.add(parent);
    }
    // Own opinions supersede inherited authors for downstream consumers.
    for (const key of supplied.keys()) if (own.get(current)?.keys.has(key)) supplied.delete(key);
    authors.set(current, supplied);
  }
  if (!keys) throw new CarrierError('unverified', node.path);
  if (
    type?.attributes.has(PARAM_REF) &&
    keys.has(PARAM_REF) &&
    jcsCanonicalString(type.attributes.get(PARAM_REF)) !== jcsCanonicalString(node.attributes.get(PARAM_REF))
  ) {
    throw new CarrierError('typeOverride', PARAM_REF);
  }
  // inputsHash covers composed attributes. A non-type edge can supply the
  // pin but cannot authorize a value for evaluation (value-resolution, Composition).
  const unsupported = [...node.attributes.keys()].some(key =>
    resolved.test(key) && key !== PARAM_REF && !keys.has(key) && !type?.attributes.has(key));
  return { attributes: node.attributes, typedOwn: type ? keys : undefined, unsupported };
}

export function bakedIdentity(payload: {
  attributes: Record<string, unknown>;
  inherits: Record<string, string>;
}) {
  const digest = sha256Digest(jcsCanonicalBytes(payload));
  return { digest, path: uuidV5(IDENTITY_NAMESPACE, 'baked/' + digest) };
}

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

function verifiedDependencies(dependencies: Record<string, unknown> | undefined) {
  if (!dependencies?.definition || !paramRecord(dependencies.uses) || !paramRecord(dependencies.packages)) return false;
  for (const [key, value] of Object.entries(dependencies)) {
    if (key === 'definition') continue;
    if (!['uses', 'packages', 'meshes'].includes(key)) return false;
    const entries = paramRecord(value);
    if (!entries || Object.keys(entries).length) return false;
  }
  return true;
}

export interface BakeProfile {
  allowed: readonly string[];
  required: readonly string[];
  requiredEnvelopes: readonly string[];
}

export function matchesProfile(outputs: readonly string[], profile: BakeProfile) {
  const names = new Set(outputs.map(representationName));
  if (![...names].every(name => profile.allowed.includes(name))
      || !profile.required.every(name => names.has(name))) return false;
  if (!profile.requiredEnvelopes.length) return true;
  const children = new Set(outputs);
  return profile.requiredEnvelopes.every(name => children.has(name));
}

interface BakeCheck {
  stale?: 'dependencies' | 'profile';
  unverified: boolean;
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

const renderedAttributes = [ATTR.MESH, ...PRESENTATION];

// An absent template can hide placement or visibility even if the mesh is
// local. Standalone composition creates stubs, federation omits missing nodes.
function completeBakeTemplates(child: ComposedNode, scene: ReadonlyMap<string, ComposedNode>) {
  if (!child.inherits) return true;
  const keys = own.get(child)?.keys;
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
      for (const key of renderMasks.get(parent) ?? []) {
        if (--remaining < 0) return false;
        if (!keys?.has(key)) return false;
      }
      stack.push({ node: parent, leaving: false });
    }
  }
  return true;
}

export function bakeVerifier(scene: ReadonlyMap<string, ComposedNode>) {
  const cache = new WeakMap<ComposedNode, ReturnType<typeof bakedIdentity> & {
    topology: ReturnType<typeof storedTopology>;
    templatesComplete: boolean;
  }>();
  return (node: ComposedNode, stamp: Record<string, unknown>, pin: string, profile: BakeProfile): BakeCheck => {
    const dependencies = paramRecord(stamp.dependencies);
    // Legacy stamps omitted the language. An explicit unknown version cannot
    // be interpreted or refreshed by the v1 evaluator.
    const legacy = stamp.language === undefined;
    if (!legacy && stamp.language !== 'ifcx-param/1.0') throw new CarrierError('unverified', node.path);
    const outputs = paramRecord(stamp.outputDigest);
    if (!outputs) throw new CarrierError('outputDigest', node.path);
    checkOutputEdges(node, outputs, legacy);
    let missingGeometry = false;
    let inheritedOutput = false;
    for (const [name, expected] of Object.entries(outputs)) {
      const child = node.children.get(name);
      if (!child || paramRecord(child.attributes.get(PARAM_BAKED))?.outputDigest !== expected) {
        throw new CarrierError('outputDigest', name);
      }
      let identity = cache.get(child);
      if (!identity) {
        const opinions = own.get(child);
        const keys = opinions?.keys;
        if (child.inherits && !keys) throw new CarrierError('unverified', child.path);
        // Composition omits authored nulls from the visible map. Recreate
        // only own opinions so an inherited mask never enters the digest.
        const attributes = Object.fromEntries(
          [...(keys ?? child.attributes.keys())].filter(key => key !== PARAM_BAKED)
            .map(key => [key, child.attributes.get(key) ?? null]),
        );
        identity = {
          ...bakedIdentity({ attributes, inherits: opinions?.inherits ?? {} }),
          topology: storedTopology(child.attributes.get(ATTR.MESH)),
          templatesComplete: completeBakeTemplates(child, scene),
        };
        cache.set(child, identity);
      }
      // A template path does not pin the values it contributes to extraction.
      // Check all digests before reporting incomplete verification.
      const keys = own.get(child)?.keys;
      if (!identity.templatesComplete
          || (child.inherits && renderedAttributes.some(key => child.attributes.has(key) && !keys?.has(key)))) {
        inheritedOutput = true;
      }
      if (identity.topology === 'invalid' || (identity.topology === 'empty' && representationName(name) !== 'Body'))
        missingGeometry = true;
      if (identity.digest !== expected || identity.path !== child.path)
        throw new CarrierError('outputDigest', name);
    }
    if (inheritedOutput) throw new CarrierError('unverified', node.path);
    if (dependencies && dependencies.definition !== undefined && dependencies.definition !== pin)
      return { stale: 'dependencies', unverified: false };
    const changed = missingGeometry || !matchesProfile(Object.keys(outputs), profile);
    return { stale: changed ? 'profile' : undefined, unverified: legacy || !verifiedDependencies(dependencies) };
  };
}
