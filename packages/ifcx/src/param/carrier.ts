// SPDX-License-Identifier: MPL-2.0
import { uuidV5 } from '@ifc-lite/encoding';
import { ATTR, type ComposedNode } from '../types.js';
import { CarrierError, PARAM_BAKED, PARAM_REF, paramRecord, sha256Digest } from './inputs-hash.js';
import { jcsCanonicalBytes, jcsCanonicalString } from './jcs.js';
import { RECORD_LANGUAGE } from './derived-record.js';
import { representationName } from './evaluated-meshes.js';
import { IDENTITY_NAMESPACE } from './generated-use.js';

// Keep provenance private and scoped to the lifetime of the composed node.
// Equal values are still separate opinions, so comparing values loses information.
export const missingReferences = new WeakSet<ComposedNode>();
/** The nodes a scene does not have because a later opinion took them out of the project, by path. The file still has them. */
export const removedNodes = new WeakMap<ReadonlyMap<string, ComposedNode>, Set<string>>();
interface Opinions {
  keys: Set<string>;
  inherits: Record<string, string>;
}
const own = new WeakMap<object, Opinions>();
const ownNulls = new WeakMap<object, Set<string>>();
const renderMasks = new WeakMap<ComposedNode, Set<string>>();
const maskedInputs = new WeakMap<ComposedNode, Set<string>>();
export function rememberOwn(node: object, pre: {
  attributes: Record<string, unknown>;
  inherits: Record<string, string | null>;
}) {
  const nulls = Object.entries(pre.attributes).filter(([, value]) => value === null).map(([key]) => key);
  if (nulls.length) ownNulls.set(node, new Set(nulls));
  const edges = Object.entries(pre.inherits).filter((e): e is [string, string] => !!e[1]);
  if (!edges.length && !Object.hasOwn(pre.attributes, PARAM_BAKED)) return;
  own.set(node, {
    keys: new Set(Object.keys(pre.attributes)),
    inherits: Object.fromEntries(edges),
  });
}
/** The node's own opinions before composition. A node that neither inherits nor carries a bake marker has no record. */
export function ownOpinions(node: ComposedNode): Readonly<Opinions> | undefined {
  return own.get(node);
}
/** Attribute keys the node removes itself with `null`, which composition omits from `attributes`. */
export function ownNullMasks(node: ComposedNode): ReadonlySet<string> | undefined {
  return ownNulls.get(node);
}
/** Keys the node states itself. Without a record every composed attribute is its own. */
export function ownKeys(node: ComposedNode): Pick<ReadonlySet<string>, 'has'> {
  return own.get(node)?.keys ?? node.attributes;
}
/** Presentation keys the node removes, which its visible attributes no longer show. */
export function renderMasksOf(node: ComposedNode): ReadonlySet<string> | undefined {
  return renderMasks.get(node);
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
  const nulls = ownNulls.get(source);
  if (nulls) ownNulls.set(target, nulls);
}

/** A retained source supplies values, never its child graph. Keep the composition evidence keyed by node identity. */
export function retainedSource(source: ComposedNode): ComposedNode {
  const node = { ...source, children: new Map<string, ComposedNode>() };
  transferOwn(source, node);
  const inputs = maskedInputs.get(source);
  const presentation = renderMasks.get(source);
  if (inputs) maskedInputs.set(node, inputs);
  if (presentation) renderMasks.set(node, presentation);
  if (missingReferences.has(source)) missingReferences.add(node);
  return node;
}

export const MAX_CARRIER_WORK = 65_536;
export const PRESENTATION = [ATTR.TRANSFORM, ATTR.VISIBILITY, ATTR.DIFFUSE_COLOR, ATTR.OPACITY];
/** The mesh and everything that places, hides or colours it. */
export const renderedAttributes = [ATTR.MESH, ...PRESENTATION];
const resolved = /^ifcxparam::(?:ref$|row$|catalog$|(?:value|slot|bind)::)/;
/** How many `inherits` edges may follow each other from an occurrence. */
const MAX_INHERITS = 8;

/**
 * The first fault of the `inherits` edges of an occurrence (ifcx-param `spec/value-resolution.md`, Composition). Too deep
 * a chain, which a circle always is, comes before the others, since the rest of the composition is not known then. An
 * edge to a node that was taken out of the project is right, but nobody can say here what that node adds.
 */
function checkEdges(occurrence: ComposedNode, scene: ReadonlyMap<string, ComposedNode>, allowMissingAncestors: boolean) {
  let missing: CarrierError | undefined;
  let removed: string | undefined;
  let level = new Set([occurrence]);
  let work = 0;
  for (let depth = 0; level.size; depth++) {
    const next = new Set<ComposedNode>();
    for (const node of level) {
      for (const [edge, path] of Object.entries(node.inherits ?? {})) {
        if (++work > MAX_CARRIER_WORK) throw new CarrierError('unverified', occurrence.path);
        if (depth === MAX_INHERITS) throw new CarrierError('limitInherits', occurrence.path, edge);
        const parent = scene.get(path);
        if (parent && !missingReferences.has(parent)) next.add(parent);
        else if (allowMissingAncestors) {
          // A matching export hash never substitutes for the occurrence's type.
          if (node === occurrence && edge.endsWith('Type')) missing ??= new CarrierError('inheritsMissing', node.path, edge);
        } else if (!parent && removedNodes.get(scene)?.has(path)) removed ??= path;
        else missing ??= new CarrierError('inheritsMissing', node.path, edge);
      }
    }
    level = next;
  }
  if (missing) throw missing;
  const second = Object.keys(occurrence.inherits ?? {}).filter(edge => edge.endsWith('Type'))[1];
  if (second !== undefined) throw new CarrierError('typeAmbiguous', occurrence.path, second);
  if (removed !== undefined) throw new CarrierError('unverified', removed);
}

export function carrier(
  node: ComposedNode, scene: ReadonlyMap<string, ComposedNode>, { allowMissingAncestors = false } = {},
) {
  checkEdges(node, scene, allowMissingAncestors);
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
        if (!parent || missingReferences.has(parent)) continue;
        if (current === node && edge.endsWith('Type')) type = parent;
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
      const parent = scene.get(path);
      if (!parent || missingReferences.has(parent)) continue;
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

export function bakedDigest(payload: {
  attributes: Record<string, unknown>;
  inherits: Record<string, string>;
}) {
  return sha256Digest(jcsCanonicalBytes(payload));
}

export function bakedPath(digest: string) {
  return uuidV5(IDENTITY_NAMESPACE, 'baked/' + digest);
}

/** Whether the definition's digest covers everything a record says it was made from: `packages` are its pins by table. */
function verifiedDependencies(dependencies: Record<string, unknown> | undefined, tables: Record<string, unknown> | undefined) {
  if (!dependencies?.definition || !paramRecord(dependencies.uses) || !paramRecord(dependencies.packages)) return false;
  for (const [key, value] of Object.entries(dependencies)) {
    if (key === 'definition') continue;
    if (!['uses', 'packages', 'meshes'].includes(key)) return false;
    const entries = paramRecord(value);
    if (!entries) return false;
    for (const [name, digest] of Object.entries(entries)) {
      if (key !== 'packages' || !tables || !Object.hasOwn(tables, name)) return false;
      const table = paramRecord(tables[name]);
      if (typeof table?.package !== 'string' || table.digest !== digest) return false;
    }
  }
  return true;
}

export interface BakeProfile {
  allowed: readonly string[];
  required: readonly string[];
  requiredEnvelopes: readonly string[];
  /** The `bakeProfileDigest` of a record that was baked under it. */
  digest: string;
}

export function matchesProfile(outputs: readonly string[], profile: BakeProfile) {
  const names = new Set(outputs.map(representationName));
  if (![...names].every(name => profile.allowed.includes(name))
      || !profile.required.every(name => names.has(name))) return false;
  if (!profile.requiredEnvelopes.length) return true;
  const children = new Set(outputs);
  return profile.requiredEnvelopes.every(name => children.has(name));
}

/** Compare a stamp whose baked nodes `checkBakedNodes` has verified with the pin and the effective profile. */
export function compareStamp(
  stamp: Record<string, unknown>, pin: string, tables: Record<string, unknown> | undefined, profile: BakeProfile, emptyOutput: boolean,
): { stale?: 'dependencies' | 'profile'; unverified: boolean } {
  const dependencies = paramRecord(stamp.dependencies);
  if (dependencies && dependencies.definition !== undefined && dependencies.definition !== pin)
    return { stale: 'dependencies', unverified: false };
  const changed = emptyOutput
    || (stamp.language === RECORD_LANGUAGE && typeof stamp.bakeProfileDigest === 'string' && stamp.bakeProfileDigest !== profile.digest)
    || !matchesProfile(Object.keys(paramRecord(stamp.outputDigest) ?? {}), profile);
  // A stamp that lacks a member, or names documents this reader does not resolve, is only partly checked.
  return { stale: changed ? 'profile' : undefined,
    unverified: ['language', 'sourceHash', 'evaluator', 'bakeProfileDigest'].some(name => stamp[name] === undefined) || !verifiedDependencies(dependencies, tables) };
}
